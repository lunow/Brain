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

for (const shift of ["", "Shift+"]) {
  scenario(`${shift}Up and ${shift}Down never stop in the gap between blocks`, async (e) => {
    const lines = ["First paragraph.", "Second one here.", "# A heading here", "Another paragraph."];
    await e.open(lines.join("\n\n").replace("First", "Fir|st"));
    const { x } = await e.caret();
    for (const [key, order] of [["ArrowDown", [1, 2, 3]], ["ArrowUp", [2, 1, 0]]]) {
      for (const i of order) {
        await e.press(shift + key);
        const line = await e.evaluate("view().state.doc.lineAt(view().state.selection.main.head).text");
        eq(line, lines[i]);
        const at = (await e.caret()).x;
        assert.ok(Math.abs(at - x) < 15, `${key} moved sideways, from ${x} to ${at}`);
      }
    }
  });
}

for (const gap of [2, 3, 4, 5]) {
  scenario(`the text stays put while the caret passes ${gap - 1} blank lines`, async (e) => {
    const doc = `# ent${"\n".repeat(gap)}Es ist dunkel.\n\nAlles in Ordnung?`;
    const tops = () => e.evaluate(`[...document.querySelectorAll(".cm-line")].map((l) => Math.round(l.getBoundingClientRect().top))`);
    const lineNumber = () => e.evaluate("view().state.doc.lineAt(view().state.selection.main.head).number");
    await e.open(doc.replace("ent", "en|t"));
    const before = await tops();
    const passed = { ArrowDown: [], ArrowUp: [] };
    for (const key of ["ArrowDown", "ArrowUp"]) {
      const goal = key === "ArrowDown" ? gap + 1 : 1;
      while ((await lineNumber()) !== goal) {
        await e.press(key);
        await e.sleep(40);
        eq(await tops(), before);
        passed[key].push(await lineNumber());
        assert.ok(passed[key].length < 9, "never arrived");
      }
    }
    // The same stops on the way back.
    eq(passed.ArrowUp.slice(0, -1).reverse(), passed.ArrowDown.slice(0, -1));
  });
}

scenario("Enter between texts always moves them by a visible line, Backspace takes it back", async (e) => {
  for (const doc of ["One.|\n\nTwo.", "One.|\n\n\nTwo.", "One.|\n\n\n\nTwo.", "One.\n\n|\n\nTwo.", "One.\n\n|\nTwo.", "One.\n\n|Two.", "|Two."]) {
    await e.open(doc);
    let top = await e.topOf("Two");
    for (let i = 0; i < 3; i++) {
      await e.press("Enter");
      await e.sleep(40);
      const now = await e.topOf("Two");
      assert.ok(now - top >= 28 && now - top <= 44, `${JSON.stringify(doc)}: Enter ${i + 1} moved it by ${now - top}`);
      top = now;
    }
    for (let i = 0; i < 3; i++) {
      await e.press("Backspace");
      await e.sleep(40);
      const now = await e.topOf("Two");
      assert.ok(top - now >= 28 && top - now <= 44, `${JSON.stringify(doc)}: Backspace ${i + 1} moved it by ${top - now}`);
      top = now;
    }
  }
});

scenario("Shift+Right and Shift+Left cross the gap in one step", async (e) => {
  await e.open("ab|\n\ncd");
  await e.press("Shift+ArrowRight");
  eq(await e.doc(), "ab\n\n|cd");
  await e.press("Shift+ArrowLeft");
  eq(await e.doc(), "ab|\n\ncd");
});

scenario("Ctrl+Alt+Up selects the word, between commas, then the sentence, then the paragraph", async (e) => {
  const first = '"Alles in Ordnung?" fragt Taya';
  const sentence = `${first}, und reibt müde über seinen Rücken.`;
  const selected = () => e.evaluate("(() => { const s = view().state, m = s.selection.main; return s.sliceDoc(m.from, m.to); })()");
  await e.open(`# ent\n\n\n\n${sentence} Dann nichts.`.replace("Taya", "Ta|ya"));
  for (const expected of ["Taya", first, sentence, `${sentence} Dann nichts.`]) {
    await e.press("Ctrl+Alt+ArrowUp");
    eq(await selected(), expected);
  }
  await e.press("Ctrl+Alt+ArrowDown");
  eq(await selected(), sentence);
});

