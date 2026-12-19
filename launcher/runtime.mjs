import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import {
  FRONTEND_INPUT_PATHS,
  PORT_SCAN_LIMIT,
  SERVER_INPUT_PATHS,
  buildBrowserCommand,
  buildNpmCommand,
  formatHealthUrl,
  resolvePortCandidate,
} from "./core.mjs";

const REQUIRED_DEPENDENCY_PATHS = [
  "node_modules",
  "node_modules/vite/package.json",
  "node_modules/ws/package.json",
];

const MAX_HTTP_BODY_BYTES = 64 * 1024;

/**
 * 读取单个文件的 mtimeMs；不存在或不可访问时返回 null。
 * @param {string} filePath
 * @returns {number | null}
 */
export function getFileMtimeMs(filePath) {
  try {
    const stats = statSync(filePath);
    return stats.isFile() ? stats.mtimeMs : null;
  } catch {
    return null;
  }
}

function scanLatestMtime(targetPath, currentLatest, visitedDirs) {
  let stats;
  try {
    stats = statSync(targetPath);
  } catch {
    return currentLatest;
  }

  if (stats.isFile()) {
    return currentLatest === null || stats.mtimeMs > currentLatest
      ? stats.mtimeMs
      : currentLatest;
  }

  if (stats.isDirectory()) {
    let realDir;
    try {
      realDir = realpathSync(targetPath);
    } catch {
      return currentLatest;
    }
    if (visitedDirs.has(realDir)) {
      return currentLatest;
    }
    visitedDirs.add(realDir);

    let entries;
    try {
      entries = readdirSync(targetPath, { withFileTypes: true });
    } catch {
      return currentLatest;
    }
    let latest = currentLatest;
    for (const entry of entries) {
      const childPath = path.join(targetPath, entry.name);
      if (entry.isDirectory()) {
        latest = scanLatestMtime(childPath, latest, visitedDirs);
      } else if (entry.isFile()) {
        const mtime = getFileMtimeMs(childPath);
        if (mtime !== null && (latest === null || mtime > latest)) {
          latest = mtime;
        }
      } else {
        latest = scanLatestMtime(childPath, latest, visitedDirs);
      }
    }
    return latest;
  }

  return currentLatest;
}

/**
 * 递归扫描多个相对路径（文件或目录），返回最大 mtimeMs；均不存在时返回 null。
 * @param {string} projectRoot
 * @param {readonly string[]} relativePaths
 * @returns {number | null}
 */
export function getLatestMtimeMs(projectRoot, relativePaths) {
  let latest = null;
  const visitedDirs = new Set();
  for (const relPath of relativePaths) {
    latest = scanLatestMtime(path.join(projectRoot, relPath), latest, visitedDirs);
  }
  return latest;
}

/**
 * 采集前端与服务端构建产物及源文件的时间戳快照。
 * @param {string} projectRoot
 */
export function collectBuildSnapshot(projectRoot) {
  return {
    frontendArtifactMtimeMs: getFileMtimeMs(path.join(projectRoot, "dist", "index.html")),
    frontendLatestInputMtimeMs: getLatestMtimeMs(projectRoot, FRONTEND_INPUT_PATHS),
    serverArtifactMtimeMs: getFileMtimeMs(path.join(projectRoot, "dist-server", "index.mjs")),
    serverLatestInputMtimeMs: getLatestMtimeMs(projectRoot, SERVER_INPUT_PATHS),
  };
}

/**
 * 检查运行所需依赖是否已安装。
 * @param {string} projectRoot
 */
export function checkDependencies(projectRoot) {
  const missing = REQUIRED_DEPENDENCY_PATHS.filter(
    (relPath) => !existsSync(path.join(projectRoot, relPath)),
  );
  return {
    ok: missing.length === 0,
    missing,
  };
}

function tryListenOnHost(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();

    const finish = (free) => {
      server.removeAllListeners();
      resolve(free);
    };

    server.once("error", () => {
      finish(false);
    });

    server.once("listening", () => {
      server.close(() => {
        finish(true);
      });
    });

    server.listen({ port, host, exclusive: true });
  });
}

