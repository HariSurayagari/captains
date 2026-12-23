import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { linesOf, mentionAt, type RoomEntry, type RoomMember, splitThreads } from "./rooms";

const MAC = EnvironmentId.make("mac");
const OTHER = EnvironmentId.make("linux");
const AT = "2026-12-20T12:00:00.000Z";
const hosted = (id: string, env = "mac") => `https://app.t3.codes/threads/${env}/${id}`;

const userMsg = (seq: number, text = "hi"): RoomEntry => ({
  seq,
  at: AT,
  from: { kind: "user" },
  kind: "message",
  text,
});

const agentMsg = (seq: number, name: string, text = "done"): RoomEntry => ({
  seq,
  at: AT,
  from: { kind: "agent", threadId: `t-${name}`, name },
  kind: "message",
  text,
});

const agentPass = (seq: number, name: string): RoomEntry => ({
  seq,
  at: AT,
  from: { kind: "agent", threadId: `t-${name}`, name },
  kind: "pass",
  text: "",
});

const agentError = (seq: number, name: string, text = "failed"): RoomEntry => ({
  seq,
  at: AT,
  from: { kind: "agent", threadId: `t-${name}`, name },
  kind: "error",
  text,
});

const userPass = (seq: number): RoomEntry => ({
  seq,
  at: AT,
  from: { kind: "user" },
  kind: "pass",
  text: "",
});

const MEMBERS: ReadonlyArray<RoomMember> = [
  { threadId: "t-alpha", name: "alpha", role: "builder" },
  { threadId: "t-beta", name: "beta_2", role: "reviewer" },
  { threadId: "t-front", name: "front-end", role: "ui" },
];

