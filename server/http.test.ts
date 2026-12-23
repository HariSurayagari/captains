import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  request as httpRequest,
  type Server,
} from "node:http";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { makeEngine } from "./engine.ts";
import { makeServer } from "./http.ts";

interface UpstreamCapture {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Fixture {
  dir: string;
  dist: string;
  port: number;
  upstreamPort: number;
  captured: UpstreamCapture[];
  upgrades: Array<{ url: string; headers: IncomingHttpHeaders }>;
  setAuth: (
    handler: (req: { headers: IncomingHttpHeaders }) => { status: number; body: string } | Promise<{ status: number; body: string }>,
  ) => void;
  getActiveListeners: () => number;
  createRoom: (host?: string, origin?: string) => Promise<string>;
  close: () => Promise<void>;
}

const VALID_ROOM_BODY = JSON.stringify({
  name: "Team Room",
  members: [
    { threadId: "t-alpha", title: "Alpha", role: "builder" },
    { threadId: "t-beta", title: "Beta", role: "reviewer" },
  ],
});

const DEFAULT_HOSTS = new Set(["localhost:3774", "captains.example"]);

const closeServer = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

const listenOnLoopback = (server: Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      resolve(address.port);
    });
  });

const closedPort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createNetServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      assert.ok(address && typeof address === "object");
      const { port } = address;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });

const requestHttp = (
  port: number,
  options: {
    path: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) =>
  new Promise<HttpResponse>((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: options.path,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const rawHttp = (port: number, payload: string) =>
  new Promise<string>((resolve, reject) => {
    const socket = netConnect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (data += chunk));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
    socket.write(payload);
  });

const fixtures: Fixture[] = [];

const startFixture = async (options?: {
  upstreamDown?: boolean;
  withSymlinks?: boolean;
}): Promise<Fixture> => {
  const dir = await mkdtemp(join(tmpdir(), "captains-http-"));
  const dist = join(dir, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await mkdir(join(dir, "dist-secret"), { recursive: true });
  await writeFile(join(dist, "index.html"), "<html>app</html>", "utf8");
  await writeFile(join(dist, "assets", "app.js"), "console.log('ok');", "utf8");
  await writeFile(join(dist, "favicon.ico"), "ico", "utf8");
  await writeFile(join(dir, "secret.txt"), "TOP_SECRET", "utf8");
  await writeFile(join(dir, "secret"), "TOP_SECRET_NO_EXT", "utf8");
  await writeFile(join(dir, "dist-secret", "secret.txt"), "SIBLING_SECRET", "utf8");
  if (options?.withSymlinks) {
    await symlink(join(dir, "secret.txt"), join(dist, "escape.txt"));
    await symlink(join(dir, "secret"), join(dist, "escape-no-ext"));
    await symlink(dir, join(dist, "linked-dir"));
  }

  const captured: UpstreamCapture[] = [];
  const upgrades: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
  let authHandler: (req: { headers: IncomingHttpHeaders }) => { status: number; body: string } | Promise<{ status: number; body: string }> = (_req) => ({
    status: 200,
    body: JSON.stringify({ authenticated: true, scopes: ["orchestration:operate"] }),
  });

  const upstream = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", async () => {
      captured.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
      });
      if (req.url === "/api/auth/session") {
        const reply = await authHandler({ headers: req.headers });
        res.writeHead(reply.status, { "Content-Type": "application/json" }).end(reply.body);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          host: req.headers.host,
          body,
        }),
      );
    });
  });

  upstream.on("upgrade", (req, socket, head) => {
    upgrades.push({ url: req.url ?? "", headers: req.headers });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n\r\n",
    );
    if (head.length > 0) socket.write(head);
    socket.pipe(socket);
  });

  const upstreamPort = options?.upstreamDown ? await closedPort() : await listenOnLoopback(upstream);

  let activeListeners = 0;
  const realEngine = await makeEngine({
    ask: async () => ({ status: "completed", text: "(pass)" }),
    load: async () => [],
    save: async () => {},
  });
  const engine = {
    ...realEngine,
    onChange(listener: () => void) {
      activeListeners++;
      const off = realEngine.onChange(listener);
      return () => {
        activeListeners--;
        off();
      };
    },
  };

  const server = makeServer({
    dist,
    upstream: { host: "127.0.0.1", port: upstreamPort },
    hosts: DEFAULT_HOSTS,
    engine,
  });
  const port = await listenOnLoopback(server);

  const fixture: Fixture = {
    dir,
    dist,
    port,
    upstreamPort,
    captured,
    upgrades,
    setAuth(handler) {
      authHandler = handler;
    },
    getActiveListeners: () => activeListeners,
    async createRoom(host = "localhost:3774", origin = `http://${host}`) {
      const response = await requestHttp(port, {
        path: "/room-api",
        method: "POST",
        headers: { host, origin, "content-type": "application/json" },
        body: VALID_ROOM_BODY,
      });
      assert.equal(response.status, 201);
      const parsed = JSON.parse(response.body) as { room: { id: string } };
      return parsed.room.id;
    },
    async close() {
      await closeServer(server);
      if (!options?.upstreamDown) await closeServer(upstream);
      await rm(dir, { recursive: true, force: true });
    },
  };
  fixtures.push(fixture);
  return fixture;
};

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.close();
  }
});

