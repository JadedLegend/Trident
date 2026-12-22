// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { refuse, guard } from "../src/guard.mjs";

const PORT = 4317;
const json = { "content-type": "application/json" };
const ok = (method, headers, url = "/settings", port = PORT) => assert.equal(refuse({ method, url, headers }, port), null);
const no = (method, headers, url = "/settings", port = PORT) => assert.equal(typeof refuse({ method, url, headers }, port), "string");

test("Trident's own page may read and change things", () => {
  ok("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "none" }, "/");
  ok("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "same-origin" }, "/events");
  ok("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "sec-fetch-site": "same-origin", ...json });
  ok("POST", { host: "localhost:4317", origin: "http://localhost:4317", "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8" });
  ok("POST", { host: "LOCALHOST:4317", origin: "http://LocalHost:4317", ...json });
});

test("scripts on this computer (no Origin) still work", () => {
  ok("POST", { host: "127.0.0.1:4317", ...json });
  const host = "127.0.0.1:4317";
  ok("GET", { host, "x-trident-local": "1" });
  no("GET", { host });
  no("HEAD", { host, origin: "https://example.org" });
  ok("GET", { host, origin: `http://${host}` });
});

test("another website can't change anything", () => {
  no("POST", { host: "127.0.0.1:4317", origin: "https://evil.example", "sec-fetch-site": "cross-site", ...json });
  // the usual trick: plain text that happens to be JSON, which needs no permission from Trident
  no("POST", { host: "127.0.0.1:4317", origin: "https://evil.example", "content-type": "text/plain" });
  no("POST", { host: "127.0.0.1:4317", origin: "null", ...json });
  // a page on another port of this computer (for example a dev server)
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-site", ...json });
  no("POST", { host: "127.0.0.1:4317", origin: "http://localhost:4317.evil.example", ...json });
  // a browser that names no origin but says the request comes from another site
  no("POST", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", ...json });
});

test("changes must be JSON", () => {
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "content-type": "text/plain" });
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "content-type": "application/x-www-form-urlencoded" });
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "content-type": "multipart/form-data; boundary=x" });
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" });
});

test("a website pointing its own name at this computer is refused, even for reading", () => {
  no("GET", { host: "evil.example:4317" });
  no("GET", { host: "127.0.0.1.nip.io:4317" });
  no("POST", { host: "evil.example:4317", origin: "http://evil.example:4317", "sec-fetch-site": "same-origin", ...json });
  no("GET", { host: "127.0.0.1:9999" });
  no("GET", {});
});

test("other methods are treated as changes", () => {
  no("OPTIONS", { host: "127.0.0.1:4317", origin: "https://evil.example" });
  no("PUT", { host: "127.0.0.1:4317", origin: "https://evil.example", ...json });
});

test("odd headers a browser or Node may produce are refused", () => {
  // Node joins repeated Origin or Sec-Fetch-Site headers with a comma
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317, https://evil.example", ...json });
  no("POST", { host: "127.0.0.1:4317", "sec-fetch-site": "same-origin, cross-site", ...json });
  no("POST", { host: "127.0.0.1:4317", origin: "", ...json });
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "content-type": "application/jsonx" });
  no("POST", { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317", "content-type": "text/plain; application/json" });
  no("HEAD", { host: "evil.example:4317" });
});

test("another website may link to Trident's page, but not fetch, embed or stream from it", () => {
  ok("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "/");
  ok("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "/?tab=canvas");
  no("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" }, "/");
  no("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "empty" }, "/models");
  no("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }, "/events");
  no("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }, "/canvas/image?wp=main&file=a.png");
  no("GET", { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "/models");
});

test("port 80 works without a port in the address", () => {
  ok("GET", { host: "127.0.0.1" }, "/", 80);
  ok("POST", { host: "localhost", origin: "http://localhost", ...json }, "/settings", 80);
  no("GET", { host: "127.0.0.1" }, "/", 4317);
});

test("a page sent to one of Trident's names can't claim to come from the other", () => {
  no("POST", { host: "127.0.0.1:4317", origin: "http://localhost:4317", ...json });
  no("POST", { host: "localhost:4317", origin: "http://127.0.0.1:4317", ...json });
});

// The guard on a real server, the way server.mjs uses it: refused requests never reach the route,
// and every answer carries the protective headers.
test("on a real server, refused requests never reach Trident and every answer is protected", async () => {
  let reached = 0;
  const server = createServer((req, res) => {
    if (guard(req, res, server.address().port)) return;
    reached++;
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const send = (method, headers, body) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path: "/settings", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res));
    });
    req.on("error", reject);
    req.end(body);
  });
  try {
    const attack = await send("POST", { origin: "https://evil.example", "content-type": "text/plain" }, '{"permissions":"off"}');
    assert.equal(attack.statusCode, 403);
    const rebinding = await send("GET", { host: `evil.example:${port}` });
    assert.equal(rebinding.statusCode, 403);
    assert.equal(reached, 0);
    const own = await send("POST", { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" }, "{}");
    assert.equal(own.statusCode, 200);
    assert.equal(reached, 1);
    for (const res of [attack, rebinding, own]) {
      assert.equal(res.headers["cross-origin-resource-policy"], "same-origin");
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.equal(res.headers["content-security-policy"], "frame-ancestors 'self'");
      assert.equal(res.headers["x-frame-options"], "SAMEORIGIN");
      assert.match(res.headers.vary, /Sec-Fetch-Site/);
    }
  } finally {
    server.close();
  }
});