scenario("there's one cursor, as tall next to a quote as anywhere on the line", async (e) => {
  const carets = () => e.evaluate(`[...document.querySelectorAll(".cm-caret")].map((c) => { const r = c.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), height: r.height }; })`);
  await e.open("One.\n\n|\n\nTwo.");
  const [first, ...more] = await carets();
  eq(more, []);
  for (const char of 'W "b" `c`') {
    await e.press(char);
    const [now, ...others] = await carets();
    eq(others, []);
    eq([now.y, now.height], [first.y, first.height]);
  }
  for (let i = 0; i < 9; i++) await e.press("Backspace");
  eq(await carets(), [first]);
  // Hidden while text is selected, as the browser's is.
  await e.press("Ctrl+a");
  eq(await carets(), []);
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
  // Code is set in a little, so the caret can come out a letter further on.
  assert.match(await e.doc(), /\n\nB?\|B?elow\.$/);
});

scenario("an opening fence leaves the text below alone", async (e) => {
  await e.open("|\n\nafter **x**");
  await e.type("```js\na");
  eq(await e.doc(), "```js\na|\n```\n\nafter **x**");
  eq(await e.shown(5), "after x");
});

scenario("Alt+Up and Alt+Down swap paragraphs, which take each other's place", async (e) => {
  await e.open("One.\n\nTw|o.\n\n- a\n- b");
  const [one, two] = [await e.topOf("One"), await e.topOf("Two")];
  await e.press("Alt+ArrowUp");
  eq(await e.doc(), "Tw|o.\n\nOne.\n\n- a\n- b");
  eq([await e.topOf("Two"), await e.topOf("One")], [one, two]);
  await e.press("Alt+ArrowDown");
  await e.press("Alt+ArrowDown");
  eq(await e.doc(), "One.\n\n- a\n- b\n\nTw|o.");
});

// --- how lists, quotes and code are laid out ----------------------------------

/** Where the rows of the line holding `word` start, without its marker. */
const rowStarts = (e, word) =>
  e.evaluate(`(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(${JSON.stringify(word)}));
    const rows = new Map(), range = document.createRange(), walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      if (n.parentElement.closest(".cm-mkMarker, .cm-mkMarkerGap")) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) rows.set(Math.round(r.top), Math.min(rows.get(Math.round(r.top)) ?? 1e9, r.left));
    }
    return [...rows.values()];
  })()`);

const LONG = "word ".repeat(40).trim();
for (const [what, text] of [
  ["bullet", `- first ${LONG}`],
  ["nested bullet", `- a\n  - first ${LONG}`],
  ["task", `- [ ] first ${LONG}`],
  ["number", `9. nine\n10. first ${LONG}`],
  ["three-digit number", `123. first ${LONG}`],
  ["quote", `> first ${LONG}`],
]) {
  scenario(`wrapped rows line up under the text (${what})`, async (e) => {
    await e.open(`${text}\n\nend|`);
    const rows = await rowStarts(e, "first");
    assert.ok(rows.length > 1, "didn't wrap");
    for (const x of rows) assert.ok(Math.abs(x - rows[0]) < 1.5, `rows start at ${rows}`);
  });
}

scenario("a click checks a task off, and leaves the caret alone", async (e) => {
  await e.open("- [ ] a\n- [x] b\n\nte|xt");
  await e.click(await e.middle(".cm-mkCheckbox"));
  eq(await e.doc(), "- [x] a\n- [x] b\n\nte|xt");
  await e.click(await e.middle(".cm-mkCheckbox"));
  eq(await e.doc(), "- [ ] a\n- [x] b\n\nte|xt");
});

