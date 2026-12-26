import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";
import "katex/dist/katex.min.css";

const markdown = new MarkdownIt({ html: false }).use(katex, {
  trust: false, throwOnError: false, output: "htmlAndMathml"
});

export function renderPreview(element, source) {
  element.innerHTML = markdown.render(source);
}
