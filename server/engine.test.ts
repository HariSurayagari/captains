import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Engine, makeEngine, type Reply, RoomError } from "./engine.ts";
import type { Room } from "./rooms.logic.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const memberInputs = (count: number) =>
  ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"].slice(0, count).map((title) => ({
    threadId: `t-${title.toLowerCase()}`,
    title,
    role: `${title} role`,
  }));

const extractPromptMessages = (prompt: string) => {
  const lines = prompt.split("\n");
  const start = lines.findIndex((line) => line.startsWith("New messages"));
  assert.ok(start >= 0, "prompt should include a New messages header");
  const collected: Array<{ from: string; text: string }> = [];
  for (let i = start + 1; i < lines.length && lines[i] !== ""; i++) {
    collected.push(JSON.parse(lines[i]!) as { from: string; text: string });
  }
  return collected;
};

const waitUntilIdle = (engine: Engine, roomId: string) =>
  new Promise<void>((resolve, reject) => {
    const check = () => {
      const room = engine.list().find((entry) => entry.id === roomId);
      return !room || !room.running;
    };
    if (check()) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      off();
      reject(new Error(`room ${roomId} did not become idle in time`));
    }, 2_000);
    const off = engine.onChange(() => {
      if (check()) {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });

const roomById = (engine: Engine, roomId: string) => {
  const room = engine.list().find((entry) => entry.id === roomId);
  assert.ok(room, `expected room ${roomId} to exist`);
  return room;
};

const expectRoomError = async (
  action: () => Promise<unknown> | unknown,
  status: number,
  message?: RegExp,
) => {
  await assert.rejects(
    async () => action(),
    (error: unknown) => {
      assert.ok(error instanceof RoomError);
      assert.equal(error.status, status);
      if (message) assert.match(error.message, message);
      return true;
    },
  );
};

const createSetup = async (options?: {
  ask?: (threadId: string, prompt: string, signal: AbortSignal) => Promise<Reply>;
  load?: () => Promise<ReadonlyArray<Room>>;
  save?: (rooms: ReadonlyArray<Room>) => Promise<void>;
  now?: () => Date;
  turnLimitMs?: number;
}) => {
  const saved: Array<ReadonlyArray<Room>> = [];
  const engine = await makeEngine({
    ask: options?.ask ?? (async () => ({ status: "completed", text: "(pass)" })),
    load: options?.load ?? (async () => []),
    save:
      options?.save ??
      (async (rooms) => {
        saved.push(rooms);
      }),
    now: options?.now ?? (() => new Date("2026-12-01T12:00:00.000Z")),
    ...(options?.turnLimitMs !== undefined ? { turnLimitMs: options.turnLimitMs } : {}),
  });
  return { engine, saved };
};

describe("room creation and input validation", () => {
  it("normalizes room names, derives handles, persists, and emits changes", async () => {
    const { engine, saved } = await createSetup();
    let changes = 0;
    const off = engine.onChange(() => {
      changes++;
    });

    const room = await engine.create({
      name: `   Planning   ${"X".repeat(70)}   `,
      members: [
        { threadId: "t-1", title: "Lead Dev", role: "R".repeat(80) },
        { threadId: "t-2", title: "QA Bot", role: "Tests" },
      ],
    });
    off();

    assert.equal(room.name, `Planning ${"X".repeat(51)}`);
    assert.equal(room.createdAt, "2026-12-01T12:00:00.000Z");
    assert.equal(room.running, false);
    assert.equal(room.speaking, null);
    assert.equal(room.question, null);
    assert.deepEqual(
      room.members.map((member) => ({
        threadId: member.threadId,
        name: member.name,
        roleLength: member.role.length,
      })),
      [
        { threadId: "t-1", name: "lead-dev", roleLength: 60 },
        { threadId: "t-2", name: "qa-bot", roleLength: 5 },
      ],
    );
    assert.equal(changes, 1);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.[0]?.id, room.id);
  });

  it("rejects invalid room definitions with 400", async () => {
    const { engine } = await createSetup();
    await expectRoomError(() => engine.create({ name: "   ", members: memberInputs(2) }), 400);
    await expectRoomError(() => engine.create({ name: "Empty", members: [] }), 400);
    await expectRoomError(() => engine.create({ name: "Solo", members: memberInputs(1) }), 400);
    await expectRoomError(
      () =>
        engine.create({
          name: "Crowded",
          members: [
            ...memberInputs(6),
            { threadId: "t-7", title: "Seven", role: "" },
          ],
        }),
      400,
    );
    await expectRoomError(
      () =>
        engine.create({
          name: "Dup Thread",
          members: [
            { threadId: "t-same", title: "Alpha", role: "" },
            { threadId: "t-same", title: "Beta", role: "" },
          ],
        }),
      400,
    );
    await expectRoomError(
      () =>
        engine.create({
          name: "Bad Name",
          members: [
            { threadId: "t-1", title: "!!!", role: "" },
            { threadId: "t-2", title: "Beta", role: "" },
          ],
        }),
      400,
    );
    for (const reserved of ["Hari", "user", "All", "everyone"]) {
      await expectRoomError(
        () =>
          engine.create({
            name: `Reserved ${reserved}`,
            members: [
              { threadId: "t-1", title: reserved, role: "" },
              { threadId: "t-2", title: "Beta", role: "" },
            ],
          }),
        400,
      );
    }
    await expectRoomError(
      () =>
        engine.create({
          name: "Dup Handle",
          members: [
            { threadId: "t-1", title: "Code Bot", role: "" },
            { threadId: "t-2", title: "code-bot", role: "" },
          ],
        }),
      400,
    );
  });

  it("rejects invalid posts, stops, and deletes", async () => {
    const { engine } = await createSetup();
    const room = await engine.create({ name: "Room", members: memberInputs(2) });

    await expectRoomError(() => engine.post(room.id, "   \n  "), 400);
    await expectRoomError(() => engine.post(room.id, "a".repeat(20_001)), 400);
    await expectRoomError(() => engine.post("missing", "hi"), 404);
    await expectRoomError(() => engine.stop("missing"), 404);
    await expectRoomError(() => engine.remove("missing"), 404);
  });
});

