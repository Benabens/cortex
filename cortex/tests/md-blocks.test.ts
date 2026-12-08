import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdown } from "../lib/method/md-blocks";
import { perfBudgetMs } from "./helpers/perf-budget";

test("front matter", () => assert.deepEqual(parseMarkdown("---\na: b\n---\nhello"), [{ t: "para", c: [{ t: "text", v: "hello" }] }]));
test("heading levels", () => assert.deepEqual(parseMarkdown("# a\n\n##### b").map((b) => b.t === "heading" && b.level), [1, 4]));
test("paragraph joins lines", () => assert.equal((parseMarkdown("a\nb")[0] as unknown as { c: [{ v: string }] }).c[0].v, "a b"));
test("unordered list", () => assert.equal(parseMarkdown("- a\n- b")[0].t, "list"));
test("ordered list start", () => assert.deepEqual(parseMarkdown("3) a\n4) b")[0], { t: "list", ordered: true, start: 3, items: [{ c: [{ t: "text", v: "a" }], checked: null, children: [] }, { c: [{ t: "text", v: "b" }], checked: null, children: [] }] }));
test("nested list", () => assert.equal((parseMarkdown("- a\n  1. b")[0] as { items: Array<{ children: unknown[] }> }).items[0].children.length, 1));
test("task unchecked", () => assert.equal((parseMarkdown("- [ ] todo")[0] as { items: Array<{ checked: boolean }> }).items[0].checked, false));
test("task checked", () => assert.equal((parseMarkdown("- [x] done")[0] as { items: Array<{ checked: boolean }> }).items[0].checked, true));
test("fenced code and language", () => assert.deepEqual(parseMarkdown("```ts\nconst x = 1;\n```"), [{ t: "code", lang: "ts", v: "const x = 1;" }]));
test("unterminated fence", () => assert.equal((parseMarkdown("```\na")[0] as { v: string }).v, "a"));
test("display dollar math", () => assert.deepEqual(parseMarkdown("$$\na+b\n$$"), [{ t: "math", v: "\na+b\n" }]));
test("display bracket math", () => assert.deepEqual(parseMarkdown("\\[x^2\\]"), [{ t: "math", v: "x^2" }]));
test("inline math", () => assert.equal((parseMarkdown("See $x+1$.")[0] as { c: Array<{ t: string }> }).c[1].t, "math"));
test("prices are not math", () => {
  assert.deepEqual(parseMarkdown("$5 and 5 $ ok")[0], { t: "para", c: [{ t: "text", v: "$5 and 5 $ ok" }] });
  assert.deepEqual(parseMarkdown("from $5 to $10")[0], { t: "para", c: [{ t: "text", v: "from $5 to $10" }] });
});
test("formula starting with a digit", () => assert.deepEqual(parseMarkdown("E = $1/p$ here")[0], { t: "para", c: [{ t: "text", v: "E = " }, { t: "math", v: "1/p" }, { t: "text", v: " here" }] }));
test("strong and emphasis", () => assert.deepEqual((parseMarkdown("**b** *i*")[0] as { c: Array<{ t: string }> }).c.map((x) => x.t), ["strong", "text", "em"]));
test("snake case", () => assert.deepEqual(parseMarkdown("snake_case"), [{ t: "para", c: [{ t: "text", v: "snake_case" }] }]));
test("https link kept", () => assert.equal((parseMarkdown("[x](https://a.test)")[0] as { c: Array<{ t: string }> }).c[0].t, "link"));
test("unsafe link becomes label", () => assert.deepEqual(parseMarkdown("[x](javascript:alert(1))"), [{ t: "para", c: [{ t: "text", v: "x" }] }]));
test("relative link becomes label", () => assert.deepEqual(parseMarkdown("[x](/local)"), [{ t: "para", c: [{ t: "text", v: "x" }] }]));
test("HTML remains text", () => assert.deepEqual(parseMarkdown("<script>alert(1)</script>"), [{ t: "para", c: [{ t: "text", v: "<script>alert(1)</script>" }] }]));
test("ragged table", () => {
  const table = parseMarkdown("a | b\n---|---\n1\n2|3|4")[0] as { t: string; rows: unknown[][] };
  assert.equal(table.t, "table");
  assert.equal(table.rows[0].length, 2);
  assert.equal(table.rows[1].length, 2);
});
test("quote with list", () => assert.equal((parseMarkdown("> - a")[0] as { c: Array<{ t: string }> }).c[0].t, "list"));
test("horizontal rule", () => assert.deepEqual(parseMarkdown("***"), [{ t: "hr" }]));
test("escaped markers", () => assert.deepEqual(parseMarkdown("\\*x\\* \\$y\\$"), [{ t: "para", c: [{ t: "text", v: "*x* $y$" }] }]));
test("unclosed markers literal", () => assert.deepEqual(parseMarkdown("**open"), [{ t: "para", c: [{ t: "text", v: "**open" }] }]));
test("large input is bounded and fast", () => {
  const before = performance.now();
  parseMarkdown("a".repeat(250_000));
  assert.ok(performance.now() - before < perfBudgetMs(1_000));
});
test("random fuzz never throws", () => {
  let seed = 123456789;
  for (let n = 0; n < 2_000; n++) {
    let value = "";
    const length = n % 173;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      value += String.fromCharCode(seed % 256);
    }
    assert.doesNotThrow(() => parseMarkdown(value));
  }
});

test("unclosed markers on one long line stay linear", () => {
  for (const s of ["[".repeat(100_000), "[a](".repeat(50_000), `${"[a](".repeat(50_000)})`, "*a ".repeat(60_000), "`".repeat(100_000)]) {
    const started = Date.now();
    parseMarkdown(s);
    assert.ok(Date.now() - started < perfBudgetMs(1_000), `${s.slice(0, 4)}… took too long`);
  }
});