describe("splitThreads", () => {
  it("extracts link-only lines, keeps mixed lines, and deduplicates threads", () => {
    const onlyOne = splitThreads(hosted("solo"), MAC);
    expect(onlyOne).toEqual({
      text: "",
      threads: [{ environmentId: MAC, threadId: "solo" }],
    });

    const input = [
      "Working on it.",
      hosted("t-1"),
      `[Build](${hosted("t-1")})`,
      "<t3-thread://v1/t-2>",
      "[Fix](t3-thread://v1/t-3)",
      "<t3-thread://v2/linux/t-4>",
      `Started [Build](${hosted("t-1")}) for you`,
      "<t3-thread://v1/t-1>",
      hosted("t-1", "linux"),
      "Docs at https://example.com",
    ].join("\n");

    expect(splitThreads(input, MAC)).toEqual({
      text: [
        "Working on it.",
        `Started [Build](${hosted("t-1")}) for you`,
        "Docs at https://example.com",
      ].join("\n"),
      threads: [
        { environmentId: MAC, threadId: "t-1" },
        { environmentId: MAC, threadId: "t-2" },
        { environmentId: MAC, threadId: "t-3" },
        { environmentId: OTHER, threadId: "t-4" },
        { environmentId: OTHER, threadId: "t-1" },
      ],
    });
  });

  it("leaves fenced code blocks untouched and resumes normally after closing", () => {
    const backtick = [hosted("before"), "```ts", hosted("inside-bt"), "```", hosted("after")].join(
      "\n",
    );
    expect(splitThreads(backtick, MAC)).toEqual({
      text: ["```ts", hosted("inside-bt"), "```"].join("\n"),
      threads: [
        { environmentId: MAC, threadId: "before" },
        { environmentId: MAC, threadId: "after" },
      ],
    });

    const tilde = ["~~~md", hosted("inside-tl"), "~~~", hosted("after-tl")].join("\n");
    expect(splitThreads(tilde, MAC)).toEqual({
      text: ["~~~md", hosted("inside-tl"), "~~~"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "after-tl" }],
    });

    const unclosedBacktick = ["```", hosted("stay-1"), "~~~", hosted("stay-2")].join("\n");
    expect(splitThreads(unclosedBacktick, MAC)).toEqual({
      text: unclosedBacktick,
      threads: [],
    });

    const unclosedTilde = ["~~~", hosted("stay-3"), "```", hosted("stay-4")].join("\n");
    expect(splitThreads(unclosedTilde, MAC)).toEqual({
      text: unclosedTilde,
      threads: [],
    });
  });

  it("matches fence character, length, trailing text, and indentation strictly", () => {
    const nestedBackticks = [
      "````",
      hosted("in-1"),
      "```",
      hosted("in-2"),
      "````",
      hosted("out-1"),
    ].join("\n");
    expect(splitThreads(nestedBackticks, MAC)).toEqual({
      text: ["````", hosted("in-1"), "```", hosted("in-2"), "````"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "out-1" }],
    });

    const longerBacktickClose = ["````", hosted("in-long"), "`````", hosted("out-long")].join("\n");
    expect(splitThreads(longerBacktickClose, MAC)).toEqual({
      text: ["````", hosted("in-long"), "`````"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "out-long" }],
    });

    const nestedTildes = [
      "~~~~",
      hosted("tl-1"),
      "~~~",
      hosted("tl-2"),
      "~~~~",
      hosted("tl-out"),
    ].join("\n");
    expect(splitThreads(nestedTildes, MAC)).toEqual({
      text: ["~~~~", hosted("tl-1"), "~~~", hosted("tl-2"), "~~~~"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "tl-out" }],
    });

    const longerTildeClose = ["~~~~", hosted("tl-in-long"), "~~~~~", hosted("tl-out-long")].join(
      "\n",
    );
    expect(splitThreads(longerTildeClose, MAC)).toEqual({
      text: ["~~~~", hosted("tl-in-long"), "~~~~~"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "tl-out-long" }],
    });

    const mixedChars = [
      "```",
      "~~~",
      hosted("still-bt"),
      "```",
      "~~~",
      "```",
      hosted("still-tl"),
      "~~~",
    ].join("\n");
    expect(splitThreads(mixedChars, MAC)).toEqual({
      text: mixedChars,
      threads: [],
    });

    const closerWithInfo = [
      "```",
      hosted("info-1"),
      "```ts",
      hosted("info-2"),
      "```   ",
      hosted("after-spaces"),
      "~~~",
      hosted("tl-info-1"),
      "~~~txt",
      hosted("tl-info-2"),
      "~~~  ",
      hosted("after-tl-spaces"),
    ].join("\n");
    expect(splitThreads(closerWithInfo, MAC)).toEqual({
      text: [
        "```",
        hosted("info-1"),
        "```ts",
        hosted("info-2"),
        "```   ",
        "~~~",
        hosted("tl-info-1"),
        "~~~txt",
        hosted("tl-info-2"),
        "~~~",
      ].join("\n"),
      threads: [
        { environmentId: MAC, threadId: "after-spaces" },
        { environmentId: MAC, threadId: "after-tl-spaces" },
      ],
    });

    const threeSpaceFence = ["   ```", hosted("indented-3"), "   ```", hosted("after-3")].join(
      "\n",
    );
    expect(splitThreads(threeSpaceFence, MAC)).toEqual({
      text: ["   ```", hosted("indented-3"), "   ```"].join("\n"),
      threads: [{ environmentId: MAC, threadId: "after-3" }],
    });

    const fourSpaceOpen = ["    ```", hosted("not-fenced")].join("\n");
    expect(splitThreads(fourSpaceOpen, MAC)).toEqual({
      text: "    ```",
      threads: [{ environmentId: MAC, threadId: "not-fenced" }],
    });

    const fourSpaceClose = ["```", "    ```", hosted("still-open")].join("\n");
    expect(splitThreads(fourSpaceClose, MAC)).toEqual({
      text: fourSpaceClose,
      threads: [],
    });
  });

  it("does not open a block on backticks after the opening run", () => {
    const inlineThenLink = ["```word```", hosted("after-word")].join("\n");
    expect(splitThreads(inlineThenLink, MAC)).toEqual({
      text: "```word```",
      threads: [{ environmentId: MAC, threadId: "after-word" }],
    });

    const inlineWithLink = `\`\`\`word\`\`\` ${hosted("same-line")}`;
    expect(splitThreads(inlineWithLink, MAC)).toEqual({
      text: inlineWithLink,
      threads: [{ environmentId: MAC, threadId: "same-line" }],
    });

    const tripleWrappedLink = [`\`\`\`${hosted("code-only")}\`\`\``, hosted("real-link")].join(
      "\n",
    );
    expect(splitThreads(tripleWrappedLink, MAC)).toEqual({
      text: `\`\`\`${hosted("code-only")}\`\`\``,
      threads: [{ environmentId: MAC, threadId: "real-link" }],
    });
  });

  it("leaves links inside simple single-, double-, and triple-backtick inline code alone", () => {
    const samples = [
      `\`${hosted("t-1")}\``,
      `\`\`${hosted("t-2")}\`\``,
      "```<t3-thread://v1/t-3>```",
    ];
    for (const sample of samples) {
      expect(splitThreads(sample, MAC)).toEqual({
        text: sample,
        threads: [],
      });
    }
  });

  it("does not extract a thread link from multi-backtick inline code containing inner backticks", () => {
    const line = `\`\`use \`x\` and ${hosted("t-1")}\`\``;
    expect(splitThreads(line, MAC)).toEqual({
      text: line,
      threads: [],
    });
  });

  it("still extracts a real thread link placed between a multi-backtick code span containing a backtick and another code span", () => {
    const line = `\`\`a\`b\`\` ${hosted("t-1")} \`c\``;
    expect(splitThreads(line, MAC)).toEqual({
      text: line,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });
  });

  it("keeps inline code and non-thread URLs on a line that also has a real thread link", () => {
    const withInlineCode = `\`${hosted("t-1")}\` ${hosted("t-2")}`;
    expect(splitThreads(withInlineCode, MAC)).toEqual({
      text: withInlineCode,
      threads: [{ environmentId: MAC, threadId: "t-2" }],
    });

    const withOtherUrl = `https://example.com/docs ${hosted("t-3")}`;
    expect(splitThreads(withOtherUrl, MAC)).toEqual({
      text: withOtherUrl,
      threads: [{ environmentId: MAC, threadId: "t-3" }],
    });
  });

  it("handles multi-line inline code, empty-line breaks, unmatched fences, and fences after unfinished inline code", () => {
    const lfSpan = `\`note\n${hosted("t-1")}\``;
    expect(splitThreads(lfSpan, MAC)).toEqual({ text: lfSpan, threads: [] });

    const crlfSpan = `\`note\r\n${hosted("t-1")}\``;
    expect(splitThreads(crlfSpan, MAC)).toEqual({ text: crlfSpan, threads: [] });

    const afterSpan = `\`note\nend\` ${hosted("t-1")}`;
    expect(splitThreads(afterSpan, MAC)).toEqual({
      text: afterSpan,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });

    const afterLeadingSpan = `\`abcd\` ${hosted("t-1")}`;
    expect(splitThreads(afterLeadingSpan, MAC)).toEqual({
      text: afterLeadingSpan,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });

    const brokenByEmptyLine = ["`note", "", `see ${hosted("t-1")}\``].join("\n");
    expect(splitThreads(brokenByEmptyLine, MAC)).toEqual({
      text: brokenByEmptyLine,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });

    const fenceAfterUnclosedSpan = [
      "`unclosed",
      "```",
      hosted("in-fence"),
      "```",
      `see ${hosted("after")}\``,
    ].join("\n");
    expect(splitThreads(fenceAfterUnclosedSpan, MAC)).toEqual({
      text: fenceAfterUnclosedSpan,
      threads: [{ environmentId: MAC, threadId: "after" }],
    });

    const unmatchedFenceRun = `Use \`\`\` to start a block, ${hosted("t-1")}`;
    expect(splitThreads(unmatchedFenceRun, MAC)).toEqual({
      text: unmatchedFenceRun,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });
  });

  it("recognizes fenced code blocks with Windows line endings", () => {
    const crlfFence = ["```ts", hosted("in-crlf"), "```", hosted("out-crlf")].join("\r\n");
    expect(splitThreads(crlfFence, MAC)).toEqual({
      text: ["```ts", hosted("in-crlf"), "```"].join("\r\n"),
      threads: [{ environmentId: MAC, threadId: "out-crlf" }],
    });

    const unclosedByInfo = ["```", hosted("in-1"), "```ts", hosted("in-2")].join("\r\n");
    expect(splitThreads(unclosedByInfo, MAC)).toEqual({
      text: unclosedByInfo,
      threads: [],
    });
  });

  it("keeps leading spaces on the first kept line while stripping leading empty lines and trailing whitespace", () => {
    expect(splitThreads("\n  \n\t\n   first\n  second   \n\t", MAC)).toEqual({
      text: "   first\n  second",
      threads: [],
    });

    expect(splitThreads("\r\n  \r\n   first\r\n", MAC)).toEqual({
      text: "   first",
      threads: [],
    });

    expect(splitThreads(`${hosted("t-1")}\n\n    const x = 1;\n  `, MAC)).toEqual({
      text: "    const x = 1;",
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });
  });

  it("extracts thread links after inline code in list items and blockquotes", () => {
    const bullet = `- \`auth\` ${hosted("t-1")}`;
    expect(splitThreads(bullet, MAC)).toEqual({
      text: bullet,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });

    const numbered = `1. \`build\` see ${hosted("t-2")}`;
    expect(splitThreads(numbered, MAC)).toEqual({
      text: numbered,
      threads: [{ environmentId: MAC, threadId: "t-2" }],
    });

    const quote = `> \`ref\` ${hosted("t-3")}`;
    expect(splitThreads(quote, MAC)).toEqual({
      text: quote,
      threads: [{ environmentId: MAC, threadId: "t-3" }],
    });
  });

  it("extracts thread links when leading inline code precedes an unmatched fence marker", () => {
    const backticks = `\`fence\` \`\`\` ${hosted("t-1")}`;
    expect(splitThreads(backticks, MAC)).toEqual({
      text: backticks,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });

    const tildes = `\`fence\` ~~~ ${hosted("t-2")}`;
    expect(splitThreads(tildes, MAC)).toEqual({
      text: tildes,
      threads: [{ environmentId: MAC, threadId: "t-2" }],
    });
  });

  it("extracts a thread link after multi-line inline code ending on a four-space-indented continuation line", () => {
    const input = `\`note\n    end\` ${hosted("t-1")}`;
    expect(splitThreads(input, MAC)).toEqual({
      text: input,
      threads: [{ environmentId: MAC, threadId: "t-1" }],
    });
  });
});

