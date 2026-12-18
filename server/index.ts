import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { isLoopbackHost, type ServerToClientMessage } from "../src/shared/protocol";
import { type ClientConnection, createRoomManager, type RoomManager } from "./roomManager";

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = "0.0.0.0";
const MAX_WS_PAYLOAD_BYTES = 32 * 1024;
const PRUNE_INTERVAL_MS = 30_000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wav": "audio/wav",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

export interface SnookerServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly staticDir?: string;
  readonly maxRooms?: number;
  readonly disconnectGraceMs?: number;
  readonly generateSeed?: () => number;
}

export interface SnookerServerInstance {
  start(): Promise<number>;
  stop(): Promise<void>;
  getPort(): number;
  getLanUrls(): string[];
  readonly roomManager: RoomManager;
}

export function listLocalLanIpv4Addresses(ifaces = networkInterfaces()): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      // Local proxies may use the RFC 2544 range for a virtual adapter.
      if (entry.family === "IPv4" && !entry.internal && !/^198\.(18|19)\./.test(entry.address)) {
        addresses.push(entry.address);
      }
    }
  }
  return [...new Set(addresses)];
}

function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  staticDir: string | undefined,
): void {
  const urlPath = (req.url ?? "/").split("?")[0];

  if (urlPath === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (!staticDir || !existsSync(staticDir)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Static build not found. Run `npm run build` first.");
    return;
  }

  let decodedUrlPath = "/";
  try {
    decodedUrlPath = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  if (decodedUrlPath.includes("\0") || decodedUrlPath.includes("\\")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  const normalizedRel = path.posix.normalize(decodedUrlPath === "/" ? "/index.html" : decodedUrlPath);
  if (normalizedRel.startsWith("..") || normalizedRel.includes("/../")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  const rootResolved = path.resolve(staticDir);
  const rootPrefix = rootResolved.endsWith(path.sep) ? rootResolved : `${rootResolved}${path.sep}`;
  let targetPath = path.resolve(rootResolved, `.${normalizedRel}`);

  if (targetPath !== rootResolved && !targetPath.startsWith(rootPrefix)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
    targetPath = path.join(rootResolved, "index.html");
  }

  if (!existsSync(targetPath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const isHashedAsset = normalizedRel.startsWith("/assets/");
  const isAudioAsset = normalizedRel.startsWith("/audio/");
  const cacheControl =
    ext === ".html"
      ? "no-cache"
      : isHashedAsset
        ? "public, max-age=31536000, immutable"
        : isAudioAsset
          ? "public, max-age=86400"
          : "public, max-age=3600";

  try {
    const content = readFileSync(targetPath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
    });
    res.end(content);
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Internal Server Error");
  }
}

export function createSnookerServer(options: SnookerServerOptions = {}): SnookerServerInstance {
  const listenHost = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  const staticDir = options.staticDir;

  const roomManager = createRoomManager({
    maxRooms: options.maxRooms,
    disconnectGraceMs: options.disconnectGraceMs,
    generateSeed: options.generateSeed,
  });

  const httpServer = http.createServer((req, res) => {
    serveStaticFile(req, res, staticDir);
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  let nextConnId = 1;
  let boundPort = requestedPort;
  let pruneTimer: NodeJS.Timeout | null = null;

  wss.on("connection", (ws: WebSocket, request: http.IncomingMessage) => {
    const connId = `c_${nextConnId++}`;
    const peerHost = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const origin = request.headers.origin;
    const canShareLanHosts =
      !isLoopbackHost(listenHost) && isLoopbackHost(peerHost) &&
      origin !== undefined && URL.canParse(origin) && isLoopbackHost(new URL(origin).hostname);
    const conn: ClientConnection = {
      id: connId,
      send(message: ServerToClientMessage): void {
        if (ws.readyState === WebSocket.OPEN) {
          const payload = canShareLanHosts && message.type === "room_joined" && message.room.status === "waiting"
            ? { ...message, lanInviteHosts: listLocalLanIpv4Addresses() }
            : message;
          ws.send(JSON.stringify(payload));
        }
      },
    };

    ws.on("message", (data) => {
      try {
        const text = typeof data === "string" ? data : data.toString("utf-8");
        const parsed: unknown = JSON.parse(text);
        roomManager.handleMessage(conn, parsed);
      } catch {
        conn.send({ type: "error", code: "BAD_JSON", message: "无法解析 JSON 消息" });
      }
    });

    ws.on("close", () => {
      roomManager.handleDisconnect(connId);
    });

    ws.on("error", () => {
      roomManager.handleDisconnect(connId);
    });
  });

  return {
    roomManager,
    getPort(): number {
      return boundPort;
    },
    getLanUrls(): string[] {
      return listLocalLanIpv4Addresses().map((ip) => `http://${ip}:${boundPort}`);
    },
    start(): Promise<number> {
      return new Promise((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(requestedPort, listenHost, () => {
          httpServer.off("error", reject);
          const addr = httpServer.address();
          if (addr && typeof addr === "object") {
            boundPort = addr.port;
          }
          pruneTimer = setInterval(() => {
            roomManager.pruneExpiredRooms();
          }, PRUNE_INTERVAL_MS);
          pruneTimer.unref();
          resolve(boundPort);
        });
      });
    },
    stop(): Promise<void> {
      if (pruneTimer) {
        clearInterval(pruneTimer);
        pruneTimer = null;
      }
      return new Promise((resolve) => {
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const host = process.env.HOST || DEFAULT_HOST;
  const staticDir = path.resolve(process.cwd(), "dist");
  const server = createSnookerServer({ port, host, staticDir });

  server
    .start()
    .then((actualPort) => {
      const lanUrls = server.getLanUrls();
      console.log("\n========================================================");
      console.log("  2D 硬核斯诺克 · 局域网 / 自建联机服务端已启动");
      console.log("========================================================");
      console.log(`  本机访问：http://localhost:${actualPort}`);
      if (lanUrls.length > 0) {
        console.log("  局域网同 Wi-Fi 设备请访问以下地址：");
        for (const url of lanUrls) {
          console.log(`    -> ${url}`);
        }
      } else {
        console.log("  未检测到局域网 IPv4 地址，请检查网络连接");
      }
      console.log("  提示：Windows 防火墙首次弹窗请勾选「允许专用网络访问」");
      console.log("========================================================\n");
    })
    .catch((err) => {
      console.error("联机服务端启动失败：", err);
      process.exit(1);
    });
}
