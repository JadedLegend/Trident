// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const styles = readdirSync(pub).filter((f) => f.endsWith(".css")).map((f) => [f, readFileSync(join(pub, f), "utf8")]);
const html = readFileSync(join(pub, "index.html"), "utf8");

// In CSS (stylesheets, and the page's own <style>): an import or a url() pointing at another site.
const cssProblems = (css) => [
  ...css.matchAll(/@import\s+(?:url\(\s*)?["']?\s*(?:https?:)?\/\/[^\s"')]+/gi),
  ...css.matchAll(/url\(\s*["']?\s*(?:https?:)?\/\/[^\s"')]+/gi),
].map((m) => m[0]);
// In HTML: a tag that loads something (not a plain link people click) from another site.
const htmlProblems = (page) => [
  ...page.matchAll(/<(?:link|script|img|iframe|source|video|audio|embed|object|track|input)\b[^>]*?\b(?:href|src|srcset|data|poster)\s*=\s*["']?\s*(?:https?:)?\/\/[^\s"'>]+/gi),
].map((m) => m[0]);
// Every /fonts/ file a stylesheet names, however it's quoted.
const fontRefs = (css) => [...css.matchAll(/url\(\s*(["']?)\s*\/fonts\/([^"')\s]+)\s*\1\s*\)/gi)].map((m) => m[2]);

test("the page and its styles never ask another site for anything", () => {
  for (const [name, css] of styles) assert.deepEqual(cssProblems(css), [], `${name} loads from another site`);
  assert.deepEqual(cssProblems(html), [], "index.html's styles load from another site");
  assert.deepEqual(htmlProblems(html), [], "index.html loads from another site");
});

test("the checks above catch each way of reaching another site", () => {
  for (const bad of [
    '@import url("https://fonts.googleapis.com/css2?family=X");',
    "@import 'https://example.com/a.css';",
    "@import url(//example.com/a.css);",
    "src: url('https://fonts.gstatic.com/x.woff2');",
    "background: url(https://example.com/a.png);",
  ]) assert.notDeepEqual(cssProblems(bad), [], bad);
  for (const bad of [
    '<link rel="stylesheet" href="https://example.com/a.css">',
    "<script src='//example.com/a.js'></script>",
    '<img alt="" src=https://example.com/a.png>',
  ]) assert.notDeepEqual(htmlProblems(bad), [], bad);
  assert.deepEqual(htmlProblems('<a href="https://example.com">a link people click</a>'), []);
  assert.deepEqual(cssProblems('src: url("/fonts/a.woff2");'), []);
});

test("every font the styles name is in public/fonts, with its licence", () => {
  assert.deepEqual(fontRefs(`url("/fonts/a.woff2") url('/fonts/b.woff2') url(/fonts/c.woff2)`), ["a.woff2", "b.woff2", "c.woff2"]);
  for (const [name, css] of styles) {
    const fonts = fontRefs(css);
    // Every mention of /fonts/ must be a url() the check below can read, so none slips past it.
    assert.equal(fonts.length, (css.match(/\/fonts\//g) ?? []).length, `${name} names a font the check can't read`);
    for (const f of fonts) {
      const path = join(pub, "fonts", f);
      assert.ok(existsSync(path), `missing ${f}`);
      assert.equal(readFileSync(path).subarray(0, 4).toString(), "wOF2", `${f} isn't a woff2 font`);
    }
  }
  assert.ok(styles.flatMap(([, css]) => fontRefs(css)).length >= 6);
  for (const family of ["cinzel", "cormorantgaramond", "dmsans", "spacemono"]) {
    assert.match(readFileSync(join(pub, "fonts", `OFL-${family}.txt`), "utf8"), /SIL OPEN FONT LICENSE/i);
  }
});

test("the original sidebar places stay, and PromptMarry is an extra page", () => {
  const sidebar = html.match(/<nav class="sidebar"[\s\S]*?<\/nav>/)?.[0] ?? "";
  for (const id of ["open-agents", "open-atlas", "open-library", "open-settings", "open-promptmarry"]) {
    assert.match(sidebar, new RegExp(`<button[^>]*\\sid="${id}"(?=[\\s>])`));
    assert.equal(html.match(new RegExp(`<[^>]+\\sid="${id}"(?=[\\s>])`, "g"))?.length ?? 0, 1, `${id} should appear once`);
  }
  for (const id of ["open-canvas", "open-overview", "text", "composer", "promptmarry-view"]) {
    assert.match(html, new RegExp(`<[^>]+\\sid="${id}"(?=[\\s>])`));
  }
  assert.match(html, /Message to Lead/);
  assert.match(html, /\.pm-body \.error \{[^}]*color:\s*var\(--destructive\)/);
});
