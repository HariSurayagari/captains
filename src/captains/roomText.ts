/*
 * Text rules that the page and the server share. This file has no imports, so Node runs it as it
 * is: server/rooms.logic.ts reads it from here.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

/** One space for each UTF-16 unit, so the length stays the same for any character. */
const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Blanks inline code: each run of backticks up to the next run of the same length. */
function withoutSpans(text: string): string {
  const runs = [...text.matchAll(/`+/gu)];
  let plain = "";
  let from = 0;
  for (let open = 0; open < runs.length; open++) {
    const start = runs[open]!;
    const close = runs.findIndex((run, index) => index > open && run[0].length === start[0].length);
    // A run that nothing closes is just backticks.
    if (close < 0) continue;
    const end = runs[close]!.index + runs[close]![0].length;
    plain += text.slice(from, start.index) + blank(text.slice(start.index, end));
    from = end;
    open = close;
  }
  return plain + text.slice(from);
}

/**
 * The text with its code blanked out: every character of a fenced block (fences included) and of
 * inline code becomes a space. Line breaks stay, so line N of the result is line N of the text.
 *
 * A block opens on three or more backticks or tildes, indented by at most three spaces, and closes
 * on the same character, at least as many of them, with nothing after. Inline code may run over
 * line breaks, but not over an empty line or a block.
 */
export function withoutCode(text: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length === 0) return;
    out.push(...withoutSpans(paragraph.join("\n")).split("\n"));
    paragraph = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const marks = FENCE.exec(line);
    if (fence !== null) {
      const closes =
        marks !== null &&
        marks[1]![0] === fence[0] &&
        marks[1]!.length >= fence.length &&
        marks[2]!.trim() === "";
      if (closes) fence = null;
      out.push(blank(raw));
      continue;
    }
    // A backtick fence has no backtick after it: that would be inline code.
    if (marks !== null && !(marks[1]![0] === "`" && marks[2]!.includes("`"))) {
      flush();
      fence = marks[1]!;
      out.push(blank(raw));
      continue;
    }
    if (line.trim() === "") {
      flush();
      out.push(raw);
      continue;
    }
    paragraph.push(raw);
  }
  flush();
  return out.join("\n");
}
