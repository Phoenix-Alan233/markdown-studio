import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection, placeholder } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";

const colors = HighlightStyle.define([
  { tag: tags.heading, color: "#245b49", fontWeight: "700" },
  { tag: tags.processingInstruction, color: "#96866d" },
  { tag: tags.link, color: "#526daf" },
  { tag: tags.url, color: "#59757a" },
  { tag: tags.monospace, color: "#9b5237" },
  { tag: tags.quote, color: "#757962" },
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
