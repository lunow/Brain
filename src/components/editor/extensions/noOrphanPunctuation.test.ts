import { describe, expect, it } from "vitest";
import { gluedRanges } from "./noOrphanPunctuation";

const glued = (text: string) => gluedRanges(text).map(([a, b]) => text.slice(a, b));

describe("gluedRanges", () => {
  it("keeps closing and opening quotes on the word", () => {
    expect(glued("Er sagte „Hallo“ laut.")).toEqual(["„H", "o“", "t."]);
    expect(glued('said "yes", then')).toEqual(['"y', 's",']);
  });

  it("reaches across a link's hidden target to the quote after it", () => {
    expect(glued('"[a b](https://x.de/p)"')).toEqual(['"[a', 'b](https://x.de/p)"']);
  });

  it("glues a word squeezed between punctuation as one stretch", () => {
    expect(glued("(a)")).toEqual(["(a)"]);
  });

  it("leaves punctuation between spaces and dashes alone", () => {
    expect(glued("a – b … c")).toEqual([]);
    expect(glued("Haus-Tür and a/b")).toEqual([]);
  });
});
