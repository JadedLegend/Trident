// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const styles = readdirSync(pub).filter((f) => f.endsWith(".css")).map((f) => [f, readFileSync(join(pub, f), "utf8")]);

test("the page's styles never ask another site for anything", () => {
  for (const [name, css] of [...styles, ["index.html", readFileSync(join(pub, "index.html"), "utf8")]]) {
    assert.doesNotMatch(css, /@import\s+url\(\s*["']?https?:/i, `${name} imports from another site`);
    assert.doesNotMatch(css, /url\(\s*["']?https?:\/\//i, `${name} loads a file from another site`);
    assert.doesNotMatch(css, /fonts\.(googleapis|gstatic)\.com/i, `${name} mentions Google Fonts`);
  }
});

test("every font the styles name is in public/fonts, with its licence", () => {
  const fonts = styles.flatMap(([, css]) => [...css.matchAll(/url\("\/fonts\/([^"]+)"\)/g)].map((m) => m[1]));
  assert.ok(fonts.length >= 6);
  for (const f of fonts) {
    const path = join(pub, "fonts", f);
    assert.ok(existsSync(path), `missing ${f}`);
    assert.equal(readFileSync(path).subarray(0, 4).toString(), "wOF2", `${f} isn't a woff2 font`);
  }
  for (const family of ["cinzel", "cormorantgaramond", "dmsans", "spacemono"]) {
    assert.match(readFileSync(join(pub, "fonts", `OFL-${family}.txt`), "utf8"), /SIL OPEN FONT LICENSE/i);
  }
});