/**
 * 依次在 0.0.0.0 和 127.0.0.1 上短暂监听以探测端口是否空闲。
 * @param {number} port
 * @returns {Promise<boolean>}
 */
export async function isPortFree(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  const anyHostFree = await tryListenOnHost(port, "0.0.0.0");
  if (!anyHostFree) return false;
  return tryListenOnHost(port, "127.0.0.1");
}

function httpGet(url, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let req;
    const effectiveTimeout = Math.max(100, timeoutMs);

    const timer = setTimeout(() => {
      if (req) req.destroy();
      done({ ok: false, statusCode: 0, body: "" });
    }, effectiveTimeout);

    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    try {
      req = http.get(url, { agent: false }, (res) => {
        const chunks = [];
        let totalBytes = 0;

        res.on("data", (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > MAX_HTTP_BODY_BYTES) {
            req.destroy();
            done({ ok: false, statusCode: 0, body: "" });
            return;
          }
          chunks.push(buf);
        });
        res.on("end", () => {
          done({
            ok: true,
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", () => {
          done({ ok: false, statusCode: 0, body: "" });
        });
      });
    } catch {
      done({ ok: false, statusCode: 0, body: "" });
      return;
    }

    req.on("error", () => {
      done({ ok: false, statusCode: 0, body: "" });
    });
  });
}

function isHealthOkResponse(response) {
  if (!response.ok || response.statusCode !== 200) return false;
  try {
    const parsed = JSON.parse(response.body);
    return parsed !== null && typeof parsed === "object" && parsed.ok === true;
  } catch {
    return false;
  }
}

/**
 * 探测指定端口是否已有本游戏服务端在运行（GET /health 返回 200 且 { ok: true }）。
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export async function probeSnookerHealth(port, timeoutMs = 1500) {
  const response = await httpGet(formatHealthUrl(port), timeoutMs);
  return isHealthOkResponse(response);
}

/**
 * 查找可用端口，并在首选端口被占用时探测是否为本游戏服务。
 * @param {{
 *   preferredPort: number,
 *   isExplicit: boolean,
 *   maxScan?: number,
 * }} options
 */