describe("host enforcement", () => {
  it("refuses unknown and missing hosts with 421 and allows mixed-case known hosts", async () => {
    const fx = await startFixture();

    for (const badHost of ["evil.example", "localhost:9999"]) {
      for (const target of [
        { path: "/", method: "GET" },
        { path: "/room-api/events", method: "GET" },
        { path: "/room-api", method: "POST" },
        { path: "/api/threads", method: "GET" },
      ]) {
        const res = await requestHttp(fx.port, {
          ...target,
          headers: { host: badHost },
        });
        assert.equal(res.status, 421, `${badHost} ${target.method} ${target.path}`);
      }
    }
    const missingHost = await rawHttp(fx.port, "GET / HTTP/1.0\r\n\r\n");
    assert.match(missingHost, /^HTTP\/1\.[01] 421\b/);
    assert.equal(fx.captured.length, 0);

    const mixedCase = await requestHttp(fx.port, {
      path: "/",
      headers: { host: "LOCALHOST:3774" },
    });
    assert.equal(mixedCase.status, 200);
  });
});

describe("session authentication", () => {
  it("forwards auth headers to /api/auth/session and accepts scopes or permissions", async () => {
    const fx = await startFixture();
    fx.setAuth(() => ({
      status: 200,
      body: JSON.stringify({ authenticated: true, permissions: ["orchestration:operate"] }),
    }));

    const res = await requestHttp(fx.port, {
      path: "/room-api",
      method: "POST",
      headers: {
        host: "captains.example",
        origin: "https://captains.example",
        cookie: "sid=abc123",
        authorization: "Bearer token-xyz",
        "content-type": "application/json",
      },
      body: VALID_ROOM_BODY,
    });
    assert.equal(res.status, 201);
    assert.equal(fx.captured[0]?.url, "/api/auth/session");
    assert.equal(fx.captured[0]?.headers.host, "captains.example");
    assert.equal(fx.captured[0]?.headers.cookie, "sid=abc123");
    assert.equal(fx.captured[0]?.headers.authorization, "Bearer token-xyz");
  });

  it("refuses all room endpoints with 401 when session lacks operate permission or is invalid", async () => {
    const fx = await startFixture();
    const routes = [
      { method: "GET", path: "/room-api/events" },
      { method: "POST", path: "/room-api" },
      { method: "POST", path: "/room-api/r1/messages" },
      { method: "POST", path: "/room-api/r1/stop" },
      { method: "DELETE", path: "/room-api/r1" },
    ];
    const authReplies = [
      JSON.stringify({ authenticated: false, scopes: ["orchestration:operate"] }),
      JSON.stringify({ authenticated: true, scopes: ["read:only"] }),
      "not-json",
    ];
    for (const body of authReplies) {
      fx.setAuth(() => ({ status: 200, body }));
      for (const route of routes) {
        const res = await requestHttp(fx.port, {
          ...route,
          headers: { host: "localhost:3774", origin: "http://localhost:3774" },
          body: route.method === "POST" ? "{}" : undefined,
        });
        assert.equal(res.status, 401, `${body} ${route.method} ${route.path}`);
      }
    }
  });

  it("refuses non-200 /api/auth/session answers even when the body grants operate permission", async () => {
    const fx = await startFixture();
    const granted = JSON.stringify({ authenticated: true, scopes: ["orchestration:operate"] });
    const routes = [
      { method: "GET", path: "/room-api/events" },
      { method: "POST", path: "/room-api", body: VALID_ROOM_BODY },
      { method: "POST", path: "/room-api/r1/messages", body: JSON.stringify({ text: "hi" }) },
    ];
    for (const status of [201, 302, 401, 403, 404, 500]) {
      fx.setAuth(() => ({ status, body: granted }));
      for (const route of routes) {
        const res = await requestHttp(fx.port, {
          ...route,
          headers: {
            host: "localhost:3774",
            origin: "http://localhost:3774",
            "content-type": "application/json",
          },
        });
        assert.equal(res.status, 401, `status=${status} ${route.method} ${route.path}`);
      }
    }
  });

  it("refuses room endpoints with 401 when upstream closes early during session auth", async () => {
    const dir = await mkdtemp(join(tmpdir(), "captains-early-close-"));
    const dist = join(dir, "dist");
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, "index.html"), "<html>app</html>", "utf8");

    const granted = JSON.stringify({ authenticated: true, scopes: ["orchestration:operate"] });
    let mode = 0;
    const rawUpstream = createNetServer((socket) => {
      socket.on("data", () => {
        const step = mode++;
        if (step === 0) {
          socket.destroy();
        } else if (step === 1) {
          socket.end(`HTTP/1.1 200 OK\r\nContent-Length: 200\r\n\r\n${granted}`);
        } else if (step === 2) {
          const hex = Buffer.byteLength(granted).toString(16);
          socket.end(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${hex}\r\n${granted}\r\n`);
        } else {
          socket.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(granted)}\r\nConnection: close\r\n\r\n${granted}`,
          );
        }
      });
    });
    const upstreamPort = await new Promise<number>((resolve) => {
      rawUpstream.listen(0, "127.0.0.1", () => {
        const address = rawUpstream.address();
        assert.ok(address && typeof address === "object");
        resolve(address.port);
      });
    });

    const engine = await makeEngine({
      ask: async () => ({ status: "completed", text: "(pass)" }),
      load: async () => [],
      save: async () => {},
    });
    const server = makeServer({
      dist,
      upstream: { host: "127.0.0.1", port: upstreamPort },
      hosts: DEFAULT_HOSTS,
      engine,
    });
    const port = await listenOnLoopback(server);

    try {
      const headers = {
        host: "localhost:3774",
        origin: "http://localhost:3774",
        "content-type": "application/json",
      };
      for (const label of ["destroy before headers", "short content-length", "truncated chunked"]) {
        const res = await requestHttp(port, {
          path: "/room-api",
          method: "POST",
          headers,
          body: VALID_ROOM_BODY,
        });
        assert.equal(res.status, 401, label);
      }

      const ok = await requestHttp(port, {
        path: "/room-api",
        method: "POST",
        headers,
        body: VALID_ROOM_BODY,
      });
      assert.equal(ok.status, 201);
    } finally {
      await closeServer(server);
      await new Promise<void>((resolve) => rawUpstream.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a non-200 /api/auth/session answer with 401 without waiting for its body to finish", async () => {
    const dir = await mkdtemp(join(tmpdir(), "captains-non200-hang-"));
    const dist = join(dir, "dist");
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, "index.html"), "<html>app</html>", "utf8");

    const sockets = new Set<import("node:net").Socket>();
    let count = 0;
    const upstream = createServer((_req, res) => {
      if (res.socket) sockets.add(res.socket);
      const step = count++;
      if (step < 2) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.flushHeaders();
        return;
      }
      res.writeHead(403, { "Content-Type": "application/json", "Content-Length": "5000" });
      res.flushHeaders();
    });
    const upstreamPort = await listenOnLoopback(upstream);

    const engine = await makeEngine({
      ask: async () => ({ status: "completed", text: "(pass)" }),
      load: async () => [],
      save: async () => {},
    });
    const server = makeServer({
      dist,
      upstream: { host: "127.0.0.1", port: upstreamPort },
      hosts: DEFAULT_HOSTS,
      engine,
    });
    const port = await listenOnLoopback(server);

    try {
      const headers = {
        host: "localhost:3774",
        origin: "http://localhost:3774",
        "content-type": "application/json",
      };
      for (const req of [
        { label: "500 POST /room-api", method: "POST", path: "/room-api", body: VALID_ROOM_BODY },
        { label: "500 GET /room-api/events", method: "GET", path: "/room-api/events" },
        { label: "403 POST /room-api", method: "POST", path: "/room-api", body: VALID_ROOM_BODY },
      ]) {
        const started = Date.now();
        const res = await requestHttp(port, {
          path: req.path,
          method: req.method,
          headers,
          body: req.body,
        });
        assert.equal(res.status, 401, req.label);
        assert.ok(Date.now() - started < 1_000, `${req.label} waited too long`);
      }
    } finally {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
      await closeServer(upstream);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("accepts a 200 /api/auth/session body of exactly 100,000 bytes and refuses large or endless oversized streams", async () => {
    const paddedSession = (bytes: number) => {
      const base = JSON.stringify({
        authenticated: true,
        scopes: ["orchestration:operate"],
        pad: "",
      });
      return JSON.stringify({
        authenticated: true,
        scopes: ["orchestration:operate"],
        pad: "a".repeat(bytes - base.length),
      });
    };

    const fx = await startFixture();
    const headers = {
      host: "localhost:3774",
      origin: "http://localhost:3774",
      "content-type": "application/json",
    };

    const exact = paddedSession(100_000);
    assert.equal(Buffer.byteLength(exact, "utf8"), 100_000);
    fx.setAuth(() => ({ status: 200, body: exact }));
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api", method: "POST", headers, body: VALID_ROOM_BODY }))
        .status,
      201,
    );

    const large = paddedSession(250_000);
    fx.setAuth(() => ({ status: 200, body: large }));
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api", method: "POST", headers, body: VALID_ROOM_BODY }))
        .status,
      401,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api/events", method: "GET", headers })).status,
      401,
    );

    const dir = await mkdtemp(join(tmpdir(), "captains-auth-stream-"));
    const dist = join(dir, "dist");
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, "index.html"), "<html>app</html>", "utf8");

    const sockets = new Set<import("node:net").Socket>();
    const streamUpstream = createServer((_req, res) => {
      if (res.socket) sockets.add(res.socket);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"authenticated":true,"scopes":["orchestration:operate"],"pad":"');
      res.write("a".repeat(150_000));
    });
    const upstreamPort = await listenOnLoopback(streamUpstream);

    const engine = await makeEngine({
      ask: async () => ({ status: "completed", text: "(pass)" }),
      load: async () => [],
      save: async () => {},
    });
    const streamServer = makeServer({
      dist,
      upstream: { host: "127.0.0.1", port: upstreamPort },
      hosts: DEFAULT_HOSTS,
      engine,
    });
    const streamPort = await listenOnLoopback(streamServer);

    try {
      const started = Date.now();
      const res = await requestHttp(streamPort, {
        path: "/room-api",
        method: "POST",
        headers,
        body: VALID_ROOM_BODY,
      });
      assert.equal(res.status, 401);
      assert.ok(Date.now() - started < 1_000, "oversized endless auth stream waited too long");
    } finally {
      for (const socket of sockets) socket.destroy();
      await closeServer(streamServer);
      await closeServer(streamUpstream);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a complete 200 /api/auth/session body of 100,001 ASCII bytes with 401", async () => {
    const base = JSON.stringify({
      authenticated: true,
      scopes: ["orchestration:operate"],
      pad: "",
    });
    const body = JSON.stringify({
      authenticated: true,
      scopes: ["orchestration:operate"],
      pad: "a".repeat(100_001 - base.length),
    });
    assert.equal(Buffer.byteLength(body, "utf8"), 100_001);

    const fx = await startFixture();
    fx.setAuth(() => ({ status: 200, body }));
    const headers = {
      host: "localhost:3774",
      origin: "http://localhost:3774",
      "content-type": "application/json",
    };
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api", method: "POST", headers, body: VALID_ROOM_BODY }))
        .status,
      401,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api/events", method: "GET", headers })).status,
      401,
    );
  });

  it("refuses a 200 /api/auth/session body over 100,000 UTF-8 bytes even under 100,000 characters", async () => {
    const body = JSON.stringify({
      authenticated: true,
      scopes: ["orchestration:operate"],
      pad: "あ".repeat(50_000),
    });
    assert.ok(body.length <= 100_000);
    assert.ok(Buffer.byteLength(body, "utf8") > 100_000);

    const fx = await startFixture();
    fx.setAuth(() => ({ status: 200, body }));
    const res = await requestHttp(fx.port, {
      path: "/room-api",
      method: "POST",
      headers: {
        host: "localhost:3774",
        origin: "http://localhost:3774",
        "content-type": "application/json",
      },
      body: VALID_ROOM_BODY,
    });
    assert.equal(res.status, 401);
  });
});

