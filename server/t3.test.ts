import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { askThread, isWaitingForInput, readResult, threadState } from "./t3.ts";

const tempDirs: string[] = [];

const makeTempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "captains-t3-"));
  tempDirs.push(dir);
  return dir;
};

const writeFakeT3 = async (dir: string, name: string, body: string) => {
  const scriptPath = join(dir, name);
  await writeFile(scriptPath, `#!${process.execPath}\n${body}\n`, "utf8");
  await chmod(scriptPath, 0o755);
  return scriptPath;
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("readResult", () => {
  it("reports waiting when exit code is 2", () => {
    assert.deepEqual(readResult(2, '{"status":"completed","reply":"ignored"}', "err"), {
      status: "waiting",
    });
  });

  it("returns completed text on exit code 0 and completed status", () => {
    assert.deepEqual(readResult(0, JSON.stringify({ status: "completed", reply: "hello" }), ""), {
      status: "completed",
      text: "hello",
    });
    assert.deepEqual(readResult(0, JSON.stringify({ status: "completed", reply: null }), ""), {
      status: "completed",
      text: null,
    });
    assert.deepEqual(readResult(0, JSON.stringify({ status: "completed" }), ""), {
      status: "completed",
      text: null,
    });
  });

  it("returns failed for non-completed JSON, non-zero exit codes, and unparseable output", () => {
    assert.deepEqual(readResult(0, JSON.stringify({ status: "failed", error: "denied" }), ""), {
      status: "failed",
      error: "denied",
    });
    assert.deepEqual(readResult(0, JSON.stringify({ status: "cancelled" }), ""), {
      status: "failed",
      error: "the run ended as cancelled",
    });
    assert.deepEqual(readResult(1, JSON.stringify({ status: "completed", reply: "nope" }), ""), {
      status: "failed",
      error: "the run ended as completed",
    });
    assert.deepEqual(readResult(1, "not-json", "line one\nfinal error line\n"), {
      status: "failed",
      error: "final error line",
    });
    assert.deepEqual(readResult(1, "not-json", "  \n"), {
      status: "failed",
      error: "t3 stopped with code 1",
    });
    assert.deepEqual(readResult(null, "", ""), {
      status: "failed",
      error: "t3 stopped with code null",
    });
    assert.deepEqual(readResult(0, "null", "fallback"), {
      status: "failed",
      error: "fallback",
    });
  });
});

describe("isWaitingForInput", () => {
  it("returns true only when JSON has thread.waitingForInput === true", () => {
    assert.equal(isWaitingForInput('{"thread":{"waitingForInput":true}}'), true);
    assert.equal(
      isWaitingForInput('\n  {\n  "thread": { "id": "t-1", "waitingForInput": true },\n  "messages": []\n}\n'),
      true,
    );

    const falseCases = [
      '{"thread":{"waitingForInput":false}}',
      '{"thread":{}}',
      '{"thread":null}',
      '{"thread":"true"}',
      '{"thread":{"waitingForInput":"true"}}',
      '{"thread":{"waitingForInput":1}}',
      '{"waitingForInput":true}',
      "{}",
      "null",
      "true",
      "[]",
      "",
      "not-json",
    ];
    for (const sample of falseCases) {
      assert.equal(isWaitingForInput(sample), false, `expected false for: ${sample}`);
    }
  });
});

describe("threadState", () => {
  it("returns free or waiting on exit code 0 with a thread object", () => {
    assert.equal(threadState(0, '{"thread":{"waitingForInput":false}}'), "free");
    assert.equal(threadState(0, '{"thread":{}}'), "free");
    assert.equal(threadState(0, '{"thread":{"id":"t-1"}}'), "free");
    assert.equal(threadState(0, '{"thread":{"waitingForInput":null}}'), "free");
    assert.equal(threadState(0, '{"thread":{"waitingForInput":true}}'), "waiting");
    assert.equal(
      threadState(0, '\n  { "thread": { "id": "t-1", "waitingForInput": true }, "messages": [] }\n'),
      "waiting",
    );
  });

  it("returns unknown for non-zero or null exits, unreadable JSON, or missing/non-object thread", () => {
    const unknownCases: Array<[number | null, string]> = [
      [1, '{"thread":{"waitingForInput":false}}'],
      [1, '{"thread":{"waitingForInput":true}}'],
      [2, '{"thread":{"waitingForInput":false}}'],
      [null, '{"thread":{"waitingForInput":false}}'],
      [0, ""],
      [0, "not-json"],
      [0, '{"thread":{"waitingForInput":false'],
      [0, "{}"],
      [0, "null"],
      [0, "[]"],
      [0, "true"],
      [0, '{"thread":null}'],
      [0, '{"thread":"yes"}'],
      [0, '{"thread":123}'],
      [0, '{"thread":false}'],
      [0, '{"waitingForInput":false}'],
    ];
    for (const [code, out] of unknownCases) {
      assert.equal(threadState(code, out), "unknown", `code=${code} out=${out}`);
    }
  });

  it("treats a JSON array thread value as unknown and never sends", async () => {
    assert.equal(threadState(0, '{"thread":[]}'), "unknown");

    const dir = await makeTempDir();
    const logPath = join(dir, "calls.jsonl");
    const fake = await writeFakeT3(
      dir,
      "fake-array-thread",
      `import { appendFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input }) + "\\n");
  if (process.argv[3] === "show") {
    process.stdout.write('{"thread":[]}');
    return;
  }
  process.stdout.write(JSON.stringify({ status: "completed", reply: "must not send" }));
});`,
    );

    const result = await askThread(fake)("t-1", "room prompt", new AbortController().signal);
    assert.equal(result.status, "failed");
    assert.equal(result.sent, false);
    assert.match(result.error, /could not be checked/i);
    assert.match(result.error, /nothing was sent/i);

    const calls = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { argv: string[]; stdin: string });
    assert.equal(calls.length, 1);
  });
});

