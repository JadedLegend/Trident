// Canvas: a zoomable board of cards for each workplace (modelled on PandaOS's Canvas; see
// docs/pandaos-canvas-atlas-setup.md). Each workplace can keep several canvases, each with its own
// layout. Cards: the chat with the Lead, the goal, team talk, activity, a browser, notes, text,
// images and frames that group cards.
//
// Uses the page's helpers: $, el, md, post, NAMES, current, allEvents, lastBoard, openApprovals, showView.

const CANVAS_TYPES = {
  chat: { title: "Chat with Lead", w: 420, h: 560, live: true },
  board: { title: "Goal", w: 380, h: 320, live: true },
  talk: { title: "Team talk", w: 340, h: 300, live: true },
  activity: { title: "Activity", w: 380, h: 240, live: true },
  browser: { title: "Browser", w: 560, h: 420 },
  note: { title: "Note", w: 280, h: 220 },
  text: { title: "Text", w: 320, h: 90 },
  image: { title: "Image", w: 360, h: 280 },
  frame: { title: "Frame", w: 640, h: 440 },
};
const ADD_MENU = [
  ["chat", "Chat", "The Lead, as in the chat page"],
  ["board", "Goal", "The current goal and its tasks"],
  ["talk", "Team talk", "What the agents say to each other"],
  ["activity", "Activity", "What the agents are running"],
  ["browser", "Browser", "A web page or your dev server"],
  ["note", "Note", "A sticky note"],
  ["text", "Text", "A free-form label"],
  ["image", "Image", "Drop or pick an image file"],
  ["frame", "Frame", "Group cards together"],
];

const cv = {
  wp: null,          // workplace whose canvas is loaded
  data: null,        // { boards: [{ id, name, cards, view }], current }
  cards: new Map(),  // card id -> element
  saveTimer: null,
  liveQueued: false,
};
const uid = () => Math.random().toString(36).slice(2, 10);
const board = () => cv.data.boards.find((b) => b.id === cv.data.current) ?? cv.data.boards[0];

function defaultBoard(name = "Workspace") {
  const card = (type, x, y, extra = {}) => ({ id: uid(), type, x, y, w: CANVAS_TYPES[type].w, h: CANVAS_TYPES[type].h, data: {}, ...extra });
  return {
    id: uid(),
    name,
    view: { x: 24, y: 88, z: 0.9 },
    fresh: true, // fitted to the screen the first time it is shown
    cards: [
      card("chat", 0, 0),
      card("board", 450, 0),
      card("activity", 450, 350),
      card("talk", 860, 0),
      card("note", 860, 330, { data: { text: "" } }),
    ],
  };
}

// ---- Loading and saving ----------------------------------------------------
async function canvasOpen() {
  if (cv.wp !== current || !cv.data) {
    cv.wp = current;
    const res = await post("/canvas/get", { wp: current });
    const got = res.ok ? await res.json() : { boards: [] };
    if (cv.wp !== current) return; // switched away while loading
    cv.data = got.boards?.length ? got : { boards: [defaultBoard()], current: null };
    if (!cv.data.boards.some((b) => b.id === cv.data.current)) cv.data.current = cv.data.boards[0].id;
  }
  $("canvas-title").textContent = workplaceList.find((w) => w.id === cv.wp)?.name ?? "Canvas";
  drawTabs();
  drawBoard();
}

function canvasSave() {
  clearTimeout(cv.saveTimer);
  const wp = cv.wp;
  const data = cv.data;
  cv.saveTimer = setTimeout(async () => {
    const res = await post("/canvas/save", { wp, canvas: data });
    if (!res.ok) cvStatus(await res.text());
  }, 500);
}

function cvStatus(text) {
  $("cv-status").textContent = text ?? "";
  $("cv-status").hidden = !text;
}

