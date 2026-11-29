// The party: what the screen shows on each agent's card.
//   plan     how much of each account's plan is used (Claude and Codex limits, OpenRouter credit), shared by all workplaces
//   memory   how full each agent's conversation is, per workplace
//   effort   how hard each agent thinks (low / medium / high / xhigh), per workplace
//   report   what an agent said about its current work: rough time, who it needs, what it waits on
//
// Everything here is read from what the services report; nothing is guessed. Unknown stays unknown.
export const EFFORTS = ["low", "medium", "high", "xhigh"];

export function openParty({ emit, openrouter: getOpenrouter = () => null }) {
  const plan = {}; // vendor -> { account, windows: [{ label, used, resetsAt }], note }
  const memory = {}; // `${wp}|${agent}` -> { used: 0-100, at }
  const reports = {}; // `${wp}|${agent}` -> { eta, needs, waiting, at }
  let timer = null;

  // Changes come in bursts (every tool call can carry usage), so the screen hears at most twice a second.
  function changed() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      emit({ type: "party", plan, memory, reports });
    }, 500);
  }

  const pct = (n) => (typeof n === "number" && isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null);

  return {
    changed,
    snapshot: () => ({ plan, memory, reports }),

    // ---- Plan usage ----
    // Claude: from the usage report (0-100) or a rate-limit event (0-1 fraction).
    claudeUsage(r) {
      if (!r) return;
      const windows = [];
      if (r.rate_limits?.five_hour) windows.push({ label: "5 hours", used: pct(r.rate_limits.five_hour.utilization), resetsAt: Date.parse(r.rate_limits.five_hour.resets_at) || null });
      if (r.rate_limits?.seven_day) windows.push({ label: "week", used: pct(r.rate_limits.seven_day.utilization), resetsAt: Date.parse(r.rate_limits.seven_day.resets_at) || null });
      plan.claude = { account: r.subscription_type ? `Claude ${r.subscription_type[0].toUpperCase()}${r.subscription_type.slice(1)}` : "Claude", windows, note: r.rate_limits_available === false ? "Plan limits aren't reported for this sign-in." : null, at: Date.now() };
      changed();
    },
    claudeRateEvent(info) {
      if (!info || typeof info.utilization !== "number") return;
      const label = { five_hour: "5 hours", seven_day: "week", seven_day_opus: "week (Opus)", seven_day_sonnet: "week (Sonnet)" }[info.rateLimitType] ?? "limit";
      const used = pct(info.utilization <= 1 ? info.utilization * 100 : info.utilization);
      const p = (plan.claude ??= { account: "Claude", windows: [] });
      const w = p.windows.find((x) => x.label === label);
      if (w) Object.assign(w, { used, resetsAt: info.resetsAt ? info.resetsAt * 1000 : w.resetsAt });
      else p.windows.push({ label, used, resetsAt: info.resetsAt ? info.resetsAt * 1000 : null });
      changed();
    },
    // Codex: account/rateLimits (read, or the rolling update).
    codexUsage(snap) {
      if (!snap) return;
      const mins = (m) => (m >= 10080 ? "week" : m >= 1440 ? `${Math.round(m / 1440)} days` : m ? `${Math.round(m / 60)} hours` : "limit");
      const windows = [snap.primary, snap.secondary].filter(Boolean).map((w) => ({ label: mins(w.windowDurationMins), used: pct(w.usedPercent), resetsAt: w.resetsAt ? w.resetsAt * 1000 : null }));
      const prev = plan.codex;
      plan.codex = { account: snap.planType ? `ChatGPT ${snap.planType[0].toUpperCase()}${snap.planType.slice(1)}` : prev?.account ?? "ChatGPT", windows: windows.length ? windows : prev?.windows ?? [], at: Date.now() };
      changed();
    },
    // OpenRouter: the key's credit (no cost to ask).
    async openrouterUsage() {
      const openrouter = getOpenrouter();
      if (!openrouter?.key) {
        if (plan.openrouter) { delete plan.openrouter; changed(); }
        return;
      }
      try {
        const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${openrouter.key}` }, redirect: "error" });
        if (!r.ok) return;
        const d = (await r.json()).data ?? {};
        const windows = d.limit ? [{ label: "credit", used: pct((d.usage / d.limit) * 100), resetsAt: null }] : [];
        plan.openrouter = { account: `OpenRouter · ${openrouter.model}`, windows, note: d.limit ? null : `$${Number(d.usage ?? 0).toFixed(2)} spent, no limit set on the key.`, at: Date.now() };
        changed();
      } catch {}
    },

    // ---- Conversation memory ----
    memory(wp, agent, used) {
      const u = pct(used);
      if (u === null) return;
      memory[`${wp}|${agent}`] = { used: u, at: Date.now() };
      changed();
    },

    // ---- What an agent says about its work ----
    report(wp, agent, { eta, needs, waiting }) {
      const clean = (s) => String(s ?? "").trim().slice(0, 120);
      reports[`${wp}|${agent}`] = { eta: clean(eta), needs: clean(needs), waiting: clean(waiting), at: Date.now() };
      changed();
    },
    clearReport(wp, agent) {
      if (delete reports[`${wp}|${agent}`]) changed();
    },
  };
}
