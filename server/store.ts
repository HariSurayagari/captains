import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Room } from "./rooms.logic.ts";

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
    const { rooms } = JSON.parse(text) as { rooms: ReadonlyArray<Room> };
    return rooms;
  },
  save: async (rooms: ReadonlyArray<Room>) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const draft = `${path}.new`;
    await writeFile(draft, JSON.stringify({ version: 1, rooms }), { mode: 0o600 });
    await rename(draft, path);
  },
});
