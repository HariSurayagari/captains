import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Entry, Room } from "./rooms.logic.ts";

/** Enough of a room for the engine to run it. */
const isRoom = (value: unknown): value is Room => {
  const room = value as Partial<Room> | null;
  return (
    typeof room === "object" &&
    room !== null &&
    typeof room.id === "string" &&
    typeof room.name === "string" &&
    Array.isArray(room.members) &&
    Array.isArray(room.log) &&
    typeof room.seen === "object" &&
    room.seen !== null
  );
};

/** Rooms in one JSON file that only this user can read. */
export const fileStore = (path: string) => ({
  load: async (): Promise<ReadonlyArray<Room>> => {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    // A damaged file stops the start, so an empty list never replaces it.
    const { rooms } = JSON.parse(text) as { rooms?: unknown };
    if (!Array.isArray(rooms) || !rooms.every(isRoom))
      throw new Error(`${path} does not hold a list of rooms.`);
    return rooms;
  },
  save: async (rooms: ReadonlyArray<Room>) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const draft = `${path}.new`;
    await writeFile(draft, JSON.stringify({ version: 1, rooms }), { mode: 0o600 });
    await rename(draft, path);
  },
  /** Old messages of long rooms, one per line, in a file next to the rooms. */
  archive: async (roomId: string, entries: ReadonlyArray<Entry>) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const lines = entries.map((entry) => `${JSON.stringify({ room: roomId, ...entry })}\n`);
    await appendFile(archivePath(path), lines.join(""), { mode: 0o600 });
  },
});

export const archivePath = (path: string) => `${path.replace(/\.json$/u, "")}.archive.jsonl`;