describe("origin enforcement", () => {
  it("rejects mutations with missing, null, mismatched, or invalid Origin", async () => {
    const fx = await startFixture();
    const id = await fx.createRoom();
    const mutations = [
      { method: "POST", path: "/room-api", body: VALID_ROOM_BODY },
      { method: "POST", path: `/room-api/${id}/messages`, body: JSON.stringify({ text: "hi" }) },
      { method: "POST", path: `/room-api/${id}/stop` },
      { method: "DELETE", path: `/room-api/${id}` },
    ];
    const badOrigins: Array<string | undefined> = [
      undefined,
      "null",
      "http://evil.example",
      "http://localhost:9999",
      "http://localhost:3774.evil.example",
      "ws://localhost:3774",
      "ftp://localhost:3774",
      "not-a-url",
    ];
    for (const mutation of mutations) {
      for (const origin of badOrigins) {
        const headers: Record<string, string> = { host: "localhost:3774" };
        if (origin !== undefined) headers.origin = origin;
        const res = await requestHttp(fx.port, { ...mutation, headers });
        assert.equal(res.status, 403, `${mutation.method} ${mutation.path} origin=${origin}`);
      }
    }
  });

  it("accepts matching Origin with mixed-case known Host", async () => {
    const fx = await startFixture();
    const res = await requestHttp(fx.port, {
      path: "/room-api",
      method: "POST",
      headers: {
        host: "LOCALHOST:3774",
        origin: "http://LOCALHOST:3774",
        "content-type": "application/json",
      },
      body: VALID_ROOM_BODY,
    });
    assert.equal(res.status, 201);
  });
});