scenario("the caret skips markers, and Home stops at the text", async (e) => {
  await e.open("ab\n\n- c|d\n- [ ] ef\n> gh");
  await e.press("Home");
  eq(await e.doc(), "ab\n\n- |cd\n- [ ] ef\n> gh");
  await e.press("ArrowLeft");
  eq(await e.doc(), "ab|\n\n- cd\n- [ ] ef\n> gh");
  for (let i = 0; i < 4; i++) await e.press("ArrowRight"); // before c, d, the end, and e
  eq(await e.doc(), "ab\n\n- cd\n- [ ] |ef\n> gh");
});

scenario("code stays in place when its block opens", async (e) => {
  await e.open(`Top.|\n\n${CODE}\n\nBelow.`);
  await e.sleep(400);
  const place = () =>
    e.evaluate(`(() => { const walk = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
      const range = document.createRange(), out = [];
      for (let n; (n = walk.nextNode()); ) if (/^(let|Bel)/.test(n.textContent)) {
        range.setStart(n, 0); range.setEnd(n, 1);
        const r = range.getBoundingClientRect(); out.push([r.left, r.top]); }
      return out; })()`);
  const closed = await place();
  await e.click(await e.middle(".cm-mkCodeBlockContainer pre"));
  await e.sleep(200);
  const open = await place();
  eq(open.length, 3);
  open.forEach((at, i) => at.forEach((v, j) => assert.ok(Math.abs(v - closed[i][j]) <= 1, `${closed} became ${open}`)));
});

// --- languages ------------------------------------------------------------------

scenario("a file follows its workspace's language, unless it names its own", async (e) => {
  await e.open('"a" -- b|', { files: { "/en.md": '---\nlang: en\n---\n\n"a"' } });
  eq(await e.shown(), "“a” — b");
  await e.evaluate(`page.language = "de"; refetchWorkspaces()`);
  await e.sleep(200);
  eq(await e.shown(), "„a“ – b");
  eq(await e.evaluate(`document.querySelector(".cm-content").lang`), "de");
  await e.openFile("/en.md");
  eq(await e.shown(5), "“a”");
  eq(await e.evaluate(`document.querySelector(".cm-content").lang`), "en");
});

scenario("picking a language for the open file keeps the caret in its text", async (e) => {
  await e.open('"a" b|c');
  await e.evaluate(`writeFileLanguage("/a.md", "de")`);
  await e.sleep(200);
  eq(await e.doc(), '---\nlang: de\n---\n\n"a" b|c');
  eq(await e.shown(5), "„a“ bc");
  await e.type("x");
  await e.evaluate(`writeFileLanguage("/a.md", null)`);
  await e.sleep(200);
  eq(await e.doc(), '"a" bx|c');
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

scenario("zooming a table leaves the text's size alone, and the other way round", async (e) => {
  await e.open("Text|", { files: { "/t.csv": "name,city\nAda,London\n" } });
  const textSize = () => e.evaluate(`getComputedStyle(document.querySelector(".cm-content")).fontSize`);
  const cellSize = () => e.evaluate(`(() => { const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) if (n.textContent === "London") return getComputedStyle(n.parentElement).fontSize;
    return null; })()`);
  const show = async (file) => { await e.evaluate(`openFile("${file}")`); await e.sleep(400); };
  const text = await textSize();
  await show("/t.csv");
  const cell = await cellSize();
  assert.ok(cell, "the table didn't show");
  for (let i = 0; i < 3; i++) await e.press("Ctrl+=");
  await e.sleep(100);
  const bigCell = await cellSize();
  assert.ok(parseFloat(bigCell) > parseFloat(cell), `${cell} stayed ${bigCell}`);
  await show("/a.md");
  eq(await textSize(), text);
  await e.press("Ctrl+-");
  await e.sleep(100);
  assert.ok(parseFloat(await textSize()) < parseFloat(text));
  await show("/t.csv");
  eq(await cellSize(), bigCell);
});
