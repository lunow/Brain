import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { frontmatterExtension } from "./frontmatter";
import { buildDecorations, livePreviewField } from "./livePreview";

const extensions = [markdown({ base: markdownLanguage, extensions: [GFM, frontmatterExtension] }), livePreviewField];

function describeSet(state: EditorState, set: DecorationSet): string[] {
  const out: string[] = [];
  set.between(0, state.doc.length, (from, to, deco) => {
    const spec = deco.spec as { class?: string; attributes?: unknown; widget?: { constructor: { name: string } } };
    out.push(`${from}-${to} ${spec.class ?? ""} ${JSON.stringify(spec.attributes ?? "")} ${spec.widget?.constructor.name ?? ""}`);
  });
  return out.sort();
}

const SNIPPETS = [
  "x", " ", "\n", "\n\n", "**", "*", "`", "# ", "## ", "- ", "> ", "\"", "„", "“", "...", "--",
  "[a](https://e.com)", "```\n", "---\n", "| a | b |\n| - | - |\n| 1 | 2 |\n", "\\\n", "/tmp/x ", "me@x.de ",
];

// A small deterministic PRNG so failures reproduce.
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

const START = `---
lang: de
---

# Title

Er sagte „Hallo“ und **ging** nach *Hause*... Siehe [Link](https://example.com).

- item one
- [ ] task

> quoted line

\`\`\`js
const a = 1;
\`\`\`

| a | b |
| - | - |
| 1 | 2 |

Last paragraph with /some/path and \`code\`.


`;

describe("incremental live preview", () => {
  for (const seed of Array.from({ length: 50 }, (_, i) => i + 1)) {
    it(`matches a full rebuild after random edits (seed ${seed})`, () => {
      const rand = rng(seed);
      let state = EditorState.create({ doc: START, selection: EditorSelection.cursor(0), extensions });
      ensureSyntaxTree(state, state.doc.length, 5000);
      for (let step = 0; step < 300; step++) {
        const len = state.doc.length;
        const pos = Math.floor(rand() * (len + 1));
        const r = rand();
        if (r < 0.45) {
          const text = SNIPPETS[Math.floor(rand() * SNIPPETS.length)];
          state = state.update({ changes: { from: pos, insert: text }, selection: EditorSelection.cursor(pos + text.length) }).state;
        } else if (r < 0.65 && len > 0) {
          const to = Math.min(len, pos + 1 + Math.floor(rand() * 6));
          state = state.update({ changes: { from: pos, to }, selection: EditorSelection.cursor(pos) }).state;
        } else if (r < 0.85) {
          state = state.update({ selection: EditorSelection.cursor(pos) }).state;
        } else {
          const to = Math.min(len, pos + Math.floor(rand() * 40));
          state = state.update({ selection: EditorSelection.range(pos, to) }).state;
        }
        ensureSyntaxTree(state, state.doc.length, 5000);
        // Let a tree-only update through too, as the background parser would.
        state = state.update({}).state;
        // Against a full rebuild over the same syntax tree. (Not against a fresh
        // parse: Lezer's incremental reparse can legitimately differ from one,
        // e.g. in where a quote's lazy continuation ends.)
        const expected = describeSet(state, buildDecorations(state));
        const actual = describeSet(state, state.field(livePreviewField));
        if (actual.join("\n") !== expected.join("\n")) {
          const missing = expected.filter((e) => !actual.includes(e));
          const extra = actual.filter((a) => !expected.includes(a));
          expect({ step, doc: state.doc.toString(), missing, extra }).toEqual({ step, doc: state.doc.toString(), missing: [], extra: [] });
        }
      }
    });
  }
});