describe("room API bodies, routes, and event stream", () => {
  it("enforces the 100,000 byte body limit and validates JSON", async () => {
    const fx = await startFixture();
    const id = await fx.createRoom();
    const headers = {
      host: "localhost:3774",
      origin: "http://localhost:3774",
      "content-type": "application/json",
    };

    const exact = VALID_ROOM_BODY + " ".repeat(100_000 - Buffer.byteLength(VALID_ROOM_BODY));
    assert.equal(Buffer.byteLength(exact), 100_000);
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api", method: "POST", headers, body: exact }))
        .status,
      201,
    );

    const tooLargeCreate = VALID_ROOM_BODY + " ".repeat(100_001 - Buffer.byteLength(VALID_ROOM_BODY));
    assert.equal(
      (
        await requestHttp(fx.port, {
          path: "/room-api",
          method: "POST",
          headers,
          body: tooLargeCreate,
        })
      ).status,
      413,
    );

    const tooLargePost = JSON.stringify({ text: "a".repeat(100_001) });
    assert.equal(
      (
        await requestHttp(fx.port, {
          path: `/room-api/${id}/messages`,
          method: "POST",
          headers,
          body: tooLargePost,
        })
      ).status,
      413,
    );

    for (const invalidBody of ["{bad", JSON.stringify("hello"), "null"]) {
      assert.equal(
        (
          await requestHttp(fx.port, {
            path: "/room-api",
            method: "POST",
            headers,
            body: invalidBody,
          })
        ).status,
        400,
      );
    }
  });

  it("handles create, post, stop, delete, and error statuses", async () => {
    const fx = await startFixture();
    const headers = {
      host: "localhost:3774",
      origin: "http://localhost:3774",
      "content-type": "application/json",
    };
    const id = await fx.createRoom();

    assert.equal(
      (
        await requestHttp(fx.port, {
          path: `/room-api/${id}/messages`,
          method: "POST",
          headers,
          body: JSON.stringify({ text: "hello room" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: `/room-api/${id}/stop`, method: "POST", headers }))
        .status,
      200,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: `/room-api/${id}`, method: "DELETE", headers })).status,
      200,
    );
    assert.equal(
      (
        await requestHttp(fx.port, {
          path: "/room-api",
          method: "POST",
          headers,
          body: JSON.stringify({ name: "", members: [] }),
        })
      ).status,
      400,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api/unknown/stop", method: "POST", headers }))
        .status,
      404,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api/unknown", method: "GET", headers })).status,
      404,
    );
  });

  it("returns 404 for /room-api/ and paths with extra segments for a signed-in same-page caller", async () => {
    const fx = await startFixture();
    const headers = {
      host: "localhost:3774",
      origin: "http://localhost:3774",
      "content-type": "application/json",
    };
    const id = await fx.createRoom();
    const extraRoutes = [
      { method: "GET", path: "/room-api/events/extra" },
      { method: "POST", path: `/room-api/${id}/messages/extra`, body: JSON.stringify({ text: "hi" }) },
      { method: "POST", path: `/room-api/${id}/stop/extra` },
      { method: "GET", path: "/room-api/" },
      { method: "POST", path: "/room-api/", body: VALID_ROOM_BODY },
      { method: "DELETE", path: `/room-api/${id}/extra` },
      { method: "GET", path: "/room-api/events/" },
      { method: "POST", path: `/room-api/${id}/messages/`, body: JSON.stringify({ text: "hi" }) },
    ];
    for (const route of extraRoutes) {
      const res = await requestHttp(fx.port, { ...route, headers });
      assert.equal(res.status, 404, `${route.method} ${route.path}`);
    }
  });

  it("streams initial state and updates on /room-api/events and removes listener on disconnect", async () => {
    const fx = await startFixture();
    const events: Array<{ rooms: Array<{ id: string }> }> = [];

    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: fx.port,
          path: "/room-api/events",
          headers: { host: "localhost:3774" },
        },
        (res) => {
          try {
            assert.equal(res.statusCode, 200);
            assert.equal(res.headers["content-type"], "text/event-stream");
            assert.equal(res.headers["cache-control"], "no-store");
          } catch (error) {
            req.destroy();
            return reject(error);
          }
          res.setEncoding("utf8");
          let buffer = "";
          let triggeredCreate = false;
          res.on("data", (chunk: string) => {
            buffer += chunk;
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              if (!frame.startsWith("data: ")) continue;
              events.push(JSON.parse(frame.slice("data: ".length)) as { rooms: Array<{ id: string }> });
            }
            if (!triggeredCreate && events.length >= 1) {
              triggeredCreate = true;
              assert.equal(fx.getActiveListeners(), 1);
              void fx.createRoom().catch(reject);
            }
            if (events.length >= 2) {
              req.destroy();
              resolve();
            }
          });
        },
      );
      req.on("error", () => {});
      req.end();
    });

    assert.equal(events[0]?.rooms.length, 0);
    assert.equal(events[1]?.rooms.length, 1);

    const deadline = Date.now() + 200;
    while (fx.getActiveListeners() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(fx.getActiveListeners(), 0);
  });

  it("does not leak an event stream listener if the client disconnects during session auth", async () => {
    const fx = await startFixture();
    let resolveAuthStarted!: () => void;
    const authStarted = new Promise<void>((resolve) => {
      resolveAuthStarted = resolve;
    });
    let releaseAuth!: () => void;
    const authGate = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    });

    fx.setAuth(async () => {
      resolveAuthStarted();
      await authGate;
      return {
        status: 200,
        body: JSON.stringify({ authenticated: true, scopes: ["orchestration:operate"] }),
      };
    });

    const req = httpRequest({
      host: "127.0.0.1",
      port: fx.port,
      path: "/room-api/events",
      headers: { host: "localhost:3774" },
    });
    req.on("error", () => {});
    req.end();

    await authStarted;
    req.destroy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    releaseAuth();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(fx.getActiveListeners(), 0);
  });
});