// ---- Tabs: one canvas per kind of work ------------------------------------
function drawTabs() {
  const tabs = $("cv-tabs");
  tabs.replaceChildren(...cv.data.boards.map((b) => {
    const t = el("button", "ds-tab" + (b.id === board().id ? " active" : ""), b.name);
    t.type = "button";
    t.setAttribute("aria-pressed", b.id === board().id);
    t.title = b.id === board().id ? "Double-click to rename" : "";
    t.addEventListener("click", () => { if (cv.data.current !== b.id) { cv.data.current = b.id; canvasSave(); drawTabs(); drawBoard(); } });
    t.addEventListener("dblclick", () => renameTab(t, b));
    t.addEventListener("keydown", (ev) => { if (ev.key === "F2") renameTab(t, b); });
    return t;
  }));
  const add = el("button", "ds-tab", "+");
  add.type = "button";
  add.setAttribute("aria-label", "New canvas");
  add.addEventListener("click", () => {
    const n = cv.data.boards.length + 1;
    const b = { id: uid(), name: `Canvas ${n}`, view: { x: 24, y: 88, z: 1 }, cards: [] };
    cv.data.boards.push(b);
    cv.data.current = b.id;
    canvasSave();
    drawTabs();
    drawBoard();
  });
  tabs.append(add);
  $("cv-remove").hidden = cv.data.boards.length < 2;
}

function renameTab(tab, b) {
  const input = el("input", "ds-input cv-rename");
  input.value = b.name;
  input.setAttribute("aria-label", "Canvas name");
  const done = (keep) => {
    if (keep && input.value.trim()) b.name = input.value.trim().slice(0, 30);
    canvasSave();
    drawTabs();
  };
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") done(true); if (ev.key === "Escape") done(false); });
  input.addEventListener("blur", () => done(true));
  tab.replaceWith(input);
  input.select();
}

// ---- The board: pan, zoom, cards ------------------------------------------
function applyView() {
  const v = board().view;
  $("cv-world").style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
  $("cv-stage").style.backgroundPosition = `${v.x}px ${v.y}px`;
  $("cv-stage").style.backgroundSize = `${24 * v.z}px ${24 * v.z}px`;
  $("cv-zoom").textContent = `${Math.round(v.z * 100)}%`;
}

function zoomAt(z, cx, cy) {
  const v = board().view;
  const nz = Math.min(2, Math.max(0.25, z));
  // Keep the point under the cursor where it is.
  v.x = cx - ((cx - v.x) * nz) / v.z;
  v.y = cy - ((cy - v.y) * nz) / v.z;
  v.z = nz;
  applyView();
  canvasSave();
}

function fitView() {
  const cards = board().cards;
  const stage = $("cv-stage").getBoundingClientRect();
  if (!cards.length) { Object.assign(board().view, { x: 24, y: 88, z: 1 }); applyView(); canvasSave(); return; }
  const minX = Math.min(...cards.map((c) => c.x)), minY = Math.min(...cards.map((c) => c.y));
  const maxX = Math.max(...cards.map((c) => c.x + c.w)), maxY = Math.max(...cards.map((c) => c.y + c.h));
  // Leave room for the toolbars at the top and the zoom bar at the bottom.
  const z = Math.min(1.25, Math.max(0.25, Math.min((stage.width - 48) / (maxX - minX), (stage.height - 160) / (maxY - minY))));
  Object.assign(board().view, { z, x: (stage.width - (maxX - minX) * z) / 2 - minX * z, y: 80 - minY * z });
  applyView();
  canvasSave();
}

function drawBoard() {
  const world = $("cv-world");
  world.replaceChildren();
  cv.cards.clear();
  const b = board();
  // Frames sit behind the other cards.
  for (const c of [...b.cards.filter((c) => c.type === "frame"), ...b.cards.filter((c) => c.type !== "frame")]) world.append(makeCard(c));
  $("cv-empty").hidden = b.cards.length > 0;
  if (b.fresh) { delete b.fresh; requestAnimationFrame(fitView); }
  applyView();
  refreshLive();
}

