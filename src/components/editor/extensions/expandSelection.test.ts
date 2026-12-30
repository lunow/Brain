import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { expandSelection, expandSelectionExtension, quotePairs, sentencesOfLine, shrinkSelection } from "./expandSelection";

/** A minimal view stand-in (no DOM in vitest): the commands only read
 *  `state` and call `dispatch`. `|` in the doc marks the caret. */
function viewOf(marked: string) {
  const cursor = marked.indexOf("|");
  return {
    state: EditorState.create({
      doc: marked.replace("|", ""),
      selection: EditorSelection.cursor(cursor),
      extensions: expandSelectionExtension,
    }),
    dispatch(...specs: TransactionSpec[]) {
      this.state = this.state.update(...specs).state;
    },
  };
}

type View = ReturnType<typeof viewOf>;
const selected = (v: View) => v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
const run = (cmd: typeof expandSelection, v: View) => cmd(v as unknown as EditorView);

describe("expand selection", () => {
  it("goes word, quote, quote with marks, sentence, paragraph, document", () => {
    const v = viewOf('Intro.\n\nHe said "hel|lo there" and left. Then more.\nSame para.\n\nNext.');
    const steps: string[] = [];
    for (let i = 0; i < 6; i++) {
      run(expandSelection, v);
      steps.push(selected(v));
    }
    expect(steps).toEqual([
      "hello",
      "hello there",
      '"hello there"',
      'He said "hello there" and left.',
      'He said "hello there" and left. Then more.\nSame para.',
      v.state.doc.toString(),
    ]);
  });

  it("goes word, sentence, quote, quote with marks, sentence, paragraph when the quote holds several sentences", () => {
    const v = viewOf('Intro.\n\nHe said "Hello there. How are yo|u doing today?" and left. Then more.\n\nNext.');
    const steps: string[] = [];
    for (let i = 0; i < 6; i++) {
      run(expandSelection, v);
      steps.push(selected(v));
    }
    expect(steps).toEqual([
      "you",
      "How are you doing today?",
      "Hello there. How are you doing today?",
      '"Hello there. How are you doing today?"',
      'He said "Hello there. How are you doing today?" and left.',
      'He said "Hello there. How are you doing today?" and left. Then more.',
    ]);
  });

  it("selects the first sentence of a German quote", () => {
    const v = viewOf("„Ko|mm her. Sofort!“ rief sie.");
    run(expandSelection, v); // the word
    run(expandSelection, v);
    expect(selected(v)).toBe("Komm her.");
    run(expandSelection, v);
    expect(selected(v)).toBe("Komm her. Sofort!");
  });

  it("starts at the sentence outside quotes", () => {
    const v = viewOf("First one. Sec|ond one! Third.");
    run(expandSelection, v); // the word
    run(expandSelection, v);
    expect(selected(v)).toBe("Second one!");
  });

  it("handles German quotes", () => {
    const v = viewOf("Er sagte „gu|ten Tag“ laut.");
    run(expandSelection, v); // the word
    run(expandSelection, v);
    expect(selected(v)).toBe("guten Tag");
    run(expandSelection, v);
    expect(selected(v)).toBe("„guten Tag“");
  });

  it("leaves list markers out of the sentence", () => {
    const v = viewOf("- [ ] buy mi|lk");
    run(expandSelection, v); // the word
    run(expandSelection, v);
    expect(selected(v)).toBe("buy milk");
  });

  it("shrinks back step by step, and forgets the trail after a move", () => {
    const v = viewOf('A "b|c." d.');
    run(expandSelection, v);
    run(expandSelection, v);
    run(expandSelection, v);
    run(expandSelection, v);
    expect(selected(v)).toBe('A "bc." d.');
    run(shrinkSelection, v);
    expect(selected(v)).toBe('"bc."');
    run(shrinkSelection, v);
    expect(selected(v)).toBe("bc.");
    run(shrinkSelection, v);
    expect(selected(v)).toBe("bc");
    run(shrinkSelection, v);
    expect(v.state.selection.main.head).toBe(4);
    run(expandSelection, v);
    v.dispatch({ selection: EditorSelection.cursor(0) });
    run(shrinkSelection, v);
    expect(v.state.selection.main.head).toBe(0);
  });
});

