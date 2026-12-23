import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { makeEngine } from "./engine.ts";
import { makeServer } from "./http.ts";
import { fileStore } from "./store.ts";
import { askThread } from "./t3.ts";

/*
 *   node server/main.ts
 *
 * CAPTAINS_PORT    3774
 * CAPTAINS_HOSTS   more host names to answer to, separated by commas
 * CAPTAINS_DATA    ~/.t3-captains/rooms.json
 * T3_PORT          3773, the T3 Code server to stand in front of
 * T3_BIN           t3
 */
const env = process.env;
const port = Number(env.CAPTAINS_PORT ?? 3774);
const dist = resolve(import.meta.dirname, "../.build/dist");
if (!existsSync(join(dist, "index.html"))) {
  console.error("Run ./build.sh first.");
  process.exit(1);
}

const engine = await makeEngine({
  ask: askThread(env.T3_BIN ?? "t3"),
  ...fileStore(env.CAPTAINS_DATA ?? join(homedir(), ".t3-captains/rooms.json")),
});
const extraHosts = (env.CAPTAINS_HOSTS ?? "").toLowerCase().split(",");
const server = makeServer({
  dist,
  engine,
  upstream: { host: "127.0.0.1", port: Number(env.T3_PORT ?? 3773) },
  hosts: new Set([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    ...extraHosts.map((host) => host.trim()).filter((host) => host !== ""),
  ]),
});
// This machine only. Anything further away comes through a proxy that signs people in.
server.listen(port, "127.0.0.1", () => console.log(`Captains is on http://localhost:${port}`));