export async function findAvailablePort({
  preferredPort,
  isExplicit,
  maxScan = PORT_SCAN_LIMIT,
}) {
  const result = await resolvePortCandidate({
    preferredPort,
    isExplicit,
    probePortFree: isPortFree,
    maxScan,
  });

  if (!result.ok) {
    const existingGameServer =
      result.conflictPort !== undefined
        ? await probeSnookerHealth(result.conflictPort)
        : false;
    return {
      ...result,
      existingGameServer,
    };
  }

  if (result.shifted) {
    const existingGameServer = await probeSnookerHealth(preferredPort);
    return {
      ...result,
      existingGameServer,
    };
  }

  return {
    ...result,
    existingGameServer: false,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询服务就绪状态；若子进程提前退出则立即快速失败。
 * @param {{
 *   url: string,
 *   expectHealthJson?: boolean,
 *   isChildAlive?: () => boolean,
 *   intervalMs?: number,
 *   timeoutMs?: number,
 * }} options
 */
export async function waitForReady({
  url,
  expectHealthJson = false,
  isChildAlive = () => true,
  intervalMs = 200,
  timeoutMs = 30000,
}) {
  const deadline = Date.now() + timeoutMs;

  while (true) {
    if (!isChildAlive()) {
      return {
        ok: false,
        reason: "exited",
        error: "服务进程在就绪前已退出，请查看上方日志。",
      };
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return {
        ok: false,
        reason: "timeout",
        error: `等待服务就绪超时 (${Math.round(timeoutMs / 1000)} 秒): ${url}`,
      };
    }

    const response = await httpGet(url, Math.min(2000, remainingMs));
    if (!isChildAlive()) {
      return {
        ok: false,
        reason: "exited",
        error: "服务进程在就绪前已退出，请查看上方日志。",
      };
    }

    const ready = expectHealthJson
      ? isHealthOkResponse(response)
      : response.ok && response.statusCode === 200;

    if (ready) {
      return { ok: true };
    }

    const waitMs = Math.min(intervalMs, Math.max(0, deadline - Date.now()));
    if (waitMs <= 0) {
      return {
        ok: false,
        reason: "timeout",
        error: `等待服务就绪超时 (${Math.round(timeoutMs / 1000)} 秒): ${url}`,
      };
    }
    await sleep(waitMs);
  }
}

/**
 * 在项目根目录执行 npm 命令，透传标准输入输出并转发终止信号。
 * @param {string} projectRoot
 * @param {readonly string[]} args
 * @returns {Promise<{ code: number, signal: NodeJS.Signals | null }>}
 */
export function runNpmCommand(projectRoot, args) {
  const spec = buildNpmCommand(args);
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(spec.command, spec.args, {
      cwd: projectRoot,
      stdio: "inherit",
    });

    const forwardSignal = (signal) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === "win32" && child.pid) {
        try {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
            windowsHide: true,
            stdio: "ignore",
          });
          killer.once("error", () => {
            try {
              child.kill();
            } catch {
              // ignore
            }
          });
          killer.unref();
          return;
        } catch {
          // fall through
        }
      }
      try {
        child.kill(signal);
      } catch {
        // ignore
      }
    };

    const onSigint = () => forwardSignal("SIGINT");
    const onSigterm = () => forwardSignal("SIGTERM");

    const cleanup = () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);

    child.once("error", (err) => {
      console.error(`[错误] 无法执行 npm 命令：${err.message}`);
      finish({ code: 1, signal: null });
    });

    child.once("close", (code, signal) => {
      finish({ code: code ?? (signal ? 1 : 0), signal });
    });
  });
}

/**
 * 启动已构建的 2D 斯诺克服务端。
 * @param {string} projectRoot
 * @param {number} port
 */
export function spawnGameServer(projectRoot, port) {
  const entry = path.join(projectRoot, "dist-server", "index.mjs");
  return spawn(process.execPath, [entry], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: String(port),
    },
    stdio: "inherit",
  });
}

/**
 * 启动 Vite 开发服务，优先直接调用 node_modules/vite/bin/vite.js。
 * @param {string} projectRoot
 * @param {number} port
 */
export function spawnViteDev(projectRoot, port) {
  const viteBin = path.join(projectRoot, "node_modules", "vite", "bin", "vite.js");
  if (existsSync(viteBin)) {
    return spawn(process.execPath, [viteBin, "--port", String(port), "--strictPort"], {
      cwd: projectRoot,
      stdio: "inherit",
    });
  }
  const spec = buildNpmCommand(["run", "dev", "--", "--port", String(port), "--strictPort"]);
  return spawn(spec.command, spec.args, {
    cwd: projectRoot,
    stdio: "inherit",
  });
}

/**
 * 在系统默认浏览器中打开指定地址；失败时仅输出中文提示不抛出异常。
 * @param {string} url
 * @returns {boolean}
 */
export function openBrowser(url) {
  let spec;
  try {
    spec = buildBrowserCommand(url);
  } catch (err) {
    console.warn(`[提示] 未自动打开浏览器：${err instanceof Error ? err.message : String(err)}`);
    return false;
  }

  try {
    const child = spawn(spec.command, spec.args, {
      windowsHide: process.platform === "win32",
      detached: true,
      stdio: "ignore",
    });
    child.once("error", () => {
      console.warn(`[提示] 自动打开浏览器失败，请手动访问：${url}`);
    });
    child.once("exit", (code) => {
      if (code !== null && code !== 0) {
        console.warn(`[提示] 自动打开浏览器返回异常退出码 (${code})，请手动访问：${url}`);
      }
    });
    child.unref();
    return true;
  } catch {
    console.warn(`[提示] 自动打开浏览器失败，请手动访问：${url}`);
    return false;
  }
}
