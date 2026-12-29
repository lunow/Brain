import { type EditorView, WidgetType } from "@codemirror/view";
import { openSourceOnClick } from "./codeClick";

export class CodeBlockWidget extends WidgetType {
  constructor(
    private code: string,
    private lang: string,
  ) {
    super();
  }

  eq(other: CodeBlockWidget) {
    return other.code === this.code && other.lang === this.lang;
  }

  toDOM(view: EditorView) {
    const container = document.createElement("div");
    container.className = "cm-mkCodeBlockContainer";
    openSourceOnClick(container, view, this.code);

    const fallback = document.createElement("pre");
    fallback.className = "cm-mkCodeBlockFallback";
    fallback.textContent = this.code;
    container.appendChild(fallback);

    // Loaded with the first code block, not at launch: Shiki is large.
    import("./shikiHighlighter")
      .then(({ highlightCodeToHtml }) => highlightCodeToHtml(this.code, this.lang || "text"))
      .then((html) => {
        container.innerHTML = html;
        // Shiki makes the block focusable; a click would take the focus from
        // the text, and typing would go nowhere.
        container.querySelector("pre")?.removeAttribute("tabindex");
      })
      .catch(() => {
        // Keep the plain-text fallback already in the DOM.
      });

    return container;
  }

  ignoreEvent() {
    return true;
  }
}