describe("the word", () => {
  const word = (marked: string) => {
    const v = viewOf(marked);
    run(expandSelection, v);
    return selected(v);
  };
  it("comes first, from inside it or either end", () => {
    for (const marked of ["Die Au|gen auf", "Die |Augen auf", "Die Augen| auf"]) expect(word(marked)).toBe("Augen");
    expect(word("schwit|ziger Rücken.")).toBe("schwitziger");
    expect(word("Über| uns")).toBe("Über");
  });
  it("goes over hyphens and apostrophes, not quote marks", () => {
    expect(word("Eine E-Ma|il, bitte")).toBe("E-Mail");
    expect(word("So ge|ht's.")).toBe("geht's");
    expect(word("Er sagte 'ja|'.")).toBe("ja");
  });
});

describe("the section between commas", () => {
  /** What each press selects, after the first one selected the word. */
  const steps = (marked: string, presses: number) => {
    const v = viewOf(marked);
    run(expandSelection, v);
    return Array.from({ length: presses }, () => (run(expandSelection, v), selected(v)));
  };
  const dark = "Es ist längst wieder dunkel, als Pavel die Augen aufreißt und nach oben fährt.";

  it("comes first, then the sentence, then the paragraph", () => {
    expect(steps(dark.replace("längst", "län|gst") + " Dann nichts.\n\nEnde.", 3)).toEqual([
      "Es ist längst wieder dunkel",
      dark,
      `${dark} Dann nichts.`,
    ]);
    expect(steps(dark.replace("Pavel", "Pa|vel"), 2)).toEqual(["als Pavel die Augen aufreißt und nach oben fährt", dark]);
  });
  it("is found from right behind its comma or full stop, too", () => {
    const first = (marked: string) => {
      const v = viewOf(marked);
      run(expandSelection, v);
      return selected(v);
    };
    expect(first("Eins, na zwei,| drei.")).toBe("na zwei");
    expect(first("Eins, zwei, na drei.|")).toBe("na drei");
  });
  it("works the same inside quotes", () => {
    expect(steps('Er rief: "Komm he|r, es ist spät. Los!" und ging, ohne Licht.', 6)).toEqual([
      "Komm her",
      "Komm her, es ist spät.",
      "Komm her, es ist spät. Los!",
      '"Komm her, es ist spät. Los!"',
      'Er rief: "Komm her, es ist spät. Los!" und ging',
      'Er rief: "Komm her, es ist spät. Los!" und ging, ohne Licht.',
    ]);
    expect(steps("„Na, du|?“, fragte sie.", 3)).toEqual(["Na, du?", "„Na, du?“", "„Na, du?“, fragte sie."]);
  });
  it("isn't split by a comma inside a quotation, or in a number", () => {
    expect(steps('Sie sa|gte "ja, gut" und ging.', 1)).toEqual(['Sie sagte "ja, gut" und ging.']);
    expect(steps("Es kos|tet 3,50 Euro.", 1)).toEqual(["Es kostet 3,50 Euro."]);
  });
});

describe("quotePairs", () => {
  it("pairs straight quotes in turn and nests typographic ones", () => {
    expect(quotePairs('"a" "b"')).toEqual([[0, 2], [4, 6]]);
    expect(quotePairs("„a «b» c“")).toEqual([[3, 5], [0, 8]]);
    expect(quotePairs("it's")).toEqual([]);
  });
});

describe("sentencesOfLine", () => {
  it("ends a sentence after its closing quote", () => {
    const line = 'She said "Go." Then left.';
    expect(sentencesOfLine(line).map((s) => line.slice(s.from, s.to))).toEqual(['She said "Go."', "Then left."]);
  });
});
