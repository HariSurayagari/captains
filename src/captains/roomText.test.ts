import { describe, expect, it } from "vite-plus/test";

import { withoutCode } from "./roomText";

function assertSameShape(input: string, output: string) {
  expect(output.length).toBe(input.length);
  expect(output.split("\n").map((line) => line.length)).toEqual(
    input.split("\n").map((line) => line.length),
  );
}

describe("withoutCode", () => {
  it("keeps plain text and odd inputs with the same length and line breaks", () => {
    const cases: ReadonlyArray<[string, string]> = [
      ["", ""],
      ["hello\nworld", "hello\nworld"],
      ["\r", "\r"],
      ["a\rb", "a\rb"],
      ["`", "`"],
      ["``", "``"],
      ["```", "   "],
      ["````", "    "],
      ["```\ncode", "   \n    "],
      ["```\ncode\n", "   \n    \n"],
      ["\t```", "\t```"],
      ["```\n\tcode\n```", "   \n     \n   "],
    ];

    for (const [input, expected] of cases) {
      const output = withoutCode(input);
      expect(output, JSON.stringify(input)).toBe(expected);
      assertSameShape(input, output);
    }
  });

  it("matches fenced block character, length, trailing text, info text, and indentation", () => {
    const cases: ReadonlyArray<[string, string]> = [
      ["before\n```ts\nconst x = 1;\n```\nafter", "before\n     \n            \n   \nafter"],
      ["before\n~~~md\nhello\n~~~\nafter", "before\n     \n     \n   \nafter"],
      ["```\n~~~\nstill\n```\nafter", "   \n   \n     \n   \nafter"],
      ["~~~\n```\nstill\n~~~\nafter", "   \n   \n     \n   \nafter"],
      ["````\n```\nstill\n`````\nafter", "    \n   \n     \n     \nafter"],
      ["~~~~\n~~~\nstill\n~~~~~\nafter", "    \n   \n     \n     \nafter"],
      ["```\na\n```ts\nb\n```   \nout", "   \n \n     \n \n      \nout"],
      ["~~~\na\n~~~txt\nb\n~~~  \nout", "   \n \n      \n \n     \nout"],
      ["   ```\nin\n   ```\nout", "      \n  \n      \nout"],
      ["    ```\nout", "    ```\nout"],
      ["```\n    ```\nstill", "   \n       \n     "],
      ["```\n\t```\nstill", "   \n    \n     "],
      ["```word```\nafter", "          \nafter"],
      ["```ts `x`\nafter", "```ts    \nafter"],
      ["~~~word~~~\nin\n~~~\nout", "          \n  \n   \nout"],
      ["before\n```\nin\n\nstill", "before\n   \n  \n\n     "],
    ];

    for (const [input, expected] of cases) {
      const output = withoutCode(input);
      expect(output, JSON.stringify(input)).toBe(expected);
      assertSameShape(input, output);
    }
  });

  it("blanks inline code spans by exact length across line breaks without crossing empty lines or fences", () => {
    const cases: ReadonlyArray<[string, string]> = [
      ["a `b` c ``d `e` f`` g ```h ``i`` j``` k", "a     c             g                 k"],
      ["Use ``` to start, check this", "Use ``` to start, check this"],
      ["``a`b`c", "``a   c"],
      ["`a``b`c``", "      c``"],
      ["`a``b```c``d`", "             "],
      ["``` x `` y ` z `` w ` v", "``` x             w ` v"],
      ["before `line1\nline2` after", "before       \n       after"],
      ["`first\n\nsecond`", "`first\n\nsecond`"],
      ["`first\n   \nsecond`", "`first\n   \nsecond`"],
      ["`first\n\t\nsecond`", "`first\n\t\nsecond`"],
      ["`unclosed\n```\ninside\n```\nafter`", "`unclosed\n   \n      \n   \nafter`"],
      ["`ok` `unclosed\n~~~\ninside\n~~~\nafter`", "     `unclosed\n   \n      \n   \nafter`"],
    ];

    for (const [input, expected] of cases) {
      const output = withoutCode(input);
      expect(output, JSON.stringify(input)).toBe(expected);
      assertSameShape(input, output);
    }
  });

  it("handles Windows line endings on fences and multi-line inline code", () => {
    const cases: ReadonlyArray<[string, string]> = [
      ["```\r\ninside\r\n```\r\noutside", "    \n       \n    \noutside"],
      ["```ts\r\ninside\r\n```   \r\noutside", "      \n       \n       \noutside"],
      ["```\r\ninside\r\n```ts\r\nstill", "    \n       \n      \n     "],
      ["`first\r\nsecond` outside", "       \n        outside"],
      ["`first\r\n\r\nsecond`", "`first\r\n\r\nsecond`"],
      ["```\r", "    "],
    ];

    for (const [input, expected] of cases) {
      const output = withoutCode(input);
      expect(output, JSON.stringify(input)).toBe(expected);
      assertSameShape(input, output);
    }
  });

  it("preserves string length and offsets when code contains non-BMP characters", () => {
    const inline = "`🚀` @beta";
    const inlineOut = withoutCode(inline);
    assertSameShape(inline, inlineOut);
    expect(inlineOut.indexOf("@beta")).toBe(inline.indexOf("@beta"));

    const fenced = "```\n🚀\n```\n@beta";
    const fencedOut = withoutCode(fenced);
    assertSameShape(fenced, fencedOut);
    expect(fencedOut.indexOf("@beta")).toBe(fenced.indexOf("@beta"));
  });
});
