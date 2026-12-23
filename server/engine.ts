import { randomUUID } from "node:crypto";

import {
  type Entry,
  handleOf,
  isReservedName,
  lastUserSeq,
  MAX_MEMBERS,
  MAX_REPLIES,
  MAX_ROUNDS,
  type Member,
  openQuestion,
  orderFor,
  readReply,
  responders,
  type Room,
  turnPrompt,
} from "./rooms.logic.ts";

export type Reply =
  | { readonly status: "completed"; readonly text: string | null }
  /** The agent asked for an approval or an answer inside its own thread. */
  | { readonly status: "waiting"; readonly sent?: false }
  /** `sent: false`: the prompt never reached the thread. */
  | { readonly status: "failed"; readonly error: string; readonly sent?: false };

export interface EngineDeps {
  readonly ask: (threadId: string, prompt: string, signal: AbortSignal) => Promise<Reply>;
  readonly load: () => Promise<ReadonlyArray<Room>>;
  readonly save: (rooms: ReadonlyArray<Room>) => Promise<void>;
  /** Keeps the oldest messages of a long room somewhere else. Without it they are dropped. */
  readonly archive?: (roomId: string, entries: ReadonlyArray<Entry>) => Promise<void>;
  readonly now?: () => Date;
  /** How long the room waits for one agent before it moves on. */
  readonly turnLimitMs?: number;
}

export interface RoomView extends Room {
  /** Who is thinking now. */
  readonly speaking: string | null;
  readonly running: boolean;
  /** The message that waits for the user's answer, by its `seq`. */
  readonly question: number | null;
}

export class RoomError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A room shows its newest messages. Older ones go to the archive, some at a time. */
const MAX_LOG = 400;
const ARCHIVE_STEP = 50;
const MAX_TEXT = 20_000;
const TURN_LIMIT_MS = 15 * 60_000;