function placeCard(node, c) {
  node.style.left = `${c.x}px`;
  node.style.top = `${c.y}px`;
  node.style.width = `${c.w}px`;
  node.style.height = `${c.h}px`;
}

function addCard(type) {
  const t = CANVAS_TYPES[type];
  const v = board().view;
  const stage = $("cv-stage").getBoundingClientRect();
  // In the middle of what is on screen, or the nearest free spot so it doesn't cover another card.
  const cx = Math.round((stage.width / 2 - v.x) / v.z - t.w / 2);
  const cy = Math.round((stage.height / 2 - v.y) / v.z - t.h / 2);
  const others = board().cards.filter((o) => o.type !== "frame");
  const free = (x, y) => type === "frame" || others.every((o) => x + t.w + 16 <= o.x || o.x + o.w + 16 <= x || y + t.h + 16 <= o.y || o.y + o.h + 16 <= y);
  let spot = [cx, cy];
  search: for (let ring = 1; ring <= 12; ring++) {
    if (free(...spot)) break;
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const s = [cx + dx * ring * 120, cy + dy * ring * 120];
      if (free(...s)) { spot = s; break search; }
    }
  }
  const c = { id: uid(), type, w: t.w, h: t.h, data: type === "note" ? { text: "" } : {}, x: spot[0], y: spot[1] };
  if (type === "frame") board().cards.unshift(c); else board().cards.push(c);
  // If the free spot is off screen, bring it into view.
  const sx = c.x * v.z + v.x, sy = c.y * v.z + v.y;
  if (sx < 0 || sy < 64 || sx + c.w * v.z > stage.width || sy + c.h * v.z > stage.height - 64) {
    v.x = stage.width / 2 - (c.x + c.w / 2) * v.z;
    v.y = stage.height / 2 - (c.y + c.h / 2) * v.z;
  }
  canvasSave();
  drawBoard();
  cv.cards.get(c.id)?.querySelector(".cv-head")?.focus();
}

function removeCard(c) {
  board().cards = board().cards.filter((x) => x.id !== c.id);
  canvasSave();
  drawBoard();
  $("cv-add").focus();
}

function makeCard(c) {
  const t = CANVAS_TYPES[c.type] ?? { title: c.type };
  const node = el("section", `cv-card cv-${c.type}`);
  node.dataset.id = c.id;
  node.setAttribute("aria-label", cardTitle(c));
  placeCard(node, c);

  const head = el("div", "cv-head");
  head.tabIndex = 0;
  head.setAttribute("role", "button");
  head.setAttribute("aria-label", `Move ${cardTitle(c)}. Arrow keys move it; Shift and arrow keys resize it.`);
  const title = c.type === "frame" ? frameTitle(c) : el("span", "cv-title", t.title);
  const close = el("button", "cv-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", `Remove ${cardTitle(c)} from the canvas`);
  close.addEventListener("click", () => removeCard(c));
  head.append(title, close);
  const body = el("div", "cv-body");
  const resize = el("span", "cv-resize");
  resize.setAttribute("aria-hidden", "true");
  node.append(head, body, resize);

  dragWith(head, c, node, "move");
  dragWith(resize, c, node, "resize");
  head.addEventListener("keydown", (ev) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (!d || ev.target !== head) return;
    ev.preventDefault();
    const step = 16;
    if (ev.shiftKey) { c.w = Math.max(160, c.w + d[0] * step); c.h = Math.max(80, c.h + d[1] * step); }
    else { c.x += d[0] * step; c.y += d[1] * step; }
    placeCard(node, c);
    canvasSave();
  });

  fillCard(c, body);
  cv.cards.set(c.id, node);
  return node;
}

const cardTitle = (c) => (c.type === "frame" ? c.data.title || "Frame" : CANVAS_TYPES[c.type]?.title ?? c.type);

function frameTitle(c) {
  const input = el("input", "cv-frame-title");
  input.value = c.data.title ?? "";
  input.placeholder = "Frame";
  input.setAttribute("aria-label", "Frame name");
  input.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  input.addEventListener("input", () => { c.data.title = input.value.slice(0, 60); canvasSave(); });
  return input;
}

