import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { makeEngine } from "./engine.ts";
import type { Entry, Room } from "./rooms.logic.ts";
import { archivePath, fileStore } from "./store.ts";

const tempDirs: string[] = [];

const makeTempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "captains-store-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const sampleRoom: Room = {
  id: "room-1",
  name: "Design",
  createdAt: "2026-12-01T12:00:00.000Z",
  members: [
    { threadId: "t-alpha", name: "alpha", role: "builder" },
    { threadId: "t-beta", name: "beta", role: "reviewer" },
  ],
  log: [
    {
      seq: 1,
      at: "2026-12-01T12:00:01.000Z",
      from: { kind: "user" },
      kind: "message",
      text: "hello",
    },
    {
      seq: 2,
      at: "2026-12-01T12:00:02.000Z",
      from: { kind: "agent", threadId: "t-alpha", name: "alpha" },
      kind: "message",
      text: "late reply",
      late: true,
    },
  ],
  seen: { "t-alpha": 1 },
};

describe("fileStore", () => {
  it("returns an empty list when the rooms file does not exist", async () => {
    const dir = await makeTempDir();
    const store = fileStore(join(dir, "missing", "rooms.json"));
    assert.deepEqual(await store.load(), []);
  });

  it("round-trips rooms with owner-only permissions and leaves no temp file", async () => {
    const dir = await makeTempDir();
    const dataDir = join(dir, "nested", "data");
    const path = join(dataDir, "rooms.json");
    const store = fileStore(path);

    await store.save([sampleRoom]);
    assert.deepEqual(await store.load(), [sampleRoom]);
    assert.deepEqual(await readdir(dataDir), ["rooms.json"]);

    const dirMode = (await stat(dataDir)).mode & 0o777;
    const fileMode = (await stat(path)).mode & 0o777;
    assert.equal(dirMode & 0o077, 0, `expected owner-only dir mode, got ${dirMode.toString(8)}`);
    assert.equal(fileMode, 0o600);

    // Replacing a wider-permission file restores owner-only mode.
    await chmod(path, 0o644);
    await store.save([]);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await store.load(), []);
  });

  it("rejects damaged JSON and empty files without modifying them", async () => {
    const dir = await makeTempDir();
    for (const [name, content] of [
      ["truncated.json", '{"version":1,"rooms":['],
      ["empty.json", ""],
    ] as const) {
      const path = join(dir, name);
      await writeFile(path, content, "utf8");
      const store = fileStore(path);

      await assert.rejects(() => store.load());
      await assert.rejects(() =>
        makeEngine({
          ask: async () => ({ status: "completed", text: "(pass)" }),
          ...store,
        }),
      );
      assert.equal(await readFile(path, "utf8"), content);
    }
  });

  it("rejects structurally invalid JSON rooms files without overwriting them", async () => {
    const dir = await makeTempDir();
    for (const [name, content] of [
      ["missing-rooms.json", '{"version":1}'],
      ["rooms-not-array.json", '{"version":1,"rooms":"not-an-array"}'],
      ["null-root.json", "null"],
      ["null-room.json", '{"version":1,"rooms":[null]}'],
      ["incomplete-room.json", '{"version":1,"rooms":[{"id":"r1","name":"Only Name"}]}'],
      ["null-seen.json", '{"version":1,"rooms":[{"id":"r1","name":"Bad","members":[],"log":[],"seen":null}]}'],
    ] as const) {
      const path = join(dir, name);
      await writeFile(path, content, "utf8");
      const store = fileStore(path);

      await assert.rejects(() => store.load(), `${name} should be rejected by load()`);
      assert.equal(await readFile(path, "utf8"), content);
    }
  });

  it("rethrows non-ENOENT read errors instead of returning an empty list", async () => {
    const dir = await makeTempDir();
    const store = fileStore(dir);
    await assert.rejects(() => store.load(), { code: "EISDIR" });
  });

  it("appends archived entries as owner-only JSONL without rewriting earlier lines", async () => {
    const dir = await makeTempDir();
    const dataDir = join(dir, "nested", "archive-data");
    const path = join(dataDir, "rooms.json");
    const target = archivePath(path);
    const store = fileStore(path);

    const firstBatch: ReadonlyArray<Entry> = [
      {
        seq: 1,
        at: "2026-12-01T12:00:01.000Z",
        from: { kind: "user" },
        kind: "message",
        text: "first",
      },
      {
        seq: 2,
        at: "2026-12-01T12:00:02.000Z",
        from: { kind: "agent", threadId: "t-alpha", name: "alpha" },
        kind: "message",
        text: "@hari pick",
        options: ["One", "Two"],
        late: true,
      },
    ];
    await store.archive("room-1", firstBatch);

    const dirMode = (await stat(dataDir)).mode & 0o777;
    const firstStat = await stat(target);
    assert.equal(dirMode & 0o077, 0, `expected owner-only dir mode, got ${dirMode.toString(8)}`);
    assert.equal(firstStat.mode & 0o777, 0o600);

    const firstRaw = await readFile(target, "utf8");
    const firstLines = firstRaw.trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(firstLines, firstBatch.map((entry) => ({ room: "room-1", ...entry })));

    const secondBatch: ReadonlyArray<Entry> = [
      {
        seq: 3,
        at: "2026-12-01T12:00:03.000Z",
        from: { kind: "agent", threadId: "t-beta", name: "beta" },
        kind: "pass",
        text: "",
      },
    ];
    await store.archive("room-2", secondBatch);

    const secondStat = await stat(target);
    assert.equal(secondStat.ino, firstStat.ino);
    assert.equal(secondStat.mode & 0o777, 0o600);

    const secondRaw = await readFile(target, "utf8");
    assert.equal(secondRaw.startsWith(firstRaw), true);
    const allLines = secondRaw.trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(allLines, [
      ...firstBatch.map((entry) => ({ room: "room-1", ...entry })),
      ...secondBatch.map((entry) => ({ room: "room-2", ...entry })),
    ]);
  });
});

describe("archivePath", () => {
  it("places archive JSONL next to the rooms file", () => {
    assert.equal(archivePath("rooms.json"), "rooms.archive.jsonl");
    assert.equal(archivePath("/a/b/rooms.json"), "/a/b/rooms.archive.jsonl");
    assert.equal(archivePath("/a/foo.json/rooms.json"), "/a/foo.json/rooms.archive.jsonl");
    assert.equal(archivePath("/a/b/rooms"), "/a/b/rooms.archive.jsonl");
  });
});
