import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { connect } from "node:net";
import { extname, join, normalize, sep } from "node:path";

import { type Engine, RoomError } from "./engine.ts";

export interface ServerOptions {
  readonly dist: string;
  /** The T3 Code server on this machine. */
  readonly upstream: { readonly host: string; readonly port: number };
  /** Host names this server answers to, with the port where there is one. */
  readonly hosts: ReadonlySet<string>;
  readonly engine: Engine;
}

/** T3 Code's own list of paths that belong to its server: packages/shared/src/devProxy.ts. */
const PROXIED = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];
const isProxied = (path: string) =>
  PROXIED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const MAX_BODY = 100_000;
const SESSION_CHECK_MS = 10_000;

/** The decoded path of a request, or null when its address cannot be read. */
const pathOf = (url: string | undefined): string | null => {
  try {
    return decodeURIComponent(new URL(url ?? "/", "http://local").pathname);
  } catch {
    return null;
  }
};

export function makeServer({ dist, upstream, hosts, engine }: ServerOptions) {
  const proxy = (req: IncomingMessage, res: ServerResponse) => {
    // Host stays as the browser sent it: T3 Code compares it with Origin.
    const onward = httpRequest(
      { ...upstream, method: req.method, path: req.url, headers: req.headers },
      (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      },
    );
    onward.on("error", () => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(502, { "Content-Type": "text/plain" }).end("T3 Code is not answering.");
    });
    res.on("close", () => onward.destroy());
    req.pipe(onward);
  };

  let root: Promise<string> | undefined;
  /** The file a path names inside the build. Links are followed first, so none leads out of it. */
  const fileIn = async (path: string): Promise<string | null> => {
    const base = await (root ??= realpath(dist));
    const file = await realpath(normalize(join(base, path))).catch(() => null);
    if (file === null || !file.startsWith(base + sep)) return null;
    return (await stat(file).catch(() => null))?.isFile() === true ? file : null;
  };

  const serveFile = async (path: string, res: ServerResponse, head: boolean) => {
    // Paths without a file are pages of the app.
    const found = await fileIn(path);
    if (found === null && extname(path) !== "") return void res.writeHead(404).end();
    const file = found ?? join(dist, "index.html");
    const isPage = extname(file) === ".html";
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Cache-Control": path.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...(isPage
        ? { "Content-Security-Policy": "frame-ancestors 'none'", "X-Frame-Options": "DENY" }
        : {}),
    });
    if (head) return void res.end();
    createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
  };

  /** Asks T3 Code who this is. A room drives agents, so it needs the same right as sending. */
  const mayOperate = (req: IncomingMessage) =>
    new Promise<boolean>((resolve) => {
      const { cookie, authorization, host } = req.headers;
      const asked = httpRequest(
        {
          ...upstream,
          path: "/api/auth/session",
          // The whole answer, not just its next byte.
          signal: AbortSignal.timeout(SESSION_CHECK_MS),
          headers: {
            host,
            ...(cookie ? { cookie } : {}),
            ...(authorization ? { authorization } : {}),
          },
        },
        (reply) => {
          if (reply.statusCode !== 200) {
            asked.destroy();
            return resolve(false);
          }
          const chunks: Buffer[] = [];
          let size = 0;
          reply.on("data", (chunk: Buffer) => {
            size += chunk.length;
            chunks.push(chunk);
            if (size <= MAX_BODY) return;
            // A session is a few hundred bytes. This is something else.
            resolve(false);
            asked.destroy();
          });
          reply.on("error", () => resolve(false));
          reply.on("close", () => resolve(false));
          reply.on("end", () => {
            if (size > MAX_BODY) return;
            try {
              const session = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                authenticated?: boolean;
                scopes?: ReadonlyArray<string>;
                permissions?: ReadonlyArray<string>;
              };
              const rights = [...(session.scopes ?? []), ...(session.permissions ?? [])];
              resolve(session.authenticated === true && rights.includes("orchestration:operate"));
            } catch {
              resolve(false);
            }
          });
        },
      );
      asked.on("error", () => resolve(false)).end();
    });

  const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY) throw new RoomError(413, "That message is too long.");
      chunks.push(chunk);
    }
    try {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof body === "object" && body !== null) return body as Record<string, unknown>;
    } catch {
      // Answered below.
    }
    throw new RoomError(400, "Send JSON.");
  };

  const json = (res: ServerResponse, status: number, body: unknown) =>
    void res
      .writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify(body));

  const text = (value: unknown) => (typeof value === "string" ? value : "");

  const stream = (req: IncomingMessage, res: ServerResponse) => {
    // The client may have left while T3 Code was asked who it is. Nothing would end this then.
    if (req.socket.destroyed) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    const send = () => res.write(`data: ${JSON.stringify({ rooms: engine.list() })}\n\n`);
    send();
    const off = engine.onChange(send);
    const beat = setInterval(() => res.write(": still here\n\n"), 25_000);
    res.on("close", () => {
      off();
      clearInterval(beat);
    });
  };

  /** Another site can make a browser send a change here, but not with this page's Origin. */
  const isOwnPage = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (!origin || !URL.canParse(origin)) return false;
    const { protocol, host } = new URL(origin);
    return /^https?:$/u.test(protocol) && host === req.headers.host?.toLowerCase();
  };

  const rooms = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (!(await mayOperate(req))) throw new RoomError(401, "Sign in to T3 Code first.");
    // "/room-api", "/room-api/<id>" or "/room-api/<id>/<action>", and nothing longer.
    const parts = path.split("/").slice(2);
    const [id, action] = parts;
    if (parts.length > 2 || parts.includes("")) throw new RoomError(404, "Not found.");
    if (req.method === "GET" && id === "events" && !action) return stream(req, res);
    if (!isOwnPage(req)) throw new RoomError(403, "Rooms only take changes from this page.");
    if (req.method === "POST" && !id) {
      const body = await readBody(req);
      const members = (Array.isArray(body.members) ? body.members : []) as ReadonlyArray<
        Record<string, unknown> | null
      >;
      const room = await engine.create({
        name: text(body.name),
        members: members.map((member) => ({
          threadId: text(member?.threadId),
          title: text(member?.title),
          role: text(member?.role),
        })),
      });
      return json(res, 201, { room });
    }
    if (id && req.method === "POST" && action === "messages")
      await engine.post(id, text((await readBody(req)).text));
    else if (id && req.method === "POST" && action === "stop") engine.stop(id);
    else if (id && req.method === "DELETE" && !action) await engine.remove(id);
    else throw new RoomError(404, "Not found.");
    json(res, 200, { ok: true });
  };

  const isKnownHost = (req: IncomingMessage) => hosts.has((req.headers.host ?? "").toLowerCase());

  const server = createServer((req, res) => {
    // Any web page can point its own name at 127.0.0.1. Only answer to ours.
    if (!isKnownHost(req)) return void res.writeHead(421).end();
    const path = pathOf(req.url);
    if (path === null) return void res.writeHead(400).end();
    if (isProxied(path)) return proxy(req, res);
    const work =
      path === "/room-api" || path.startsWith("/room-api/")
        ? rooms(req, res, path)
        : req.method === "GET" || req.method === "HEAD"
          ? serveFile(path, res, req.method === "HEAD")
          : Promise.reject(new RoomError(405, "Not allowed."));
    work.catch((error: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (error instanceof RoomError) return json(res, error.status, { error: error.message });
      console.error(error);
      json(res, 500, { error: "Something went wrong in the room service." });
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const path = pathOf(req.url);
    if (path === null || !isKnownHost(req) || !isProxied(path)) return void socket.destroy();
    const onward = connect(upstream.port, upstream.host, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      onward.write(`${lines.join("\r\n")}\r\n\r\n`);
      onward.write(head);
      socket.pipe(onward).pipe(socket);
    });
    onward.on("error", () => socket.destroy());
    socket.on("error", () => onward.destroy());
    onward.on("close", () => socket.destroy());
    socket.on("close", () => onward.destroy());
  });

  return server;
}