// Drag to move (by the header) or resize (by the corner). A frame carries the cards inside it.
function dragWith(handle, c, node, mode) {
  handle.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest(".cv-close")) return;
    ev.preventDefault();
    ev.stopPropagation();
    handle.setPointerCapture(ev.pointerId);
    const z = board().view.z;
    const start = { px: ev.clientX, py: ev.clientY, x: c.x, y: c.y, w: c.w, h: c.h };
    const inside = mode === "move" && c.type === "frame"
      ? board().cards.filter((o) => o !== c && o.type !== "frame" && o.x >= c.x && o.y >= c.y && o.x + o.w <= c.x + c.w && o.y + o.h <= c.y + c.h).map((o) => ({ o, x: o.x, y: o.y }))
      : [];
    node.classList.add("dragging");
    const move = (e) => {
      const dx = (e.clientX - start.px) / z, dy = (e.clientY - start.py) / z;
      if (mode === "move") {
        c.x = Math.round(start.x + dx);
        c.y = Math.round(start.y + dy);
        for (const i of inside) { i.o.x = Math.round(i.x + dx); i.o.y = Math.round(i.y + dy); placeCard(cv.cards.get(i.o.id), i.o); }
      } else {
        c.w = Math.max(160, Math.round(start.w + dx));
        c.h = Math.max(80, Math.round(start.h + dy));
      }
      placeCard(node, c);
    };
    const up = () => {
      node.classList.remove("dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      canvasSave();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
}

// ---- What each card holds ---------------------------------------------------
function fillCard(c, body) {
  if (c.type === "note" || c.type === "text") {
    const area = el("textarea", c.type === "note" ? "cv-note-text" : "cv-text-text");
    area.value = c.data.text ?? "";
    area.placeholder = c.type === "note" ? "Write a note…" : "Label";
    area.setAttribute("aria-label", c.type === "note" ? "Note" : "Text");
    area.addEventListener("input", () => { c.data.text = area.value.slice(0, 5000); canvasSave(); });
    body.append(area);
  } else if (c.type === "browser") {
    fillBrowser(c, body);
  } else if (c.type === "image") {
    fillImage(c, body);
  } else if (c.type === "chat") {
    const log = el("div", "cv-log");
    log.setAttribute("aria-live", "polite");
    const form = el("form", "cv-compose");
    const input = el("textarea", "ds-input");
    input.rows = 2;
    input.placeholder = "Message the Lead";
    input.setAttribute("aria-label", "Message the Lead");
    const send = el("button", "ds-btn ds-btn-primary", "Send");
    send.type = "submit";
    form.append(input, send);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      post("/message", { wp: current, text });
      input.value = "";
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); form.requestSubmit(); } });
    body.append(log, form);
  } else if (CANVAS_TYPES[c.type]?.live) {
    body.append(el("div", "cv-log"));
  }
}