describe("askThread", () => {
  it("checks thread show first with -- before threadId and never runs thread send when waitingForInput is true", async () => {
    const cases = [
      {
        name: "exit 0 with stderr noise",
        threadId: "--tricky-id",
        exitCode: 0,
        stdout: JSON.stringify({ thread: { id: "--tricky-id", waitingForInput: true } }),
        stderr: "some warning\n",
      },
      {
        name: "large JSON payload over 80KB",
        threadId: "t-large",
        exitCode: 0,
        stdout: JSON.stringify({
          thread: { waitingForInput: true },
          messages: [{ text: "x".repeat(80_000) }],
        }),
        stderr: "",
      },
    ];

    for (const testCase of cases) {
      const dir = await makeTempDir();
      const logPath = join(dir, "calls.jsonl");
      const fake = await writeFakeT3(
        dir,
        "fake-waiting",
        `import { appendFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input }) + "\\n");
  if (process.argv[3] === "show") {
    if (${JSON.stringify(testCase.stderr)}) process.stderr.write(${JSON.stringify(testCase.stderr)});
    process.exitCode = ${testCase.exitCode};
    process.stdout.write(${JSON.stringify(testCase.stdout)});
    return;
  }
  process.stdout.write(JSON.stringify({ status: "completed", reply: "must not send" }));
});`,
      );

      const result = await askThread(fake)(testCase.threadId, "room prompt", new AbortController().signal);
      assert.deepEqual(result, { status: "waiting", sent: false }, testCase.name);

      const calls = (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { argv: string[]; stdin: string });
      assert.equal(calls.length, 1, testCase.name);
      assert.deepEqual(
        calls[0]?.argv,
        ["thread", "show", "--messages", "1", "--json", "--", testCase.threadId],
        testCase.name,
      );
      assert.equal(calls[0]?.stdin, "", testCase.name);
    }
  });

  it("proceeds to thread send only when thread show exits 0 with a free thread object", async () => {
    const modes: Array<{ name: string; stdout: string }> = [
      { name: "waitingForInput false", stdout: JSON.stringify({ thread: { waitingForInput: false } }) },
      { name: "waitingForInput omitted", stdout: JSON.stringify({ thread: { id: "t-1" } }) },
    ];

    for (const mode of modes) {
      const dir = await makeTempDir();
      const logPath = join(dir, "calls.jsonl");
      const fake = await writeFakeT3(
        dir,
        "fake-proceed",
        `import { appendFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input }) + "\\n");
  if (process.argv[3] === "show") {
    process.stdout.write(${JSON.stringify(mode.stdout)});
    return;
  }
  process.stdout.write(JSON.stringify({ status: "completed", reply: "sent ok" }));
});`,
      );

      const result = await askThread(fake)("t-1", "hello room", new AbortController().signal);
      assert.deepEqual(result, { status: "completed", text: "sent ok" }, mode.name);

      const calls = (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { argv: string[]; stdin: string });
      assert.equal(calls.length, 2, mode.name);
      assert.deepEqual(
        calls[0],
        { argv: ["thread", "show", "--messages", "1", "--json", "--", "t-1"], stdin: "" },
        mode.name,
      );
      assert.deepEqual(
        calls[1],
        { argv: ["thread", "send", "--wait", "--json", "--", "t-1", "-"], stdin: "hello room" },
        mode.name,
      );
    }
  });

  it("fails closed without running thread send when thread show fails, is unreadable, or lacks a thread object", async () => {
    const modes: Array<{
      name: string;
      exitCode?: number;
      signal?: "SIGTERM";
      stdout: string;
      stderr: string;
      reason?: RegExp;
    }> = [
      { name: "exit 1 with stderr", exitCode: 1, stdout: "", stderr: "warn\nshow failed\n", reason: /show failed/ },
      { name: "exit 1 empty stderr", exitCode: 1, stdout: "", stderr: "" },
      {
        name: "exit 1 with waiting JSON",
        exitCode: 1,
        stdout: JSON.stringify({ thread: { waitingForInput: true } }),
        stderr: "",
      },
      { name: "exit 0 garbage", exitCode: 0, stdout: "not-json", stderr: "" },
      { name: "exit 0 empty", exitCode: 0, stdout: "", stderr: "" },
      { name: "exit 0 empty object", exitCode: 0, stdout: "{}", stderr: "" },
      { name: "exit 0 null thread", exitCode: 0, stdout: '{"thread":null}', stderr: "" },
      { name: "exit 0 string thread", exitCode: 0, stdout: '{"thread":"free"}', stderr: "" },
      { name: "killed by signal", signal: "SIGTERM", stdout: "", stderr: "" },
    ];

    for (const mode of modes) {
      const dir = await makeTempDir();
      const logPath = join(dir, "calls.jsonl");
      const finishShow = mode.signal
        ? `process.kill(process.pid, ${JSON.stringify(mode.signal)});`
        : `process.exitCode = ${mode.exitCode ?? 0};`;
      const fake = await writeFakeT3(
        dir,
        "fake-fail-closed",
        `import { appendFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input }) + "\\n");
  if (process.argv[3] === "show") {
    if (${JSON.stringify(mode.stderr)}) process.stderr.write(${JSON.stringify(mode.stderr)});
    if (${JSON.stringify(mode.stdout)}) process.stdout.write(${JSON.stringify(mode.stdout)});
    ${finishShow}
    return;
  }
  process.stdout.write(JSON.stringify({ status: "completed", reply: "must not send" }));
});`,
      );

      const result = await askThread(fake)("t-1", "hello room", new AbortController().signal);
      assert.equal(result.status, "failed", mode.name);
      assert.equal(result.sent, false, mode.name);
      assert.match(result.error, /could not be checked/i, mode.name);
      assert.match(result.error, /nothing was sent/i, mode.name);
      if (mode.reason) assert.match(result.error, mode.reason, mode.name);

      const calls = (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { argv: string[]; stdin: string });
      assert.equal(calls.length, 1, `${mode.name}: thread send must not run`);
      assert.deepEqual(
        calls[0],
        { argv: ["thread", "show", "--messages", "1", "--json", "--", "t-1"], stdin: "" },
        mode.name,
      );
    }
  });

  it("aborts a running thread send child after thread show succeeds", async () => {
    const dir = await makeTempDir();
    const pidFile = join(dir, "send.pid");
    const fake = await writeFakeT3(
      dir,
      "fake-send-hang",
      `import { writeFileSync } from "node:fs";
if (process.argv[3] === "show") {
  process.stdout.write(JSON.stringify({ thread: { waitingForInput: false } }));
  process.exit(0);
}
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);`,
    );
    const controller = new AbortController();
    const askPromise = askThread(fake)("t-1", "wait", controller.signal);

    const deadline = Date.now() + 2_000;
    let pidText = "";
    while (!pidText && Date.now() < deadline) {
      pidText = await readFile(pidFile, "utf8").catch(() => "");
      if (!pidText) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const childPid = Number(pidText);
    assert.ok(childPid > 0, "fake send child should have written its pid");

    controller.abort();
    const result = await askPromise;
    assert.equal(result.status, "failed");

    const exitDeadline = Date.now() + 1_000;
    let alive = true;
    while (alive && Date.now() < exitDeadline) {
      try {
        process.kill(childPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, "aborted send child process should have exited");
  });

  it("stops on abort during thread show without trying to run thread send", async () => {
    const dir = await makeTempDir();
    const pidFile = join(dir, "show.pid");
    const fake = await writeFakeT3(
      dir,
      "fake-show-hang",
      `import { writeFileSync } from "node:fs";
if (process.argv[3] === "show") {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  setInterval(() => {}, 1000);
}`,
    );
    const controller = new AbortController();
    const askPromise = askThread(fake)("t-1", "wait", controller.signal);

    const deadline = Date.now() + 2_000;
    let pidText = "";
    while (!pidText && Date.now() < deadline) {
      pidText = await readFile(pidFile, "utf8").catch(() => "");
      if (!pidText) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const childPid = Number(pidText);
    assert.ok(childPid > 0, "fake show child should have written its pid");

    await rm(fake);
    controller.abort();
    const result = await askPromise;
    assert.equal(result.status, "failed");

    const exitDeadline = Date.now() + 1_000;
    let alive = true;
    while (alive && Date.now() < exitDeadline) {
      try {
        process.kill(childPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, "aborted show child process should have exited");
    assert.doesNotMatch(result.error, /ENOENT/, "abort during thread show must not spawn thread send");
  });
  it("passes options with -- before threadId, streams the prompt over stdin, and reads completed output", async () => {
    const dir = await makeTempDir();
    const recordPath = join(dir, "record.json");
    const fake = await writeFakeT3(
      dir,
      "fake-ok",
      `import { writeFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  if (process.argv[3] === "show") {
    process.stdout.write(JSON.stringify({ thread: { waitingForInput: false } }));
    return;
  }
  writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input }));
  process.stdout.write(JSON.stringify({ status: "completed", reply: "done" }));
});`,
    );
    const prompt = "hello --flag $(echo nope)\nline two";
    const result = await askThread(fake)("--tricky-id", prompt, new AbortController().signal);

    assert.deepEqual(result, { status: "completed", text: "done" });
    const recorded = JSON.parse(await readFile(recordPath, "utf8")) as {
      argv: string[];
      stdin: string;
    };
    assert.deepEqual(recorded.argv, ["thread", "send", "--wait", "--json", "--", "--tricky-id", "-"]);
    assert.equal(recorded.stdin, prompt);
    assert.equal(
      recorded.argv.some((arg) => arg.includes("nope")),
      false,
    );
  });

  it("maps exit code 2 to waiting and exit code 1 to failed", async () => {
    const dir = await makeTempDir();
    const freeShow = `if (process.argv[3] === "show") { process.stdout.write(JSON.stringify({ thread: { waitingForInput: false } })); process.exit(0); }`;
    const waitBin = await writeFakeT3(dir, "fake-wait", `${freeShow}\nprocess.exit(2);`);
    const jsonFailBin = await writeFakeT3(
      dir,
      "fake-json-fail",
      `${freeShow}\nprocess.stdout.write(JSON.stringify({ status: "failed", error: "bad run" })); process.exit(1);`,
    );
    const stderrFailBin = await writeFakeT3(
      dir,
      "fake-stderr-fail",
      `${freeShow}\nprocess.stderr.write("first\\nlast stderr line\\n"); process.exit(1);`,
    );
    const signal = new AbortController().signal;

    const waitResult = await askThread(waitBin)("t-1", "hi", signal);
    assert.deepEqual(waitResult, { status: "waiting" });
    assert.equal("sent" in waitResult, false);
    assert.deepEqual(await askThread(jsonFailBin)("t-1", "hi", signal), {
      status: "failed",
      error: "bad run",
    });
    assert.deepEqual(await askThread(stderrFailBin)("t-1", "hi", signal), {
      status: "failed",
      error: "last stderr line",
    });
  });

  it("resolves failed when the executable is missing", async () => {
    const dir = await makeTempDir();
    const result = await askThread(join(dir, "does-not-exist"))(
      "t-1",
      "hi",
      new AbortController().signal,
    );
    assert.equal(result.status, "failed");
    assert.equal(result.sent, false);
    assert.match(result.error, /could not be checked/i);
    assert.match(result.error, /nothing was sent/i);
    assert.match(result.error, /ENOENT/);
  });

  it("handles an early-exiting child that closes stdin without reading", async () => {
    const dir = await makeTempDir();
    const fake = await writeFakeT3(
      dir,
      "fake-epipe",
      `if (process.argv[3] === "show") {
  process.stdout.write(JSON.stringify({ thread: { waitingForInput: false } }));
  process.exit(0);
}
process.stdout.write(JSON.stringify({ status: "completed", reply: "quick" }));
process.exit(0);`,
    );
    const result = await askThread(fake)(
      "t-1",
      "x".repeat(200_000),
      new AbortController().signal,
    );
    assert.deepEqual(result, { status: "completed", text: "quick" });
  });

  it("caps command stdout at 4 MB and stderr to the last 20 kB", async () => {
    const dir = await makeTempDir();
    const signal = new AbortController().signal;

    const showLogPath = join(dir, "show-large.jsonl");
    const showLarge = await writeFakeT3(
      dir,
      "fake-show-large",
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(showLogPath)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[3] === "show") {
  process.stdout.write(JSON.stringify({ thread: { waitingForInput: false }, messages: [{ text: "x".repeat(4_200_000) }] }));
} else {
  process.stdout.write(JSON.stringify({ status: "completed", reply: "must not send" }));
}`,
    );
    const showLargeResult = await askThread(showLarge)("t-1", "hi", signal);
    assert.equal(showLargeResult.status, "failed");
    assert.equal(showLargeResult.sent, false);
    assert.match(showLargeResult.error, /could not be checked/i);
    assert.match(showLargeResult.error, /nothing was sent/i);
    assert.equal((await readFile(showLogPath, "utf8")).trim().split("\n").length, 1);

    const freeShow = `if (process.argv[3] === "show") { process.stdout.write(JSON.stringify({ thread: { waitingForInput: false } })); process.exit(0); }`;
    const sendLarge = await writeFakeT3(
      dir,
      "fake-send-large",
      `${freeShow}\nprocess.stdout.write(JSON.stringify({ status: "completed", reply: "x".repeat(4_200_000) }));`,
    );
    assert.equal((await askThread(sendLarge)("t-1", "hi", signal)).status, "failed");

    const sendStderr = await writeFakeT3(
      dir,
      "fake-send-stderr",
      `${freeShow}\nprocess.stderr.write("A".repeat(15_000) + "B".repeat(20_000)); process.exitCode = 1;`,
    );
    assert.deepEqual(await askThread(sendStderr)("t-1", "hi", signal), {
      status: "failed",
      error: "B".repeat(20_000),
    });

    const showStderr = await writeFakeT3(
      dir,
      "fake-show-stderr",
      `process.stderr.write("early noise\\n".repeat(3_000) + "final show reason\\n"); process.exitCode = 1;`,
    );
    const showStderrResult = await askThread(showStderr)("t-1", "hi", signal);
    assert.equal(showStderrResult.status, "failed");
    assert.equal(showStderrResult.sent, false);
    assert.match(showStderrResult.error, /final show reason/);
  });

  it("aborts a running child and stops it promptly", async () => {
    const dir = await makeTempDir();
    const pidFile = join(dir, "child.pid");
    const fake = await writeFakeT3(
      dir,
      "fake-hang",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);`,
    );
    const controller = new AbortController();
    const askPromise = askThread(fake)("t-1", "wait", controller.signal);

    const deadline = Date.now() + 2_000;
    let pidText = "";
    while (!pidText && Date.now() < deadline) {
      pidText = await readFile(pidFile, "utf8").catch(() => "");
      if (!pidText) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const childPid = Number(pidText);
    assert.ok(childPid > 0, "fake child should have written its pid");

    controller.abort();
    const result = await askPromise;
    assert.equal(result.status, "failed");

    const exitDeadline = Date.now() + 1_000;
    let alive = true;
    while (alive && Date.now() < exitDeadline) {
      try {
        process.kill(childPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, "aborted child process should have exited");
  });

  it("resolves failed immediately for an already-aborted signal", async () => {
    const dir = await makeTempDir();
    const marker = join(dir, "spawned");
    const fake = await writeFakeT3(
      dir,
      "fake-never",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "ran");
setInterval(() => {}, 1000);`,
    );
    const controller = new AbortController();
    controller.abort();
    const result = await askThread(fake)("t-1", "hi", controller.signal);
    assert.equal(result.status, "failed");
    assert.equal(result.sent, false);
    await assert.rejects(() => readFile(marker, "utf8"), { code: "ENOENT" });
  });
});