describe("linesOf", () => {
  it("returns an empty array for an empty log", () => {
    expect(linesOf([])).toEqual([]);
  });

  it("merges consecutive agent passes into one deduplicated passes line", () => {
    const log = [
      agentPass(1, "alpha"),
      agentPass(2, "beta"),
      agentPass(3, "alpha"),
      agentPass(4, "gamma"),
    ];
    expect(linesOf(log)).toEqual([{ kind: "passes", key: 1, names: ["alpha", "beta", "gamma"] }]);
  });

  it("breaks passes runs on messages, errors, and non-agent passes", () => {
    const uMsg = userMsg(2, "question");
    const aMsg = agentMsg(4, "beta", "answer");
    const err = agentError(6, "gamma", "failed");
    const uPass = userPass(8);
    const log = [
      agentPass(1, "alpha"),
      uMsg,
      agentPass(3, "alpha"),
      aMsg,
      agentPass(5, "alpha"),
      err,
      agentPass(7, "alpha"),
      uPass,
      agentPass(9, "alpha"),
    ];
    expect(linesOf(log)).toEqual([
      { kind: "passes", key: 1, names: ["alpha"] },
      { kind: "message", entry: uMsg },
      { kind: "passes", key: 3, names: ["alpha"] },
      { kind: "message", entry: aMsg },
      { kind: "passes", key: 5, names: ["alpha"] },
      { kind: "message", entry: err },
      { kind: "passes", key: 7, names: ["alpha"] },
      { kind: "message", entry: uPass },
      { kind: "passes", key: 9, names: ["alpha"] },
    ]);
  });
});