describe("static files and path escapes", () => {
  it("serves assets with headers, supports HEAD, falls back to index.html for pages, and returns 404/405/400", async () => {
    const fx = await startFixture();

    const asset = await requestHttp(fx.port, {
      path: "/assets/app.js",
      headers: { host: "localhost:3774" },
    });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(asset.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(asset.headers["x-content-type-options"], "nosniff");
    assert.equal(asset.body, "console.log('ok');");

    const head = await requestHttp(fx.port, {
      path: "/assets/app.js",
      method: "HEAD",
      headers: { host: "localhost:3774" },
    });
    assert.equal(head.status, 200);
    assert.equal(head.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(head.body, "");

    for (const pagePath of ["/", "/rooms/abc-123"]) {
      const page = await requestHttp(fx.port, {
        path: pagePath,
        headers: { host: "localhost:3774" },
      });
      assert.equal(page.status, 200);
      assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
      assert.equal(page.headers["cache-control"], "no-cache");
      assert.equal(page.headers["x-frame-options"], "DENY");
      assert.equal(page.headers["content-security-policy"], "frame-ancestors 'none'");
      assert.equal(page.body, "<html>app</html>");
    }

    assert.equal(
      (await requestHttp(fx.port, { path: "/assets/missing.js", headers: { host: "localhost:3774" } }))
        .status,
      404,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/unknown.css", headers: { host: "localhost:3774" } }))
        .status,
      404,
    );
    assert.equal(
      (
        await requestHttp(fx.port, {
          path: "/index.html",
          method: "POST",
          headers: { host: "localhost:3774" },
        })
      ).status,
      405,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "/%c0%af", headers: { host: "localhost:3774" } }))
        .status,
      400,
    );
  });

  it("blocks lexical path traversal and sibling directory prefix escapes", async () => {
    const fx = await startFixture();

    const rawEscape = await rawHttp(
      fx.port,
      "GET /../secret.txt HTTP/1.1\r\nHost: localhost:3774\r\nConnection: close\r\n\r\n",
    );
    assert.match(rawEscape, /^HTTP\/1\.1 404\b/);
    assert.equal(rawEscape.includes("TOP_SECRET"), false);

    for (const path of [
      "/%2e%2e/secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/%2e%2e/dist-secret/secret.txt",
      "/index.html%00.js",
    ]) {
      const res = await requestHttp(fx.port, { path, headers: { host: "localhost:3774" } });
      assert.equal(res.status, 404, path);
      assert.equal(res.body.includes("SECRET"), false, path);
    }

    const noExt = await requestHttp(fx.port, {
      path: "/%2e%2e/secret",
      headers: { host: "localhost:3774" },
    });
    assert.equal(noExt.status, 200);
    assert.equal(noExt.body, "<html>app</html>");
  });

  it("refuses symlinks inside dist that point outside dist", async () => {
    const fx = await startFixture({ withSymlinks: true });

    for (const path of ["/escape.txt", "/linked-dir/secret.txt"]) {
      const res = await requestHttp(fx.port, { path, headers: { host: "localhost:3774" } });
      assert.equal(res.status, 404, `symlink path ${path} must not escape dist`);
      assert.equal(res.body.includes("TOP_SECRET"), false, `symlink path ${path} leaked file`);
    }

    const noExt = await requestHttp(fx.port, {
      path: "/escape-no-ext",
      headers: { host: "localhost:3774" },
    });
    assert.equal(noExt.status, 200);
    assert.equal(noExt.body, "<html>app</html>");
    assert.equal(noExt.body.includes("TOP_SECRET_NO_EXT"), false);
  });
});

