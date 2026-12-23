import { spawn } from "node:child_process";

import type { Reply } from "./engine.ts";

/** Runs one turn in a thread with T3 Code's own command line, which waits for the reply. */
export const askThread =
  (t3: string) =>
  (threadId: string, prompt: string, signal: AbortSignal): Promise<Reply> =>
    new Promise((resolve) => {
      // The prompt goes over stdin: arguments show in the process list. "--" ends the options.
      const child = spawn(t3, ["thread", "send", "--wait", "--json", "--", threadId, "-"], {
        stdio: ["pipe", "pipe", "pipe"],
        signal,
      });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
      child.stdin.on("error", () => {});
      child.on("error", (error) => resolve({ status: "failed", error: error.message }));
      child.on("close", (code) => resolve(readResult(code, out, err)));
      child.stdin.end(prompt);
    });

export function readResult(code: number | null, out: string, err: string): Reply {
  // Exit code 2: the run waits for an answer or an approval.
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