describe("mention routing", () => {
  it("routes by mention, defaults to everyone, and expands when an agent mentions another", async () => {
    const calls: string[] = [];
    let summoned = false;
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        if (threadId === "t-alpha" && !summoned) {
          summoned = true;
          return { status: "completed", text: "Looping in @beta." };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Routing", members: memberInputs(3) });

    await engine.post(room.id, "@alpha handle this");
    await waitUntilIdle(engine, room.id);
    // Round 0: [alpha]; round 1 rotates [alpha, beta] to [beta, alpha].
    assert.deepEqual(calls, ["t-alpha", "t-beta", "t-alpha"]);

    calls.length = 0;
    await engine.post(room.id, "no mentions here");
    await waitUntilIdle(engine, room.id);
    assert.deepEqual(calls, ["t-alpha", "t-beta", "t-gamma"]);

    calls.length = 0;
    await engine.post(room.id, "@alpha and @all check");
    await waitUntilIdle(engine, room.id);
    assert.deepEqual(calls, ["t-alpha", "t-beta", "t-gamma"]);
  });

  it("does not summon agents mentioned only in code, quotes, or email addresses", async () => {
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        return {
          status: "completed",
          text: "Do not call `@beta`,\n> @gamma\nor mail user@gamma.example",
        };
      },
    });
    const room = await engine.create({ name: "Quiet", members: memberInputs(3) });

    await engine.post(room.id, "@alpha review `@beta` and mail test@gamma.example");
    await waitUntilIdle(engine, room.id);
    assert.deepEqual(calls, ["t-alpha", "t-alpha", "t-alpha"]);
  });

  it("does not summon agents named inside an error entry", async () => {
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        if (threadId === "t-alpha") {
          return { status: "failed", error: "bad reference @beta" };
        }
        return { status: "completed", text: "checking" };
      },
    });
    const room = await engine.create({ name: "Error Mentions", members: memberInputs(3) });

    await engine.post(room.id, "@alpha @gamma check");
    await waitUntilIdle(engine, room.id);
    assert.equal(calls.includes("t-beta"), false, `beta should not have been called: ${calls}`);
  });
});

describe("turn serialization and loop limits", () => {
  it("runs one agent at a time while exposing speaking and running state", async () => {
    let active = 0;
    let maxActive = 0;
    const seenSpeaking: Array<string | null> = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        active++;
        maxActive = Math.max(maxActive, active);
        const view = engine.list()[0]!;
        assert.equal(view.running, true);
        seenSpeaking.push(view.speaking);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Serial", members: memberInputs(3) });

    await engine.post(room.id, "start");
    await waitUntilIdle(engine, room.id);

    assert.equal(maxActive, 1);
    assert.deepEqual(seenSpeaking, ["t-alpha", "t-beta", "t-gamma"]);
    assert.equal(roomById(engine, room.id).running, false);
    assert.equal(roomById(engine, room.id).speaking, null);
  });

  it("stops after 3 rounds with rotating openers", async () => {
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        return { status: "completed", text: `reply ${calls.length}` };
      },
    });
    const room = await engine.create({ name: "Rounds", members: memberInputs(2) });

    await engine.post(room.id, "discuss");
    await waitUntilIdle(engine, room.id);
    assert.deepEqual(calls, ["t-alpha", "t-beta", "t-beta", "t-alpha", "t-alpha", "t-beta"]);
  });

  it("stops at 10 replies for 4-member and 6-member rooms", async () => {
    for (const memberCount of [4, 6]) {
      let replies = 0;
      const { engine } = await createSetup({
        ask: async () => {
          replies++;
          return { status: "completed", text: `msg ${replies}` };
        },
      });
      const room = await engine.create({ name: `Cap ${memberCount}`, members: memberInputs(memberCount) });

      await engine.post(room.id, "go");
      await waitUntilIdle(engine, room.id);

      const agentMessages = roomById(engine, room.id).log.filter(
        (entry) => entry.from.kind === "agent" && entry.kind === "message",
      );
      assert.equal(replies, 10);
      assert.equal(agentMessages.length, 10);
    }
  });

  it("ends the exchange after a round where every agent passes", async () => {
    let calls = 0;
    const { engine } = await createSetup({
      ask: async () => {
        calls++;
        return { status: "completed", text: calls === 1 ? "one point" : "(pass)" };
      },
    });
    const room = await engine.create({ name: "Passes", members: memberInputs(2) });

    await engine.post(room.id, "check");
    await waitUntilIdle(engine, room.id);
    // Round 0: alpha speaks, beta passes. Round 1: beta passes, alpha passes -> stop.
    assert.equal(calls, 4);
  });

  it("finishes the current round after an @hari question, stops, and resets on user reply", async () => {
    const calls: string[] = [];
    let asked = false;
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        if (!asked) {
          asked = true;
          return { status: "completed", text: "@hari should we ship?\nOptions: Ship | Wait" };
        }
        return { status: "completed", text: "noted" };
      },
    });
    const room = await engine.create({ name: "Question", members: memberInputs(3) });

    await engine.post(room.id, "ready?");
    await waitUntilIdle(engine, room.id);

    assert.deepEqual(calls, ["t-alpha", "t-beta", "t-gamma"]);
    const afterQuestion = roomById(engine, room.id);
    const questionEntry = afterQuestion.log.find((entry) => entry.from.kind === "agent");
    assert.equal(afterQuestion.question, questionEntry?.seq);
    assert.deepEqual(questionEntry?.options, ["Ship", "Wait"]);

    calls.length = 0;
    await engine.post(room.id, "Ship");
    await waitUntilIdle(engine, room.id);
    assert.equal(roomById(engine, room.id).question, null);
    assert.ok(calls.length > 0);
  });
});

