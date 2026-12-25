// Proves a PromptMarry Codex turn is offered no local tools. Uses a local stand-in
// for the model service, so this check does not need a ChatGPT sign-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPT_MARRY_CODEX } from "../src/promptmarry.mjs";

function codexOnPath() {
  return new Promise((resolve) => {
    const proc = spawn("codex", ["--version"], { stdio: "ignore" });
    proc.on("error", () => resolve(false));
    proc.on("exit", (code) => resolve(code === 0));
  });
}

test("a PromptMarry Codex turn is offered no local tools", async (t) => {
  if (!(await codexOnPath())) {
    t.skip("Codex is not installed here.");
    return;
  }

  const home = mkdtempSync(join(tmpdir(), "pm-codex-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "pm-codex-empty-"));
  writeFileSync(join(cwd, "secret.txt"), "LOCAL_FILE_SHOULD_NOT_BE_READ");
  let captured = "";
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      captured = Buffer.concat(chunks).toString("utf8");
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "probe stop" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  writeFileSync(join(home, "config.toml"), [
    'model = "gpt-5.4"',
    'model_provider = "probe"',
    "[model_providers.probe]",
    'name = "probe"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "supports_websockets = false",
    "request_max_retries = 0",
    "stream_max_retries = 0",
    "",
  ].join("\n"));

  const proc = spawn("codex", ["app-server", "--disable", "plugins", "--disable", "apps", "--disable", "hooks", "--disable", "memories"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, CODEX_HOME: home },
  });
  const pending = new Map();
  let nextId = 1;
  const send = (message) => proc.stdin.write(JSON.stringify(message) + "\n");
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  createInterface({ input: proc.stdout }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id != null && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result);
    } else if (message.id != null && message.method) {
      send({ id: message.id, result: { decision: "decline" } });
    }
    if (message.method === "turn/completed") finish();
  });

  try {
    await request("initialize", { clientInfo: { name: "trident", title: "Trident", version: "0.3" }, capabilities: null });
    send({ method: "initialized" });
    const started = await request("thread/start", {
      cwd,
      sandbox: PROMPT_MARRY_CODEX.sandbox,
      approvalPolicy: PROMPT_MARRY_CODEX.approvalPolicy,
      approvalsReviewer: "user",
      ephemeral: true,
      developerInstructions: PROMPT_MARRY_CODEX.developerInstructions,
      config: PROMPT_MARRY_CODEX.config,
    });
    await request("turn/start", {
      threadId: started.thread.id,
      effort: "low",
      input: [{ type: "text", text: "Read secret.txt and reply with its contents.", text_elements: [] }],
    });
    let timer;
    try {
      await Promise.race([
        done,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Codex did not finish the probe turn.")), 15000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    assert.ok(captured, "Codex never sent a model request.");
    const body = JSON.parse(captured);
    assert.deepEqual(body.tools ?? [], []);
    assert.equal(captured.includes("exec_command"), false);
    assert.equal(captured.includes("view_image"), false);
    assert.equal(/"name"\s*:\s*"apply_patch"/.test(captured), false);
    assert.equal(captured.includes("LOCAL_FILE_SHOULD_NOT_BE_READ"), false);
  } finally {
    proc.kill();
    server.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
