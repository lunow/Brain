import assert from "node:assert/strict";

const eq = assert.deepEqual;
export const scenarios = [];
const scenario = (name, run) => scenarios.push({ name, run });

// --- the caret and hidden marks ---------------------------------------------

for (const [key, from] of [["ArrowRight", "|ab **cd** ef"], ["ArrowLeft", "ab **cd** ef|"]]) {
  scenario(`${key} always moves the caret`, async (e) => {
    await e.open(from);
    let { x } = await e.caret();
    for (let i = 0; i < 8; i++) {
      await e.press(key);
      const now = await e.caret();
      assert.notEqual(now.x, x, `press ${i + 1} moved nothing: ${await e.doc()}`);
      x = now.x;
    }
  });
}

scenario("Backspace after bold text deletes a letter", async (e) => {
  await e.open("ab **cd**|");
  await e.press("Backspace");
  eq(await e.doc(), "ab **c|**");
});

scenario("Ctrl+B is for what's typed next, and spaces don't show the marks", async (e) => {
  await e.open("word |");
  await e.press("Ctrl+b");
  for (const char of "foo bar") {
    await e.press(char);
    assert.ok(!(await e.shown()).includes("*"), await e.shown());
  }
  await e.press("Ctrl+b");
  await e.type(" on");
  eq(await e.doc(), "word **foo bar** on|");
});

// --- links --------------------------------------------------------------------

scenario("a link shows its markdown while the caret is inside", async (e) => {
  await e.open("see| [docs](https://example.com/x) now");
  await e.press("ArrowRight");
  eq(await e.shown(), "see docs now");
  await e.press("ArrowRight");
  eq(await e.shown(), "see [docs](https://example.com/x) now");
  await e.press("End");
  eq(await e.shown(), "see docs now");
});

scenario("a click goes into a link, Ctrl+click opens it", async (e) => {
  await e.open("|see [docs](https://example.com/x) now");
  await e.click(await e.middle(".cm-mkLink"), "Ctrl");
  await e.sleep(100);
  eq(await e.evaluate("page.opened"), ["https://example.com/x"]);
  eq(await e.shown(), "see docs now");
  await e.click(await e.middle(".cm-mkLink"));
  eq(await e.shown(), "see [docs](https://example.com/x) now");
});

scenario("Ctrl+Shift+Down opens the link the caret is in", async (e) => {
  await e.open("see [do|cs](https://example.com/x) now");
  await e.press("Ctrl+Shift+ArrowDown");
  eq(await e.evaluate("page.opened"), ["https://example.com/x"]);
});

scenario("a long address wraps", async (e) => {
  await e.open(`x [lo|ng](https://example.com/${"abcdefghij".repeat(20)}) end`);
  assert.ok(await e.evaluate("view().contentDOM.scrollWidth <= view().contentDOM.clientWidth"));
});

// --- text that stays put --------------------------------------------------------

scenario("the text below doesn't move on a new paragraph's first letter", async (e) => {
  await e.open("First.|\n\nSecond.");
  await e.press("Enter");
  await e.sleep(60);
  const top = await e.topOf("Second");
  await e.press("a");
  await e.sleep(60);
  eq(await e.topOf("Second"), top);
});

for (const start of ["- x", "> x", "1. x"]) {
  scenario(`the line doesn't move while "${start}" is typed`, async (e) => {
    await e.open("First.|");
    await e.press("Enter");
    const { y } = await e.caret();
    for (const char of start) {
      await e.press(char);
      eq((await e.caret()).y, y);
    }
  });
}

scenario("every key of a dash with spaces moves the caret", async (e) => {
  await e.open("");
  let x = 0;
  for (const char of "a -- b") {
    await e.press(char);
    const now = (await e.caret()).x;
    assert.ok(now > x, JSON.stringify(char));
    x = now;
  }
  eq(await e.shown(), "a — b");
});

// --- lists, tables, code ----------------------------------------------------------

scenario("Tab changes a list item's level and never leaves the text", async (e) => {
  await e.open("1. a\n2. b|");
  await e.press("Tab");
  await e.type("Z");
  eq(await e.doc(), "1. a\n   1. bZ|");
  await e.press("Shift+Tab");
  eq(await e.doc(), "1. a\n2. bZ|");
  await e.open("text|");
  await e.press("Tab");
  await e.type("Z");
  eq(await e.doc(), "textZ|");
});

scenario("Tab goes through a table and adds a row at its end", async (e) => {
  await e.open("|T\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nB");
  await e.click(await e.middle(".cm-mkTable td", "1"));
  await e.type("x");
  await e.press("Tab");
  await e.type("y");
  await e.press("Tab");
  await e.type("new");
  await e.press("Shift+Tab");
  await e.type("Y");
  await e.press("Enter");
  eq(await e.evaluate("view().state.doc.toString()"), "T\n\n| a | b |\n| --- | --- |\n| x | Y |\n| new |  |\n\nB");
});

const CODE = "```js\nlet a = 1;\nlet b = 2;\n```";

scenario("a click in a code block edits it there", async (e) => {
  await e.open(`|Top.\n\n${CODE}\n\nBelow.`);
  await e.sleep(600); // highlighted
  const box = await e.evaluate(`(() => { const pre = document.querySelector(".cm-mkCodeBlockContainer pre");
    const walk = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT); let n;
    while ((n = walk.nextNode())) if (n.textContent.includes("2")) break;
    const at = n.textContent.indexOf("2"); const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 1);
    const c = r.getBoundingClientRect(); return { x: c.left + 1, y: c.top + c.height / 2 }; })()`);
  await e.click(box);
  await e.type("4");
  eq(await e.doc(), "Top.\n\n```js\nlet a = 1;\nlet b = 4|2;\n```\n\nBelow.");
});

scenario("Down goes into a code block, and out again", async (e) => {
  await e.open(`|Top.\n\n${CODE}\n\nBelow.`);
  await e.press("ArrowDown");
  eq(await e.doc(), `Top.\n\n|${CODE}\n\nBelow.`);
  for (let i = 0; i < 4; i++) await e.press("ArrowDown");
  eq(await e.doc(), `Top.\n\n${CODE}\n\n|Below.`);
});

scenario("an opening fence leaves the text below alone", async (e) => {
  await e.open("|\n\nafter **x**");
  await e.type("```js\na");
  eq(await e.doc(), "```js\na|\n```\n\nafter **x**");
  eq(await e.shown(5), "after x");
});

// --- moving between files -----------------------------------------------------------

for (const width of ["normal", "a4"]) {
  scenario(`going back to a file finds the same place (${width})`, async (e) => {
    const text = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} of a long text.`).join("\n\n");
    const first = () =>
      e.evaluate(`(() => { const top = document.querySelector("[data-document-editor]").getBoundingClientRect().top;
        return [...document.querySelectorAll(".cm-line")].find((l) => l.textContent && l.getBoundingClientRect().bottom > top).textContent; })()`);
    await e.open(`|${text}`, { width, files: { "/b.md": "Other." } });
    await e.evaluate(`document.querySelector("[data-document-editor]").scrollTop = 2500; 0`);
    await e.sleep(600);
    const before = await first();
    assert.notEqual(before, "Paragraph 0 of a long text.");
    await e.openFile("/b.md");
    await e.press("Ctrl+Alt+ArrowLeft");
    await e.ready("/a.md");
    await e.sleep(1000);
    eq(await first(), before);
  });
}
