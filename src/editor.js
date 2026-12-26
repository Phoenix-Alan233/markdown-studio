import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection, placeholder } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";

const colors = HighlightStyle.define([
  { tag: tags.heading, color: "var(--heading)", fontWeight: "700" },
  { tag: [tags.processingInstruction, tags.quote], color: "var(--muted)" },
  { tag: [tags.link, tags.url], color: "var(--accent)" },
  { tag: tags.monospace, color: "var(--inline-code)" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" }
]);

export function mountEditor(parent, text, awareness) {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: text.toString(),
      extensions: [
        lineNumbers(), drawSelection(), highlightActiveLine(), EditorView.lineWrapping,
        markdown(), syntaxHighlighting(colors),
        placeholder("开始写 Markdown…"),
        EditorView.contentAttributes.of({ "aria-label": "Markdown 正文", spellcheck: "false" }),
        yCollab(text, awareness), keymap.of([...yUndoManagerKeymap, ...defaultKeymap])
      ]
    })
  });
}