describe("incremental visibility", () => {
  it("shows each agent only new messages from others and omits passes and errors", async () => {
    const prompts: Array<{ threadId: string; messages: Array<{ from: string; text: string }> }> =
      [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        const messages = extractPromptMessages(prompt);
        prompts.push({ threadId, messages });
        if (prompts.length === 1) return { status: "completed", text: "alpha-1" };
        if (prompts.length === 2) return { status: "failed", error: "beta-err" };
        if (prompts.length === 3) return { status: "completed", text: "(pass)" };
        if (prompts.length === 4) return { status: "completed", text: "beta-2" };
        if (prompts.length === 5) return { status: "completed", text: "gamma-2" };
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Seen", members: memberInputs(3) });

    await engine.post(room.id, "user-1");
    await waitUntilIdle(engine, room.id);

    assert.deepEqual(prompts[0], {
      threadId: "t-alpha",
      messages: [{ from: "Hari (the user)", text: "user-1" }],
    });
    assert.deepEqual(prompts[1], {
      threadId: "t-beta",
      messages: [
        { from: "Hari (the user)", text: "user-1" },
        { from: "alpha", text: "alpha-1" },
      ],
    });
    assert.deepEqual(prompts[2], {
      threadId: "t-gamma",
      messages: [
        { from: "Hari (the user)", text: "user-1" },
        { from: "alpha", text: "alpha-1" },
      ],
    });
    // Round 1 opens with beta -> gamma -> alpha; none see own words, passes, or errors.
    assert.deepEqual(prompts[3], { threadId: "t-beta", messages: [] });
    assert.deepEqual(prompts[4], {
      threadId: "t-gamma",
      messages: [{ from: "beta", text: "beta-2" }],
    });
    assert.deepEqual(prompts[5], {
      threadId: "t-alpha",
      messages: [
        { from: "beta", text: "beta-2" },
        { from: "gamma", text: "gamma-2" },
      ],
    });

    prompts.length = 0;
    await engine.post(room.id, "@alpha user-2");
    await waitUntilIdle(engine, room.id);
    assert.deepEqual(prompts[0], {
      threadId: "t-alpha",
      messages: [{ from: "Hari (the user)", text: "@alpha user-2" }],
    });
  });
});

describe("restart, stop, and delete races", () => {
  it("restarts rounds and reply budget from a new user message posted mid-exchange", async () => {
    const seventhStarted = deferred<void>();
    const seventhTurn = deferred<void>();
    const calls: Array<{ threadId: string; sawSecond: boolean }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        const sawSecond = prompt.includes("second topic");
        calls.push({ threadId, sawSecond });
        if (calls.length === 7) {
          seventhStarted.resolve();
          await seventhTurn.promise;
        }
        return { status: "completed", text: `turn-${calls.length}` };
      },
    });
    const room = await engine.create({ name: "Restart", members: memberInputs(3) });

    await engine.post(room.id, "first topic");
    // Wait until turn 7 is in flight (2 full rounds = 6 replies completed).
    await seventhStarted.promise;

    await engine.post(room.id, "second topic");
    seventhTurn.resolve();
    await waitUntilIdle(engine, room.id);

    const afterRestart = calls.slice(7);
    assert.equal(afterRestart.length, 9, "should run 3 fresh rounds of 3 members after restart");
    assert.equal(
      afterRestart.slice(0, 3).every((call) => call.sawSecond),
      true,
    );
  });

  it("drops stale mentions and questions when an earlier turn finishes after a new user message", async () => {
    const firstStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    const calls: Array<{ threadId: string; prompt: string }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        calls.push({ threadId, prompt });
        if (threadId === "t-alpha" && calls.length === 1) {
          firstStarted.resolve();
          return alphaTurn.promise;
        }
        if (threadId === "t-beta") {
          return { status: "completed", text: "checking billing" };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Stale Restart", members: memberInputs(3) });

    await engine.post(room.id, "@alpha check deploy");
    await firstStarted.promise;

    await engine.post(room.id, "@beta check billing instead");
    alphaTurn.resolve({
      status: "completed",
      text: "Looping in @gamma — @hari which deploy?",
    });
    await waitUntilIdle(engine, room.id);

    const betaCall = calls.find((call) => call.threadId === "t-beta");
    assert.ok(betaCall, "beta should have been asked");
    assert.match(betaCall.prompt, /check billing instead/);
    assert.equal(
      calls.some((call) => call.threadId === "t-gamma"),
      false,
      "gamma should not be summoned by a stale reply from before the new user message",
    );
    assert.equal(
      roomById(engine, room.id).question,
      null,
      "stale @hari question from the superseded exchange should not remain open",
    );
  });

  it("aborts the active turn on stop and drops the late reply and seen update", async () => {
    const firstStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    let signalSeen: AbortSignal | null = null;
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId, _prompt, signal) => {
        calls.push(threadId);
        signalSeen = signal;
        firstStarted.resolve();
        return alphaTurn.promise;
      },
    });
    const room = await engine.create({ name: "Stop", members: memberInputs(2) });

    await engine.post(room.id, "go");
    await firstStarted.promise;

    engine.stop(room.id);
    assert.equal(signalSeen?.aborted, true);
    assert.equal(roomById(engine, room.id).running, false);
    assert.equal(roomById(engine, room.id).speaking, null);

    alphaTurn.resolve({ status: "completed", text: "late reply" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const finalRoom = roomById(engine, room.id);
    assert.deepEqual(calls, ["t-alpha"]);
    assert.equal(
      finalRoom.log.some((entry) => entry.text === "late reply"),
      false,
    );
    assert.equal(finalRoom.seen["t-alpha"], undefined);
  });

  it("handles stop followed immediately by a new user message while ignoring the old reply", async () => {
    const firstStarted = deferred<void>();
    const staleTurn = deferred<Reply>();
    const calls: Array<{ threadId: string; prompt: string }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        calls.push({ threadId, prompt });
        if (calls.length === 1) {
          firstStarted.resolve();
          return staleTurn.promise;
        }
        if (threadId === "t-beta" && calls.length === 2) {
          return { status: "completed", text: "fresh answer" };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "StopPost", members: memberInputs(2) });

    await engine.post(room.id, "@alpha old topic");
    await firstStarted.promise;

    engine.stop(room.id);
    await engine.post(room.id, "@beta fresh topic");
    staleTurn.resolve({ status: "completed", text: "stale reply" });
    await waitUntilIdle(engine, room.id);

    const finalRoom = roomById(engine, room.id);
    assert.equal(finalRoom.running, false);
    assert.equal(
      finalRoom.log.some((entry) => entry.text === "stale reply"),
      false,
    );
    assert.equal(
      finalRoom.log.some((entry) => entry.text === "fresh answer"),
      true,
    );
    assert.match(calls[1]?.prompt ?? "", /fresh topic/);
  });

  it("safely deletes a room mid-turn whether the aborted agent resolves or rejects later", async () => {
    for (const outcome of ["resolve", "reject"] as const) {
      const started = deferred<void>();
      const pending = deferred<Reply>();
      let signalSeen: AbortSignal | null = null;
      const { engine, saved } = await createSetup({
        ask: async (_threadId, _prompt, signal) => {
          signalSeen = signal;
          started.resolve();
          return pending.promise;
        },
      });
      const room = await engine.create({ name: `Delete ${outcome}`, members: memberInputs(2) });

      await engine.post(room.id, "go");
      await started.promise;

      await engine.remove(room.id);
      assert.equal(signalSeen?.aborted, true);
      assert.deepEqual(engine.list(), []);
      assert.deepEqual(saved.at(-1), []);

      if (outcome === "resolve") pending.resolve({ status: "completed", text: "after delete" });
      else pending.reject(new Error("aborted after delete"));
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.deepEqual(engine.list(), []);
      assert.deepEqual(saved.at(-1), []);
    }
  });
});

