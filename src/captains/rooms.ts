import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { threadLinkRefs } from "@t3tools/shared/threadLinks";
import { useEffect } from "react";
import { create } from "zustand";

/** The shapes that server/rooms.logic.ts and server/engine.ts send. */
export interface RoomMember {
  readonly threadId: string;
  readonly name: string;
  readonly role: string;
}

export interface RoomEntry {
  readonly seq: number;
  readonly at: string;
  readonly from:
    | { readonly kind: "user" }
    | { readonly kind: "agent"; readonly threadId: string; readonly name: string };
  readonly kind: "message" | "pass" | "error";
  readonly text: string;
  readonly options?: ReadonlyArray<string>;
  /** Written before the user's newest message. */
  readonly late?: true;
}

export interface Room {
  readonly id: string;
  readonly name: string;
  readonly members: ReadonlyArray<RoomMember>;
  readonly log: ReadonlyArray<RoomEntry>;
  readonly running: boolean;
  readonly speaking: string | null;
  /** The message that waits for the user's answer, by its `seq`. */
  readonly question: number | null;
}

export const MAX_ROOM_MEMBERS = 6;

/** Null until the room service answers. The desktop app has none, so it shows no rooms. */
const useRoomStore = create<{ rooms: ReadonlyArray<Room> | null }>(() => ({ rooms: null }));

const RETRY_MS = 5_000;
const SLOWEST_RETRY_MS = 60_000;
let wait = RETRY_MS;
let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let users = 0;

function connect() {
  source = new EventSource("/room-api/events");
  source.onmessage = (event: MessageEvent<string>) => {
    wait = RETRY_MS;
    useRoomStore.setState(JSON.parse(event.data) as { rooms: ReadonlyArray<Room> });
  };
  source.onerror = () => {
    // The browser reconnects by itself, except after a refusal such as "not signed in".
    if (source?.readyState !== EventSource.CLOSED) return;
    retry = setTimeout(connect, wait);
    // Slower each time, for a server that has no rooms at all.
    wait = Math.min(wait * 2, SLOWEST_RETRY_MS);
  };
}

export function useRooms(): ReadonlyArray<Room> | null {
  useEffect(() => {
    if (!window.location.protocol.startsWith("http")) return;
    if (users++ === 0) connect();
    return () => {
      if (--users > 0) return;
      clearTimeout(retry);
      source?.close();
      source = null;
    };
  }, []);
  return useRoomStore((state) => state.rooms);
}

async function send(path: string, method: "POST" | "DELETE", body?: unknown) {
  const response = await fetch(`/room-api${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  const answer = (await response.json().catch(() => ({}))) as { error?: string; room?: Room };
  if (!response.ok) throw new Error(answer.error ?? "The room service is not answering.");
  return answer;
}

export const roomApi = {
  create: async (
    name: string,
    members: ReadonlyArray<{ threadId: string; title: string; role: string }>,
  ) => (await send("", "POST", { name, members })).room!.id,
  post: (id: string, text: string) => send(`/${id}/messages`, "POST", { text }),
  stop: (id: string) => send(`/${id}/stop`, "POST"),
  remove: (id: string) => send(`/${id}`, "DELETE"),
};

export type RoomLine =
  | { readonly kind: "message"; readonly entry: RoomEntry }
  | { readonly kind: "passes"; readonly key: number; readonly names: ReadonlyArray<string> };

/** The log as it is drawn: agents that passed one after the other share a line. */
export function linesOf(log: ReadonlyArray<RoomEntry>): ReadonlyArray<RoomLine> {
  return log.reduce<ReadonlyArray<RoomLine>>((lines, entry) => {
    if (entry.kind !== "pass" || entry.from.kind !== "agent")
      return [...lines, { kind: "message", entry }];
    const last = lines.at(-1);
    if (last?.kind !== "passes")
      return [...lines, { kind: "passes", key: entry.seq, names: [entry.from.name] }];
    return last.names.includes(entry.from.name)
      ? lines
      : [...lines.slice(0, -1), { ...last, names: [...last.names, entry.from.name] }];
  }, []);
}

/** A line without its inline code: each run of backticks up to the next run of the same length. */
function outsideCode(line: string): { readonly plain: string; readonly hasCode: boolean } {
  const runs = [...line.matchAll(/`+/gu)];
  let plain = "";
  let from = 0;
  let hasCode = false;
  for (let open = 0; open < runs.length; open++) {
    const start = runs[open]!;
    const close = runs.findIndex((run, index) => index > open && run[0].length === start[0].length);
    // A run that nothing closes is just backticks.
    if (close < 0) continue;
    plain += `${line.slice(from, start.index)} `;
    from = runs[close]!.index + runs[close]![0].length;
    hasCode = true;
    open = close;
  }
  return { plain: plain + line.slice(from), hasCode };
}

/** Splits a message from the threads it links, which are drawn as cards under it. */
export function splitThreads(
  text: string,
  environmentId: EnvironmentId,
): { readonly text: string; readonly threads: ReadonlyArray<ScopedThreadRef> } {
  const threads = new Map<string, ScopedThreadRef>();
  // The fence that opened the code block this line is in, such as "```" or "~~~~".
  let fence: string | null = null;
  const kept = text.split("\n").filter((line) => {
    // Code is shown as it was written, links and all.
    const marks = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence !== null) {
      const closes =
        marks !== null &&
        marks[1]![0] === fence[0] &&
        marks[1]!.length >= fence.length &&
        marks[2]!.trim() === "";
      if (closes) fence = null;
      return true;
    }
    // A backtick fence has no backtick after it: that would be inline code.
    if (marks !== null && !(marks[1]![0] === "`" && marks[2]!.includes("`"))) {
      fence = marks[1]!;
      return true;
    }
    const { plain, hasCode } = outsideCode(line);
    const found = threadLinkRefs(plain, environmentId);
    for (const ref of found) threads.set(`${ref.environmentId}/${ref.threadId}`, ref);
    if (found.length === 0 || hasCode) return true;
    // A line that is only links to threads would say the same thing as their cards.
    const rest = (plain.match(/\[[^\]]*\]\([^)]*\)|\S+/gu) ?? []).filter(
      (part) => threadLinkRefs(part, environmentId).length === 0,
    );
    return /[\p{L}\p{N}]/u.test(rest.join(" "));
  });
  return { text: kept.join("\n").trim(), threads: [...threads.values()] };
}

/** The mention being typed at the caret, and the names that finish it. */
export function mentionAt(text: string, caret: number, members: ReadonlyArray<RoomMember>) {
  const typed = /(?:^|\s)@([a-z0-9_-]*)$/iu.exec(text.slice(0, caret))?.[1];
  if (typed === undefined) return null;
  const names = ["all", ...members.map((member) => member.name)].filter((name) =>
    name.startsWith(typed.toLowerCase()),
  );
  return names.length === 0 ? null : { start: caret - typed.length, names };
}