function fillBrowser(c, body) {
  const bar = el("form", "cv-url");
  const input = el("input", "ds-input");
  input.value = c.data.url ?? "";
  input.placeholder = "http://localhost:3000";
  input.setAttribute("aria-label", "Web address");
  const go = el("button", "ds-btn ds-btn-outline", "Show");
  go.type = "submit";
  const open = el("a", "ds-btn ds-btn-ghost", "Open");
  open.target = "_blank";
  open.rel = "noopener";
  open.title = "Open in your browser, for sites that won't show inside a card";
  bar.append(input, go, open);
  const frame = el("iframe", "cv-frame");
  frame.title = "Browser card";
  // Pages run sandboxed: they can't reach Trident's page or open new windows by themselves.
  // That holds only for other addresses, so Trident's own address is never shown here (see cardAddress).
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-popups");
  frame.referrerPolicy = "no-referrer";
  const hint = el("p", "cv-hint", "Type an address, like your dev server.");
  const saved = c.data.url ? cardAddress(c.data.url) : null; // a saved address is checked again, too
  if (saved?.url) { frame.src = saved.url; hint.hidden = true; } else frame.hidden = true;
  open.hidden = !saved?.url;
  if (saved?.url) open.href = saved.url; else open.removeAttribute("href");
  bar.addEventListener("submit", (ev) => {
    ev.preventDefault();
    let url = input.value.trim();
    if (!url) return;
    // Only a bare address like "example.com" or "localhost:3000/app" gets http(s):// added. Anything else
    // (ftp://, mailto:, javascript:...) is checked as typed, and cardAddress refuses what isn't http(s).
    const bare = /^[a-z\d.-]+(:\d+)?([/?#].*)?$/i.test(url);
    if (bare) url = (/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url) ? "http://" : "https://") + url;
    const checked = cardAddress(url);
    if (checked.problem) { cvStatus(checked.problem); return; }
    url = checked.url;
    c.data.url = url;
    input.value = url;
    frame.src = url;
    frame.hidden = false;
    hint.hidden = true;
    open.href = url;
    open.hidden = false;
    canvasSave();
  });
  bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  body.append(bar, hint, frame);
}

// What a browser card may show: ordinary web pages (http or https), never Trident itself under either of
// its names, because a page from Trident's own address could step out of the card's sandbox.
function cardAddress(text) {
  let u;
  try { u = new URL(text); } catch { return { problem: "That isn't a web address." }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { problem: "Only web addresses (http or https) can be shown here." };
  const own = [location.origin, ...["127.0.0.1", "localhost"].map((name) => { const o = new URL(location.href); o.hostname = name; return o.origin; })];
  if (own.includes(u.origin)) return { problem: "That's Trident itself. Use another address." };
  return { url: u.href };
}

function fillImage(c, body) {
  const show = () => {
    body.replaceChildren();
    if (c.data.file) {
      const img = el("img", "cv-img");
      img.src = `/canvas/image?wp=${encodeURIComponent(cv.wp)}&file=${encodeURIComponent(c.data.file)}`;
      img.alt = c.data.alt || "Image on the canvas";
      img.draggable = false;
      body.append(img);
      return;
    }
    const pick = el("label", "ds-btn ds-btn-outline cv-pick", "Choose an image");
    const input = el("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";
    pick.append(input);
    input.addEventListener("change", () => input.files[0] && upload(input.files[0]));
    body.append(el("p", "cv-hint", "Drop an image here, or"), pick);
  };
  const upload = async (file) => {
    if (file.size > 15 * 1024 * 1024) { cvStatus("The image must be under 15 MB."); return; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const res = await post("/canvas/image", { wp: cv.wp, name: file.name, base64: btoa(bin) });
    if (!res.ok) { cvStatus(await res.text()); return; }
    c.data.file = (await res.json()).file;
    c.data.alt = file.name.replace(/\.[^.]+$/, "");
    canvasSave();
    show();
  };
  body.addEventListener("dragover", (ev) => { ev.preventDefault(); body.classList.add("drop"); });
  body.addEventListener("dragleave", () => body.classList.remove("drop"));
  body.addEventListener("drop", (ev) => {
    ev.preventDefault();
    body.classList.remove("drop");
    const f = [...ev.dataTransfer.files].find((x) => x.type.startsWith("image/"));
    if (f) upload(f);
  });
  show();
}

// ---- Live cards: drawn from the same events as the chat page ------------------
function canvasEvent(e) {
  if (view !== "canvas" || (e.wp && e.wp !== cv.wp)) return;
  if (cv.liveQueued) return;
  cv.liveQueued = true;
  requestAnimationFrame(() => { cv.liveQueued = false; refreshLive(); });
}

function refreshLive() {
  if (!cv.data) return;
  const mine = allEvents.filter((e) => e.wp === cv.wp);
  for (const c of board().cards) {
    const node = cv.cards.get(c.id);
    const log = node?.querySelector(".cv-log");
    if (!log) continue;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    if (c.type === "chat") drawChat(log, mine);
    else if (c.type === "board") drawGoal(log);
    else if (c.type === "talk") drawTalk(log, mine);
    else if (c.type === "activity") drawActivity(log, mine);
    if (atEnd && c.type !== "board") log.scrollTop = log.scrollHeight;
  }
}

const WHO = { you: "You", lead: "Lead", team: "Team", trident: "Trident" };

function drawChat(log, mine) {
  const msgs = mine.filter((e) => e.type === "message" || (e.type === "talk" && e.to_who === "user")).slice(-60);
  if (!msgs.length) { log.replaceChildren(el("p", "cv-hint", "Tell the Lead what you want to get done.")); return; }
  log.replaceChildren(...msgs.map((m) => {
    const forYou = m.type === "talk";
    const who = forYou ? m.from_who : m.agent;
    const d = el("div", `cv-msg ${who === "you" ? "you" : ""}${forYou ? " for-you" : ""}`);
    const p = el("p");
    p.innerHTML = md(m.text);
    d.append(el("span", "cv-who", forYou ? `${NAMES[who] ?? who} → just for you` : WHO[who] ?? NAMES[who] ?? who), p);
    return d;
  }));
}

function drawGoal(log) {
  const { goal, tasks } = lastBoard;
  const waiting = [...openApprovals.values()].filter((w) => w === cv.wp).length;
  const parts = [];
  if (waiting) {
    const go = el("button", "ds-btn ds-btn-outline", `${waiting} approval${waiting === 1 ? "" : "s"} waiting. Answer in the chat page`);
    go.type = "button";
    go.addEventListener("click", () => showView("workplace"));
    parts.push(go);
  }
  if (!goal) {
    parts.push(el("p", "cv-hint", "No goal yet. The Lead sets one when you ask for something."));
  } else {
    const head = el("div", "cv-goal");
    const row = el("div", "ds-row");
    row.append(el("strong", "", goal.title), badge(GOAL_BADGE[goal.status] ?? [goal.status, "ds-badge-unknown"]));
    head.append(row, el("p", "cv-hint", "Done when: " + goal.done_when));
    if (goal.status === "proposed") {
      const ok = el("button", "ds-btn ds-btn-primary", "Approve plan");
      ok.type = "button";
      ok.addEventListener("click", () => post("/plan/approve", { wp: cv.wp }));
      head.append(ok);
    }
    const ol = el("ol", "cv-tasks");
    for (const t of tasks) {
      const li = el("li");
      li.append(el("span", "", `${t.num}. ${t.title}${t.owner && t.owner !== "lead" ? ` · ${NAMES[t.owner] ?? t.owner}` : ""}`), badge(TASK_BADGE[t.status] ?? [t.status, "ds-badge-unknown"]));
      ol.append(li);
    }
    parts.push(head, ol);
  }
  log.replaceChildren(...parts);
}

function drawTalk(log, mine) {
  const lines = mine.filter((e) => e.type === "talk" && e.to_who !== "user").slice(-40);
  if (!lines.length) { log.replaceChildren(el("p", "cv-hint", "Quiet so far.")); return; }
  log.replaceChildren(...lines.map((m) => {
    const who = TALK_NAMES[m.from_who] ?? m.from_who;
    const to = m.to_who ? ` → ${TALK_NAMES[m.to_who] ?? m.to_who}` : "";
    const p = el("p", "cv-line" + (m.kind === "auto" ? " auto" : ""));
    if (m.kind === "auto") p.textContent = `${who} ${m.text}`;
    else {
      if (m.label) p.append(el("span", "ds-badge " + (LABEL_BADGE[m.label] ?? "ds-badge-outline"), LABEL_NAMES[m.label] ?? m.label), " ");
      p.append(el("strong", "", m.kind === "warning" ? "Heads up: " : `${who}${to}: `), m.text);
    }
    return p;
  }));
}

function drawActivity(log, mine) {
  const lines = mine.filter((e) => e.type === "tool" || e.type === "error").slice(-40);
  if (!lines.length) { log.replaceChildren(el("p", "cv-hint", "Nothing yet.")); return; }
  log.replaceChildren(...lines.map((e) => el("p", "cv-line mono", e.type === "error" ? `Error: ${e.text}` : `${NAMES[e.agent] ?? "Lead"} · ${e.toolName}: ${e.summary}`)));
}

// ---- Wiring ------------------------------------------------------------------
(function wireCanvas() {
  const stage = $("cv-stage");

  // Pan by dragging the empty board.
  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest(".cv-card, .cv-top > *, .cv-zoombar, .cv-menu")) return;
    const v = board().view;
    const start = { px: ev.clientX, py: ev.clientY, x: v.x, y: v.y };
    stage.setPointerCapture(ev.pointerId);
    stage.classList.add("panning");
    const move = (e) => { v.x = start.x + e.clientX - start.px; v.y = start.y + e.clientY - start.py; applyView(); };
    const up = () => {
      stage.classList.remove("panning");
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", up);
      canvasSave();
    };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", up);
  });

  // Wheel zooms around the cursor, except over a card's own scrolling content.
  stage.addEventListener("wheel", (ev) => {
    if (!ev.ctrlKey && ev.target.closest(".cv-body")) return;
    ev.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(board().view.z * Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });

  const centre = () => { const r = stage.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  $("cv-zoom-in").addEventListener("click", () => zoomAt(board().view.z * 1.2, ...centre()));
  $("cv-zoom-out").addEventListener("click", () => zoomAt(board().view.z / 1.2, ...centre()));
  $("cv-zoom").addEventListener("click", () => zoomAt(1, ...centre()));
  $("cv-fit").addEventListener("click", fitView);

  // + Add menu.
  const menu = $("cv-menu");
  menu.replaceChildren(...ADD_MENU.map(([type, label, desc]) => {
    const b = el("button", "cv-menu-item");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.append(el("span", "cv-menu-name", label), el("span", "cv-menu-desc", desc));
    b.addEventListener("click", () => { closeMenu(); addCard(type); });
    return b;
  }));
  const items = () => [...menu.querySelectorAll(".cv-menu-item")];
  const closeMenu = (focusButton) => { menu.hidden = true; $("cv-add").setAttribute("aria-expanded", "false"); if (focusButton) $("cv-add").focus(); };
  $("cv-add").addEventListener("click", () => {
    const open = menu.hidden;
    menu.hidden = !open;
    $("cv-add").setAttribute("aria-expanded", String(open));
    if (open) items()[0].focus();
  });
  menu.addEventListener("keydown", (ev) => {
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (ev.key === "ArrowDown") { ev.preventDefault(); list[(i + 1) % list.length].focus(); }
    if (ev.key === "ArrowUp") { ev.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    if (ev.key === "Escape") { ev.preventDefault(); closeMenu(true); }
  });
  document.addEventListener("pointerdown", (ev) => { if (!menu.hidden && !ev.target.closest("#cv-menu, #cv-add")) closeMenu(); });

  // Remove the current canvas (only when there is more than one), asking once inline.
  $("cv-remove").addEventListener("click", () => {
    const box = $("cv-remove-confirm");
    box.hidden = false;
    $("cv-remove").hidden = true;
    box.querySelector(".no").focus();
  });
  $("cv-remove-confirm").querySelector(".no").addEventListener("click", () => { $("cv-remove-confirm").hidden = true; drawTabs(); });
  $("cv-remove-confirm").querySelector(".yes").addEventListener("click", () => {
    cv.data.boards = cv.data.boards.filter((b) => b.id !== board().id);
    cv.data.current = cv.data.boards[0].id;
    $("cv-remove-confirm").hidden = true;
    canvasSave();
    drawTabs();
    drawBoard();
  });

  $("cv-chat").addEventListener("click", () => showView("workplace"));
})();
