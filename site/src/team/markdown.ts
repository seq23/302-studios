// PLAN.md and COSTS-AND-SIGNUPS.md, rendered to HTML on the server with `marked` (docs: marked.js.org/using_pro,
// renderer methods take token objects). Raw HTML in the docs is shown as text, never run; only http(s), mailto and
// same-site links stay links; a table gets a data-label on each cell so it can stack on a phone.
import { Marked, type Tokens } from "marked";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const md = new Marked({
  gfm: true,
  renderer: {
    html: (t: Tokens.HTML | Tokens.Tag) => esc(t.text),
    link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { href, tokens }: Tokens.Link) {
      const text = this.parser.parseInline(tokens);
      return /^(https?:\/\/|mailto:|\/|#)/i.test(href) ? `<a href="${esc(href)}">${text}</a>` : text;
    },
    image: ({ text }: Tokens.Image) => esc(text),
    table(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, t: Tokens.Table) {
      const labels = t.header.map((h) => h.text);
      const cell = (c: Tokens.TableCell, i: number, tag: "th" | "td") =>
        `<${tag}${tag === "td" ? ` data-label="${esc(labels[i] ?? "")}"` : ""}>${this.parser.parseInline(c.tokens)}</${tag}>`;
      const head = `<tr>${t.header.map((c, i) => cell(c, i, "th")).join("")}</tr>`;
      const body = t.rows.map((r) => `<tr>${r.map((c, i) => cell(c, i, "td")).join("")}</tr>`).join("");
      return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
    },
  },
});

export function renderMarkdown(src: string): string {
  return md.parse(src, { async: false }) as string;
}