describe("late replies", () => {
  it("marks an in-flight reply late when the user posts during a turn, shows it to other agents, and keeps non-late replies unmarked", async () => {
    const firstStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    const calls: Array<{ threadId: string; messages: Array<{ from: string; text: string }> }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        const messages = extractPromptMessages(prompt);
        calls.push({ threadId, messages });
        if (threadId === "t-alpha" && calls.length === 1) {
          firstStarted.resolve();
          return alphaTurn.promise;
        }
        if (threadId === "t-beta" && calls.length === 2) {
          return { status: "completed", text: "billing clean" };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Late Reply", members: memberInputs(3) });

    await engine.post(room.id, "@alpha check deploy");
    await firstStarted.promise;

    await engine.post(room.id, "@beta check billing");
    alphaTurn.resolve({
      status: "completed",
      text: "@gamma @all @hari deploy looks odd\nOptions: Roll back | Keep",
    });
    await waitUntilIdle(engine, room.id);

    const finalRoom = roomById(engine, room.id);
    const alphaEntry = finalRoom.log.find(
      (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-alpha",
    );
    assert.ok(alphaEntry);
    assert.equal(alphaEntry.kind, "message");
    assert.equal(alphaEntry.late, true);
    assert.equal(alphaEntry.text, "@gamma @all @hari deploy looks odd");
    assert.deepEqual(alphaEntry.options, ["Roll back", "Keep"]);

    const betaCall = calls.find((call) => call.threadId === "t-beta");
    assert.ok(betaCall);
    assert.deepEqual(betaCall.messages, [
      { from: "Hari (the user)", text: "@alpha check deploy" },
      { from: "Hari (the user)", text: "@beta check billing" },
      { from: "alpha", text: "@gamma @all @hari deploy looks odd" },
    ]);

    const betaEntry = finalRoom.log.find(
      (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-beta" && entry.kind === "message",
    );
    assert.ok(betaEntry);
    assert.equal(betaEntry.text, "billing clean");
    assert.equal("late" in betaEntry, false);
    assert.equal(calls.some((call) => call.threadId === "t-gamma"), false);
    assert.equal(finalRoom.question, null);
  });

  it("never marks passes or errors late when a newer user message arrives mid-turn", async () => {
    const cases: Array<{
      name: string;
      kind: "pass" | "error";
      settle: (turn: Deferred<Reply>) => void;
    }> = [
      {
        name: "pass",
        kind: "pass",
        settle: (turn) => turn.resolve({ status: "completed", text: "(pass)" }),
      },
      {
        name: "failed",
        kind: "error",
        settle: (turn) => turn.resolve({ status: "failed", error: "upstream fail" }),
      },
      {
        name: "waiting",
        kind: "error",
        settle: (turn) => turn.resolve({ status: "waiting" }),
      },
      {
        name: "rejected",
        kind: "error",
        settle: (turn) => turn.reject(new Error("boom")),
      },
    ];

    for (const testCase of cases) {
      const started = deferred<void>();
      const alphaTurn = deferred<Reply>();
      let betaCalls = 0;
      const { engine } = await createSetup({
        ask: async (threadId) => {
          if (threadId === "t-alpha") {
            started.resolve();
            return alphaTurn.promise;
          }
          betaCalls++;
          return { status: "completed", text: betaCalls === 1 ? "beta ok" : "(pass)" };
        },
      });
      const room = await engine.create({ name: `Late ${testCase.name}`, members: memberInputs(2) });

      await engine.post(room.id, "@alpha first");
      await started.promise;
      await engine.post(room.id, "@beta second");
      testCase.settle(alphaTurn);
      await waitUntilIdle(engine, room.id);

      const alphaEntry = roomById(engine, room.id).log.find(
        (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-alpha",
      );
      assert.ok(alphaEntry, testCase.name);
      assert.equal(alphaEntry.kind, testCase.kind, testCase.name);
      assert.equal("late" in alphaEntry, false, `${testCase.name} must not be marked late`);
      assert.ok(betaCalls >= 1, `${testCase.name}: beta should have run`);
    }
  });

  it("handles two user posts during one turn and consecutive late replies across turns", async () => {
    const alphaStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    const gammaStarted = deferred<void>();
    const gammaTurn = deferred<Reply>();
    const calls: Array<{ threadId: string; messages: Array<{ from: string; text: string }> }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        const messages = extractPromptMessages(prompt);
        calls.push({ threadId, messages });
        if (threadId === "t-alpha" && calls.length === 1) {
          alphaStarted.resolve();
          return alphaTurn.promise;
        }
        if (threadId === "t-gamma" && calls.length === 2) {
          gammaStarted.resolve();
          return gammaTurn.promise;
        }
        if (threadId === "t-beta" && calls.length === 3) {
          return { status: "completed", text: "handling fourth" };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Consecutive Late", members: memberInputs(3) });

    await engine.post(room.id, "@alpha first");
    await alphaStarted.promise;
    await engine.post(room.id, "@beta second");
    await engine.post(room.id, "@gamma third");
    alphaTurn.resolve({ status: "completed", text: "@beta @all @hari answering first" });

    await gammaStarted.promise;
    assert.deepEqual(calls[1], {
      threadId: "t-gamma",
      messages: [
        { from: "Hari (the user)", text: "@alpha first" },
        { from: "Hari (the user)", text: "@beta second" },
        { from: "Hari (the user)", text: "@gamma third" },
        { from: "alpha", text: "@beta @all @hari answering first" },
      ],
    });

    await engine.post(room.id, "@beta fourth");
    gammaTurn.resolve({ status: "completed", text: "@alpha @hari answering third" });
    await waitUntilIdle(engine, room.id);

    assert.deepEqual(
      calls.map((call) => call.threadId),
      ["t-alpha", "t-gamma", "t-beta", "t-beta"],
    );
    assert.deepEqual(calls[2]?.messages, [
      { from: "Hari (the user)", text: "@alpha first" },
      { from: "Hari (the user)", text: "@beta second" },
      { from: "Hari (the user)", text: "@gamma third" },
      { from: "alpha", text: "@beta @all @hari answering first" },
      { from: "Hari (the user)", text: "@beta fourth" },
      { from: "gamma", text: "@alpha @hari answering third" },
    ]);

    const finalRoom = roomById(engine, room.id);
    const agentMessages = finalRoom.log.filter(
      (entry) => entry.from.kind === "agent" && entry.kind === "message",
    );
    assert.equal(agentMessages.length, 3);
    assert.equal(agentMessages[0]?.late, true);
    assert.equal(agentMessages[1]?.late, true);
    assert.equal("late" in agentMessages[2]!, false);
    assert.equal(finalRoom.question, null);
  });

  it("runs normal rounds after a late reply, preserves unseen state for the late speaker, and does not let a late mention narrow an open exchange", async () => {
    const firstStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    const calls: Array<{ threadId: string; messages: Array<{ from: string; text: string }> }> = [];
    const { engine } = await createSetup({
      ask: async (threadId, prompt) => {
        const messages = extractPromptMessages(prompt);
        calls.push({ threadId, messages });
        if (calls.length === 1) {
          firstStarted.resolve();
          return alphaTurn.promise;
        }
        if (calls.length === 2) {
          return { status: "completed", text: "Billing ok, @alpha confirm?" };
        }
        if (calls.length === 3) {
          return { status: "completed", text: "(pass)" };
        }
        if (calls.length === 4) {
          return { status: "completed", text: "Confirmed, @gamma check logs" };
        }
        if (calls.length === 5) {
          return { status: "completed", text: "Logs clean" };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Rounds After Late", members: memberInputs(3) });

    await engine.post(room.id, "@alpha check deploy");
    await firstStarted.promise;
    await engine.post(room.id, "@beta check billing");
    alphaTurn.resolve({ status: "completed", text: "@gamma @hari old deploy note" });
    await waitUntilIdle(engine, room.id);

    assert.deepEqual(
      calls.map((call) => call.threadId),
      ["t-alpha", "t-beta", "t-beta", "t-alpha", "t-gamma", "t-alpha", "t-beta"],
    );
    assert.deepEqual(calls[3]?.messages, [
      { from: "Hari (the user)", text: "@beta check billing" },
      { from: "beta", text: "Billing ok, @alpha confirm?" },
    ]);
    assert.deepEqual(calls[4]?.messages, [
      { from: "Hari (the user)", text: "@alpha check deploy" },
      { from: "Hari (the user)", text: "@beta check billing" },
      { from: "alpha", text: "@gamma @hari old deploy note" },
      { from: "beta", text: "Billing ok, @alpha confirm?" },
      { from: "alpha", text: "Confirmed, @gamma check logs" },
    ]);

    const lateEntries = roomById(engine, room.id).log.filter((entry) => entry.late);
    assert.equal(lateEntries.length, 1);
    assert.equal(lateEntries[0]?.text, "@gamma @hari old deploy note");
    assert.equal(roomById(engine, room.id).question, null);

    // Part B: a late reply with a narrow mention must not narrow an open user post.
    const openStarted = deferred<void>();
    const openAlphaTurn = deferred<Reply>();
    const openCalls: string[] = [];
    const openSetup = await createSetup({
      ask: async (threadId) => {
        openCalls.push(threadId);
        if (openCalls.length === 1) {
          openStarted.resolve();
          return openAlphaTurn.promise;
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const openRoom = await openSetup.engine.create({ name: "Open After Late", members: memberInputs(3) });
    await openSetup.engine.post(openRoom.id, "@alpha first");
    await openStarted.promise;
    await openSetup.engine.post(openRoom.id, "everyone weigh in");
    openAlphaTurn.resolve({ status: "completed", text: "@beta only you" });
    await waitUntilIdle(openSetup.engine, openRoom.id);
    assert.deepEqual(openCalls.slice(1), ["t-alpha", "t-beta", "t-gamma"]);
  });

  it("drops the in-flight reply and cancels the restart on post then stop during a turn", async () => {
    const started = deferred<void>();
    const alphaTurn = deferred<Reply>();
    let signalSeen: AbortSignal | null = null;
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId, _prompt, signal) => {
        calls.push(threadId);
        signalSeen = signal;
        started.resolve();
        return alphaTurn.promise;
      },
    });
    const room = await engine.create({ name: "Post Then Stop", members: memberInputs(2) });

    await engine.post(room.id, "@alpha first");
    await started.promise;

    await engine.post(room.id, "@beta second");
    engine.stop(room.id);

    assert.equal(signalSeen?.aborted, true);
    assert.equal(roomById(engine, room.id).running, false);
    assert.equal(roomById(engine, room.id).speaking, null);

    alphaTurn.resolve({ status: "completed", text: "late after post and stop" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const finalRoom = roomById(engine, room.id);
    assert.equal(
      finalRoom.log.some((entry) => entry.text === "@beta second"),
      true,
    );
    assert.equal(
      finalRoom.log.some((entry) => entry.text === "late after post and stop"),
      false,
    );
    assert.deepEqual(calls, ["t-alpha"]);
    assert.equal(finalRoom.seen["t-alpha"], undefined);
  });

  it("does not run another agent from the old exchange when a user posts while the previous reply is saving", async () => {
    const alphaSaveStarted = deferred<void>();
    const releaseAlphaSave = deferred<void>();
    let saveCount = 0;
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        if (threadId === "t-beta") return { status: "completed", text: "beta jumped in @alpha" };
        const firstForThread = calls.filter((entry) => entry === threadId).length === 1;
        return { status: "completed", text: firstForThread ? "ok" : "(pass)" };
      },
      save: async () => {
        saveCount++;
        // Save 1: create room. Save 2: first user post. Save 3: alpha's reply.
        if (saveCount === 3) {
          alphaSaveStarted.resolve();
          await releaseAlphaSave.promise;
        }
      },
    });
    const room = await engine.create({ name: "Save Race", members: memberInputs(3) });

    await engine.post(room.id, "@alpha @beta first");
    await alphaSaveStarted.promise;

    const post2 = engine.post(room.id, "@gamma handle billing");
    releaseAlphaSave.resolve();
    await post2;
    await waitUntilIdle(engine, room.id);

    assert.equal(
      calls.includes("t-beta"),
      false,
      `beta from the superseded exchange should not have run: ${calls.join(", ")}`,
    );
  });

  it("does not start a new exchange when stop is called after a user post appears while its save is pending", async () => {
    const alphaStarted = deferred<void>();
    const alphaTurn = deferred<Reply>();
    const secondPostSaveStarted = deferred<void>();
    const releaseSecondPostSave = deferred<void>();
    let saveCount = 0;
    const calls: string[] = [];
    const { engine } = await createSetup({
      ask: async (threadId) => {
        calls.push(threadId);
        if (threadId === "t-alpha") {
          alphaStarted.resolve();
          return alphaTurn.promise;
        }
        return { status: "completed", text: "(pass)" };
      },
      save: async () => {
        saveCount++;
        // Save 1: create room. Save 2: first user post. Save 3: second user post.
        if (saveCount === 3) {
          secondPostSaveStarted.resolve();
          await releaseSecondPostSave.promise;
        }
      },
    });
    const room = await engine.create({ name: "Stop During Save", members: memberInputs(2) });

    await engine.post(room.id, "@alpha first");
    await alphaStarted.promise;

    const post2 = engine.post(room.id, "@beta second");
    await secondPostSaveStarted.promise;
    assert.equal(
      roomById(engine, room.id).log.some((entry) => entry.text === "@beta second"),
      true,
    );

    engine.stop(room.id);
    releaseSecondPostSave.resolve();
    await post2;
    await waitUntilIdle(engine, room.id);

    assert.equal(
      calls.includes("t-beta"),
      false,
      `beta should not have started after stop: ${calls.join(", ")}`,
    );
  });
});

describe("turn limit", () => {
  it("times out a stuck agent that ignores abort, moves to the next agent, and ignores late settlement", async () => {
    for (const outcome of ["resolve", "reject"] as const) {
      const alphaTurn = deferred<Reply>();
      let alphaSignal: AbortSignal | null = null;
      let betaSignal: AbortSignal | null = null;
      const calls: Array<{ threadId: string; messages: Array<{ from: string; text: string }> }> = [];
      let alphaCalls = 0;
      let betaCalls = 0;
      const { engine, saved } = await createSetup({
        turnLimitMs: 30,
        ask: async (threadId, prompt, signal) => {
          calls.push({ threadId, messages: extractPromptMessages(prompt) });
          if (threadId === "t-alpha") {
            alphaCalls++;
            if (alphaCalls === 1) {
              alphaSignal = signal;
              return alphaTurn.promise;
            }
            return { status: "completed", text: "(pass)" };
          }
          if (threadId === "t-beta") {
            betaCalls++;
            if (betaCalls === 1) {
              betaSignal = signal;
              return { status: "completed", text: "beta ok" };
            }
            return { status: "completed", text: "(pass)" };
          }
          return { status: "completed", text: "(pass)" };
        },
      });
      const room = await engine.create({ name: `Limit ${outcome}`, members: memberInputs(3) });

      await engine.post(room.id, "@alpha @beta status?");
      await waitUntilIdle(engine, room.id);

      assert.equal(alphaSignal?.aborted, true, outcome);
      assert.equal(betaSignal?.aborted, false, outcome);

      const betaFirstCall = calls.find((call) => call.threadId === "t-beta");
      assert.deepEqual(betaFirstCall?.messages, [
        { from: "Hari (the user)", text: "@alpha @beta status?" },
      ]);

      const beforeLate = roomById(engine, room.id);
      const alphaError = beforeLate.log.find(
        (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-alpha" && entry.kind === "error",
      );
      assert.ok(alphaError, outcome);
      assert.match(alphaError.text, /took too long/i);
      assert.equal("late" in alphaError, false);
      assert.equal(
        beforeLate.log.some((entry) => entry.text === "beta ok"),
        true,
        outcome,
      );

      const logSnapshot = structuredClone(beforeLate.log);
      const seenSnapshot = structuredClone(beforeLate.seen);
      const questionSnapshot = beforeLate.question;
      const savedCountSnapshot = saved.length;
      const callsCountSnapshot = calls.length;

      if (outcome === "resolve") {
        alphaTurn.resolve({ status: "completed", text: "ghost @gamma @hari?" });
      } else {
        alphaTurn.reject(new Error("ghost crash"));
      }
      await new Promise((resolve) => setTimeout(resolve, 25));

      const afterLate = roomById(engine, room.id);
      assert.deepEqual(afterLate.log, logSnapshot, outcome);
      assert.deepEqual(afterLate.seen, seenSnapshot, outcome);
      assert.equal(afterLate.question, questionSnapshot, outcome);
      assert.equal(saved.length, savedCountSnapshot, outcome);
      assert.equal(calls.length, callsCountSnapshot, outcome);
      assert.equal(calls.some((call) => call.threadId === "t-gamma"), false, outcome);
    }
  });

  it("applies turnLimitMs per turn rather than across the whole exchange", async () => {
    const spoke = new Set<string>();
    const { engine } = await createSetup({
      turnLimitMs: 45,
      ask: async (threadId) => {
        if (!spoke.has(threadId)) {
          spoke.add(threadId);
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: "completed", text: `ok ${threadId}` };
        }
        return { status: "completed", text: "(pass)" };
      },
    });
    const room = await engine.create({ name: "Per Turn Limit", members: memberInputs(3) });

    await engine.post(room.id, "go");
    await waitUntilIdle(engine, room.id);

    const agentEntries = roomById(engine, room.id).log.filter((entry) => entry.from.kind === "agent");
    assert.equal(agentEntries.filter((entry) => entry.kind === "message").length, 3);
    assert.equal(agentEntries.filter((entry) => entry.kind === "error").length, 0);
  });

  it("drops everything immediately on stop even when ask never settles and ignores abort", async () => {
    // Subcase A: long limit, never-settling ask.
    const startedA = deferred<void>();
    let signalA: AbortSignal | null = null;
    const callsA: string[] = [];
    const setupA = await createSetup({
      turnLimitMs: 5_000,
      ask: async (threadId, _prompt, signal) => {
        callsA.push(threadId);
        signalA = signal;
        startedA.resolve();
        return new Promise<Reply>(() => {});
      },
    });
    const roomA = await setupA.engine.create({ name: "Stop Long Limit", members: memberInputs(2) });

    await setupA.engine.post(roomA.id, "go");
    await startedA.promise;

    const stoppedAt = Date.now();
    setupA.engine.stop(roomA.id);
    assert.equal(signalA?.aborted, true);
    assert.equal(roomById(setupA.engine, roomA.id).running, false);
    assert.equal(roomById(setupA.engine, roomA.id).speaking, null);
    await waitUntilIdle(setupA.engine, roomA.id);
    assert.ok(Date.now() - stoppedAt < 500, "stop should finish promptly without waiting for turnLimitMs");

    const finalA = roomById(setupA.engine, roomA.id);
    assert.equal(finalA.log.some((entry) => entry.kind === "error"), false);
    assert.deepEqual(callsA, ["t-alpha"]);
    assert.equal(finalA.seen["t-alpha"], undefined);

    // Subcase B: short limit, stop followed immediately by a new post.
    const startedB = deferred<void>();
    const oldAlphaTurn = deferred<Reply>();
    let betaCalls = 0;
    const setupB = await createSetup({
      turnLimitMs: 25,
      ask: async (threadId) => {
        if (threadId === "t-alpha") {
          startedB.resolve();
          return oldAlphaTurn.promise;
        }
        betaCalls++;
        return { status: "completed", text: betaCalls === 1 ? "fresh ok" : "(pass)" };
      },
    });
    const roomB = await setupB.engine.create({ name: "Stop Then Post Limit", members: memberInputs(2) });

    await setupB.engine.post(roomB.id, "@alpha old");
    await startedB.promise;
    setupB.engine.stop(roomB.id);
    await setupB.engine.post(roomB.id, "@beta fresh");
    await waitUntilIdle(setupB.engine, roomB.id);
    await new Promise((resolve) => setTimeout(resolve, 45));
    oldAlphaTurn.resolve({ status: "completed", text: "ghost" });
    await new Promise((resolve) => setTimeout(resolve, 15));

    const finalB = roomById(setupB.engine, roomB.id);
    assert.equal(finalB.running, false);
    assert.equal(finalB.log.some((entry) => entry.kind === "error"), false);
    assert.equal(finalB.log.some((entry) => entry.text === "ghost"), false);
    assert.deepEqual(
      finalB.log
        .filter((entry) => entry.from.kind === "agent" && entry.kind === "message")
        .map((entry) => entry.text),
      ["fresh ok"],
    );
  });

  it("restarts cleanly on a new user message after a timed-out turn without marking the timeout late", async () => {
    const started = deferred<void>();
    const alphaTurn = deferred<Reply>();
    let alphaSignal: AbortSignal | null = null;
    let alphaCalls = 0;
    let betaCalls = 0;
    const { engine, saved } = await createSetup({
      turnLimitMs: 30,
      ask: async (threadId, _prompt, signal) => {
        if (threadId === "t-alpha") {
          alphaCalls++;
          alphaSignal = signal;
          started.resolve();
          return alphaTurn.promise;
        }
        betaCalls++;
        return { status: "completed", text: betaCalls === 1 ? "second ok" : "(pass)" };
      },
    });
    const room = await engine.create({ name: "Restart Timeout", members: memberInputs(2) });

    await engine.post(room.id, "@alpha first");
    await started.promise;
    await engine.post(room.id, "@beta second");
    await waitUntilIdle(engine, room.id);

    assert.equal(alphaSignal?.aborted, true);
    assert.equal(alphaCalls, 1);

    const beforeLate = roomById(engine, room.id);
    const alphaError = beforeLate.log.find(
      (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-alpha",
    );
    assert.ok(alphaError);
    assert.equal(alphaError.kind, "error");
    assert.equal("late" in alphaError, false);

    const betaMessage = beforeLate.log.find(
      (entry) => entry.from.kind === "agent" && entry.from.threadId === "t-beta" && entry.kind === "message",
    );
    assert.ok(betaMessage);
    assert.equal(betaMessage.text, "second ok");
    assert.equal("late" in betaMessage, false);

    const logSnapshot = structuredClone(beforeLate.log);
    const savedCount = saved.length;
    alphaTurn.resolve({ status: "completed", text: "ghost reply" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(roomById(engine, room.id).log, logSnapshot);
    assert.equal(saved.length, savedCount);
  });

  it("deletes a room cleanly mid-turn when ask never settles and turnLimitMs elapses afterward", async () => {
    const started = deferred<void>();
    const alphaTurn = deferred<Reply>();
    let signalSeen: AbortSignal | null = null;
    const calls: string[] = [];
    const { engine, saved } = await createSetup({
      turnLimitMs: 25,
      ask: async (threadId, _prompt, signal) => {
        calls.push(threadId);
        signalSeen = signal;
        started.resolve();
        return alphaTurn.promise;
      },
    });
    const room = await engine.create({ name: "Delete Timeout", members: memberInputs(2) });

    await engine.post(room.id, "go");
    await started.promise;

    await engine.remove(room.id);
    assert.equal(signalSeen?.aborted, true);
    assert.deepEqual(engine.list(), []);
    assert.deepEqual(saved.at(-1), []);

    await new Promise((resolve) => setTimeout(resolve, 55));
    alphaTurn.resolve({ status: "completed", text: "after delete and limit" });
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.deepEqual(engine.list(), []);
    assert.deepEqual(saved.at(-1), []);
    assert.deepEqual(calls, ["t-alpha"]);
  });
});

describe("failing and waiting agents", () => {
  it("records error entries for failed, rejected, and waiting turns while others continue", async () => {
    const { engine } = await createSetup({
      ask: async (threadId) => {
        if (threadId === "t-alpha") return { status: "failed", error: "e".repeat(500) };
        if (threadId === "t-beta") throw new Error("boom");
        if (threadId === "t-gamma") return { status: "waiting" };
        return { status: "completed", text: "delta finished" };
      },
    });
    const room = await engine.create({ name: "Errors", members: memberInputs(4) });

    await engine.post(room.id, "run");
    await waitUntilIdle(engine, room.id);

    const agents = roomById(engine, room.id).log.filter((entry) => entry.from.kind === "agent");
    assert.equal(agents[0]?.kind, "error");
    assert.ok((agents[0]?.text.length ?? 0) <= "could not answer: ".length + 300);
    assert.equal(agents[1]?.kind, "error");
    assert.match(agents[1]?.text ?? "", /boom/);
    assert.equal(agents[2]?.kind, "error");
    assert.match(agents[2]?.text ?? "", /waiting/);
    assert.equal(agents[3]?.kind, "message");
    assert.equal(agents[3]?.text, "delta finished");
  });
});

describe("persistence resilience and change notifications", () => {
  it("allows later saves to succeed after a failed save, both sequentially and queued", async () => {
    const firstAttempt = deferred<void>();
    let calls = 0;
    const savedNames: Array<ReadonlyArray<string>> = [];
    const { engine } = await createSetup({
      save: async (rooms) => {
        calls++;
        if (calls === 1) return firstAttempt.promise;
        if (calls === 2) throw new Error("disk full");
        savedNames.push(rooms.map((room) => room.name));
      },
    });

    const p1 = engine.create({ name: "One", members: memberInputs(2) });
    const p2 = engine.create({ name: "Two", members: memberInputs(2) });
    const p3 = engine.create({ name: "Three", members: memberInputs(2) });

    firstAttempt.reject(new Error("transient failure"));
    await assert.rejects(p1, /transient failure/);
    await assert.rejects(p2, /disk full/);
    await p3;

    assert.deepEqual(savedNames, [["One", "Two", "Three"]]);

    // Sequential follow-up write after prior failure also succeeds.
    await engine.create({ name: "Four", members: memberInputs(2) });
    assert.deepEqual(savedNames.at(-1), ["One", "Two", "Three", "Four"]);
  });

  it("stops invoking an onChange listener once unsubscribed", async () => {
    const { engine } = await createSetup();
    let count = 0;
    const off = engine.onChange(() => {
      count++;
    });

    await engine.create({ name: "First", members: memberInputs(2) });
    assert.equal(count, 1);
    off();
    await engine.create({ name: "Second", members: memberInputs(2) });
    assert.equal(count, 1);
  });
});