describe("mentionAt", () => {
  it("lists all and matching member names after @ at start or whitespace", () => {
    expect(mentionAt("@", 1, MEMBERS)).toEqual({
      start: 1,
      names: ["all", "alpha", "beta_2", "front-end"],
    });
    expect(mentionAt("hi @AL", 6, MEMBERS)).toEqual({ start: 4, names: ["all", "alpha"] });
    expect(mentionAt("line1\n@beta_", 12, MEMBERS)).toEqual({ start: 7, names: ["beta_2"] });
    expect(mentionAt("tab\t@front-", 11, MEMBERS)).toEqual({ start: 5, names: ["front-end"] });
  });

  it("respects a mid-text caret and supports composing a second mention", () => {
    const text = "ask @be later";
    const caret = 7;
    const mention = mentionAt(text, caret, MEMBERS);
    expect(mention).toEqual({ start: 5, names: ["beta_2"] });
    const spliced = `${text.slice(0, mention!.start)}${mention!.names[0]!} ${text.slice(caret).trimStart()}`;
    expect(spliced).toBe("ask @beta_2 later");

    expect(mentionAt("@alpha @be", 10, MEMBERS)).toEqual({ start: 8, names: ["beta_2"] });
  });

  it("returns null outside a valid mention or when no name matches", () => {
    const nullCases: Array<[string, number]> = [
      ["", 0],
      ["plain text", 10],
      ["@alpha", 0],
      ["hi @alpha", 2],
      ["@alpha ", 7],
      ["me@al", 5],
      ["@@al", 4],
      ["(@al", 4],
      ["@zzz", 4],
    ];
    for (const [text, caret] of nullCases) {
      expect(mentionAt(text, caret, MEMBERS), `${text}@${caret}`).toBeNull();
    }
  });

  it("handles an empty member list", () => {
    expect(mentionAt("@", 1, [])).toEqual({ start: 1, names: ["all"] });
    expect(mentionAt("@z", 2, [])).toBeNull();
  });
});