describe("upstream proxying and WebSocket upgrades", () => {
  it("proxies T3 paths with Host unchanged and does not proxy lookalike prefixes", async () => {
    const fx = await startFixture();

    for (const path of [
      "/api/threads?limit=5",
      "/oauth/callback",
      "/.well-known/openid-configuration",
      "/mcp/v1",
    ]) {
      const res = await requestHttp(fx.port, {
        path,
        method: path === "/mcp/v1" ? "POST" : "GET",
        headers: { host: "captains.example", "content-type": "application/json" },
        body: path === "/mcp/v1" ? '{"ping":true}' : undefined,
      });
      assert.equal(res.status, 200, path);
      const echo = JSON.parse(res.body) as { url: string; host: string; body: string };
      assert.equal(echo.url, path);
      assert.equal(echo.host, "captains.example");
      if (path === "/mcp/v1") assert.equal(echo.body, '{"ping":true}');
    }

    fx.captured.length = 0;
    for (const nonProxied of ["/api2", "/mcp-extra"]) {
      const res = await requestHttp(fx.port, {
        path: nonProxied,
        headers: { host: "captains.example" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body, "<html>app</html>");
    }
    assert.equal(fx.captured.length, 0);
  });

  it("returns 502 on proxied paths and 401 on room routes when upstream is down", async () => {
    const fx = await startFixture({ upstreamDown: true });

    for (const path of ["/api/threads", "/mcp/v1"]) {
      const res = await requestHttp(fx.port, {
        path,
        headers: { host: "localhost:3774" },
      });
      assert.equal(res.status, 502, path);
    }
    assert.equal(
      (await requestHttp(fx.port, { path: "/room-api/events", headers: { host: "localhost:3774" } }))
        .status,
      401,
    );
    assert.equal(
      (
        await requestHttp(fx.port, {
          path: "/room-api",
          method: "POST",
          headers: { host: "localhost:3774", origin: "http://localhost:3774" },
          body: VALID_ROOM_BODY,
        })
      ).status,
      401,
    );
  });

  it("tunnels WebSocket upgrades on proxied paths with unchanged Host and pipelined head bytes", async () => {
    const fx = await startFixture();

    const received = await new Promise<string>((resolve, reject) => {
      const socket = netConnect(fx.port, "127.0.0.1", () => {
        socket.write(
          "GET /ws?token=abc HTTP/1.1\r\n" +
            "Host: captains.example\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n" +
            "HEAD_BYTES",
        );
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        data += chunk;
        if (data.includes("HEAD_BYTES") && !data.includes("PING")) {
          socket.write("PING");
        }
        if (data.includes("PING")) {
          socket.end();
          resolve(data);
        }
      });
      socket.on("error", reject);
    });

    assert.match(received, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
    assert.ok(received.includes("HEAD_BYTES"));
    assert.ok(received.includes("PING"));
    assert.equal(fx.upgrades.length, 1);
    assert.equal(fx.upgrades[0]?.url, "/ws?token=abc");
    assert.equal(fx.upgrades[0]?.headers.host, "captains.example");
  });

  it("drops unauthorized or non-proxied upgrades and handles upstream down cleanly", async () => {
    const fx = await startFixture();

    const rejected = [
      { host: "evil.example", path: "/ws" },
      { host: "captains.example", path: "/room-api/events" },
      { host: "captains.example", path: "/ws2" },
    ];
    for (const item of rejected) {
      const reply = await rawHttp(
        fx.port,
        `GET ${item.path} HTTP/1.1\r\n` +
          `Host: ${item.host}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n\r\n",
      );
      assert.equal(reply, "", `${item.host} ${item.path}`);
    }
    assert.equal(fx.upgrades.length, 0);

    const downFx = await startFixture({ upstreamDown: true });
    const downReply = await rawHttp(
      downFx.port,
      "GET /ws HTTP/1.1\r\n" +
        "Host: captains.example\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n\r\n",
    );
    assert.equal(downReply, "");
  });

  it("closes sockets on malformed WebSocket upgrade URLs and keeps serving", async () => {
    const fx = await startFixture();

    for (const target of ["//", "/%E0%A4%A", "/ws/%E0%A4%A"]) {
      const reply = await rawHttp(
        fx.port,
        `GET ${target} HTTP/1.1\r\n` +
          "Host: captains.example\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n\r\n",
      );
      assert.equal(reply, "", `malformed upgrade target ${target}`);
    }
    assert.equal(fx.upgrades.length, 0);

    assert.equal(
      (await requestHttp(fx.port, { path: "/", headers: { host: "captains.example" } })).status,
      200,
    );
    assert.equal(
      (await requestHttp(fx.port, { path: "//", headers: { host: "captains.example" } })).status,
      400,
    );

    const validUpgrade = await new Promise<string>((resolve, reject) => {
      const socket = netConnect(fx.port, "127.0.0.1", () => {
        socket.write(
          "GET /ws HTTP/1.1\r\n" +
            "Host: captains.example\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n" +
            "OK",
        );
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        data += chunk;
        if (data.includes("OK")) {
          socket.end();
          resolve(data);
        }
      });
      socket.on("error", reject);
    });
    assert.match(validUpgrade, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
    assert.equal(fx.upgrades.length, 1);
  });
});