export async function makeEngine(deps: EngineDeps) {
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  const rooms = new Map((await deps.load()).map((room) => [room.id, room]));
  const live = new Map<string, { speaking: string | null; abort: AbortController }>();
  /** Per room, the newest user message that an exchange began for, or that Stop dropped. */
  const handled = new Map<string, number>();
  const listeners = new Set<() => void>();
  let saving = Promise.resolve();

  const changed = () => {
    for (const listener of listeners) listener();
  };
  const persist = () => {
    const snapshot = [...rooms.values()];
    const attempt = saving.then(() => deps.save(snapshot));
    // One failed write must not block the ones after it.
    saving = attempt.catch(() => {});
    return attempt;
  };
  const roomOf = (id: string) => {
    const room = rooms.get(id);
    if (!room) throw new RoomError(404, "That room does not exist.");
    return room;
  };
  const update = async (room: Room) => {
    rooms.set(room.id, room);
    changed();
    await persist();
  };
  const archiving = new Set<string>();
  /** Moves the oldest messages out, and only drops them here once they are safely kept. */
  const tidy = async (id: string) => {
    if (!deps.archive || archiving.has(id)) return;
    archiving.add(id);
    try {
      // Again while there is enough: more may have arrived while the last batch was being kept.
      for (
        let room = rooms.get(id);
        room && room.log.length >= MAX_LOG + ARCHIVE_STEP;
        room = rooms.get(id)
      ) {
        const old = room.log.slice(0, room.log.length - MAX_LOG);
        await deps.archive(id, old);
        const current = rooms.get(id);
        if (!current) return;
        const upTo = old.at(-1)!.seq;
        await update({ ...current, log: current.log.filter((entry) => entry.seq > upTo) });
      }
    } catch (error) {
      console.error(`Room ${id} could not archive its old messages:`, error);
    } finally {
      archiving.delete(id);
    }
  };
  const append = (id: string, entry: Omit<Entry, "seq" | "at">, seen?: Room["seen"]) => {
    const room = roomOf(id);
    const seq = (room.log.at(-1)?.seq ?? 0) + 1;
    const log = [...room.log, { ...entry, seq, at: now() }];
    const saved = update({
      ...room,
      ...(seen ? { seen } : {}),
      log: deps.archive ? log : log.slice(-MAX_LOG),
    });
    void saved.then(() => tidy(id)).catch(() => {});
    return saved;
  };

  const view = (room: Room): RoomView => {
    const running = live.get(room.id);
    return {
      ...room,
      running: running !== undefined,
      speaking: running?.speaking ?? null,
      question: openQuestion(room)?.seq ?? null,
    };
  };

  /** Gives one agent its turn, and says how it went. */
  const takeTurn = async (id: string, member: Member): Promise<"spoke" | "passed" | "failed"> => {
    const state = live.get(id)!;
    const room = roomOf(id);
    const shownUpTo = room.log.at(-1)?.seq ?? 0;
    state.speaking = member.threadId;
    changed();
    const from = { kind: "agent" as const, threadId: member.threadId, name: member.name };
    const answersTo = lastUserSeq(room.log);
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), deps.turnLimitMs ?? TURN_LIMIT_MS);
    const signal = AbortSignal.any([state.abort.signal, limit.signal]);
    // The room stops waiting at once, even for an agent that never notices the signal.
    const cut = new Promise<null>((resolve) =>
      signal.addEventListener("abort", () => resolve(null), { once: true }),
    );
    const asked = deps.ask(member.threadId, turnPrompt(room, member), signal).catch(
      (error: unknown): Reply => ({
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    const reply = await Promise.race([asked, cut]);
    clearTimeout(timer);
    state.speaking = null;
    // Stopped, or the room was deleted: drop the reply. The thread keeps it.
    if (state.abort.signal.aborted || !rooms.has(id)) return "failed";
    const current = roomOf(id);
    const seen = { ...current.seen, [member.threadId]: shownUpTo };
    if (reply?.status === "completed") {
      const said = readReply(reply.text);
      // The user wrote again while this agent was thinking: its words stay, but lead nowhere.
      const late = said.kind === "message" && lastUserSeq(current.log) > answersTo;
      await append(id, { from, ...said, ...(late ? { late: true as const } : {}) }, seen);
      return said.kind === "message" ? "spoke" : "passed";
    }
    const problem =
      reply === null
        ? "took too long to answer here. Its thread may still be working."
        : reply.status === "waiting"
          ? "is waiting for you in its own thread."
          : `could not answer: ${reply.error.slice(0, 300)}`;
    // An agent that was never shown these messages is shown them next time.
    const wasShown = reply === null || (reply.status === "waiting" && reply.sent !== false);
    await append(id, { from, kind: "error", text: problem }, wasShown ? seen : undefined);
    return "failed";
  };

  const converse = async (id: string) => {
    const state = live.get(id)!;
    const isOver = () => state.abort.signal.aborted || !rooms.has(id);
    // The log says when the user spoke again, also while a save was still under way.
    const userSpoke = () => lastUserSeq(roomOf(id).log) > (handled.get(id) ?? 0);
    do {
      handled.set(id, lastUserSeq(roomOf(id).log));
      let replies = 0;
      // An agent whose turn failed sits out the rest of this exchange.
      const out = new Set<string>();
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let spoke = false;
        for (const member of orderFor(responders(roomOf(id)), round)) {
          if (out.has(member.threadId)) continue;
          const turn = await takeTurn(id, member);
          if (isOver()) return;
          if (turn === "failed") out.add(member.threadId);
          if (turn === "spoke") {
            spoke = true;
            replies++;
          }
          // The user spoke: start over from that message.
          if (userSpoke() || replies >= MAX_REPLIES) break;
        }
        // A silent round means it is settled. A question for the user is the user's turn.
        if (userSpoke() || !spoke || replies >= MAX_REPLIES || openQuestion(roomOf(id))) break;
      }
    } while (userSpoke());
    // In the same step as that last look, so a message that lands next starts a new exchange.
    if (live.get(id) === state) live.delete(id);
  };

  /** Starts an exchange, unless one is running (it sees new messages itself) or nothing is new. */
  const start = (id: string) => {
    if (live.has(id) || !rooms.has(id)) return;
    if (lastUserSeq(roomOf(id).log) <= (handled.get(id) ?? 0)) return;
    const state = { speaking: null, abort: new AbortController() };
    live.set(id, state);
    void converse(id)
      .catch((error: unknown) => console.error(`Room ${id} stopped:`, error))
      .finally(() => {
        if (live.get(id) === state) live.delete(id);
        changed();
      });
  };

  return {
    list: () => [...rooms.values()].map(view),
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    create: async (input: {
      readonly name: string;
      readonly members: ReadonlyArray<{ threadId: string; title: string; role: string }>;
    }) => {
      const name = input.name.replace(/\s+/gu, " ").trim().slice(0, 60);
      if (name === "") throw new RoomError(400, "Give the room a name.");
      const members = input.members.map(({ threadId, title, role }) => ({
        threadId,
        name: handleOf(title),
        role: role.slice(0, 60),
      }));
      if (members.some((member) => member.threadId.trim() === ""))
        throw new RoomError(400, "One of these captains has no thread.");
      if (members.length < 2 || members.length > MAX_MEMBERS)
        throw new RoomError(400, `A room needs 2 to ${MAX_MEMBERS} captains.`);
      if (new Set(members.map((member) => member.threadId)).size < members.length)
        throw new RoomError(400, "A captain can be in a room only once.");
      const names = members.map((member) => member.name);
      if (names.some((entry) => entry === "" || isReservedName(entry)))
        throw new RoomError(400, "Rename that captain first: its name cannot be mentioned.");
      if (new Set(names).size < names.length)
        throw new RoomError(400, "Two of these captains have the same name.");
      const room: Room = { id: randomUUID(), name, createdAt: now(), members, log: [], seen: {} };
      await update(room);
      return view(room);
    },

    post: async (id: string, text: string) => {
      const clean = text.trim();
      if (clean === "") throw new RoomError(400, "Write a message first.");
      if (clean.length > MAX_TEXT) throw new RoomError(400, "That message is too long.");
      await append(id, { from: { kind: "user" }, kind: "message", text: clean });
      start(id);
    },

    /** Ends the exchange. Work that agents already started in other threads goes on. */
    stop: (id: string) => {
      // Also drops a message whose save is still under way.
      handled.set(id, lastUserSeq(roomOf(id).log));
      live.get(id)?.abort.abort();
      live.delete(id);
      changed();
    },

    remove: async (id: string) => {
      roomOf(id);
      live.get(id)?.abort.abort();
      live.delete(id);
      rooms.delete(id);
      handled.delete(id);
      changed();
      await persist();
    },
  };
}

export type Engine = Awaited<ReturnType<typeof makeEngine>>;
