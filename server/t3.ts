import { spawn } from "node:child_process";

import type { Reply } from "./engine.ts";

interface Ran {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
  /** Set when the command could not run or was stopped. */
  readonly failure?: string;
}

const STOPPED = "The operation was aborted";
const MAX_OUT = 4_000_000;
const MAX_ERR = 20_000;
/** How long the look at a thread may take before its turn fails. */
const CHECK_LIMIT_MS = 30_000;

/** Runs T3 Code's command line. `input` goes over stdin: arguments show in the process list. */
const run = (t3: string, args: ReadonlyArray<string>, input: string, signal: AbortSignal) =>
  new Promise<Ran>((resolve) => {
    if (signal.aborted) return resolve({ code: null, out: "", err: "", failure: STOPPED });
    const child = spawn(t3, args, { stdio: ["pipe", "pipe", "pipe"], signal });
    let out = "";
    let err = "";
    // A reply is far smaller than this. More is dropped, and then fails to parse.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk.slice(0, MAX_OUT - out.length);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      err = (err + chunk).slice(-MAX_ERR);
    });
    child.stdin.on("error", () => {});
    child.on("error", (error) => resolve({ code: null, out, err, failure: error.message }));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });

/** What `t3 thread show --json` says about a thread. "unknown" is anything it does not say. */
export function threadState(code: number | null, out: string): "free" | "waiting" | "unknown" {
  if (code !== 0) return "unknown";
  try {
    const shown = JSON.parse(out) as { thread?: { waitingForInput?: unknown } | null };
    const thread = shown?.thread;
    if (typeof thread !== "object" || thread === null || Array.isArray(thread)) return "unknown";
    const waiting = thread.waitingForInput;
    if (waiting === true) return "waiting";
    // T3 Code writes false, null or nothing for a free thread. Anything else is not understood.
    return waiting === false || waiting === null || waiting === undefined ? "free" : "unknown";
  } catch {
    return "unknown";
  }
}

/** Runs one turn in a thread, and waits for the reply. "--" ends the options. */
export const askThread =
  (t3: string, checkLimitMs = CHECK_LIMIT_MS) =>
  async (threadId: string, prompt: string, signal: AbortSignal): Promise<Reply> => {
    // T3 Code hands a message to a waiting question as its answer. Only the user answers those,
    // so nothing is sent unless the thread is known to be free. The look has its own short limit,
    // so a turn that runs out of time has always been sent.
    const limit = AbortSignal.timeout(checkLimitMs);
    const shown = await run(
      t3,
      ["thread", "show", "--messages", "1", "--json", "--", threadId],
      "",
      AbortSignal.any([signal, limit]),
    );
    if (signal.aborted) return { status: "failed", error: STOPPED, sent: false };
    const state =
      shown.failure === undefined && !limit.aborted ? threadState(shown.code, shown.out) : "unknown";
    if (state === "waiting") return { status: "waiting", sent: false };
    if (state === "unknown") {
      const why = limit.aborted
        ? "no answer in time"
        : (shown.failure ?? shown.err.trim().split("\n").at(-1) ?? "");
      return {
        status: "failed",
        error: `its thread could not be checked${why ? ` (${why.slice(0, 200)})` : ""}, so nothing was sent.`,
        sent: false,
      };
    }
    const sent = await run(t3, ["thread", "send", "--wait", "--json", "--", threadId, "-"], prompt, signal);
    return sent.failure === undefined
      ? readResult(sent.code, sent.out, sent.err)
      : { status: "failed", error: sent.failure };
  };

export function readResult(code: number | null, out: string, err: string): Reply {
  // Exit code 2: the run waits for an answer or an approval. It has read the prompt.
  if (code === 2) return { status: "waiting" };
  try {
    const result = JSON.parse(out) as { status?: string; reply?: string | null; error?: string };
    if (code === 0 && result.status === "completed")
      return { status: "completed", text: result.reply ?? null };
    return { status: "failed", error: result.error ?? `the run ended as ${result.status}` };
  } catch {
    const lastLine = err.trim().split("\n").at(-1);
    return { status: "failed", error: lastLine || `t3 stopped with code ${code}` };
  }
}
