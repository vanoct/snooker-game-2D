export const DEFAULT_PORTS = Object.freeze({
  quick: 3000,
  rebuild: 3000,
  dev: 5173,
});

export const PORT_SCAN_LIMIT = 20;

export const FRONTEND_INPUT_PATHS = Object.freeze([
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
  "tsconfig.core.json",
  "package.json",
  "package-lock.json",
  "src",
  "public",
]);

export const SERVER_INPUT_PATHS = Object.freeze([
  "server",
  "src/core",
  "src/shared",
  "tsconfig.server.json",
  "package.json",
  "package-lock.json",
]);

const VALID_MODES = new Set(["quick", "rebuild", "dev"]);
const UNSAFE_URL_CHAR_RE = /[&|;"'`$<>\r\n\s%^!()]/;
const DECIMAL_PORT_RE = /^\d+$/;

function parsePortValue(raw, sourceLabel) {
  const text = String(raw ?? "").trim();
  if (!DECIMAL_PORT_RE.test(text)) {
    return {
      ok: false,
      error: `${sourceLabel} 必须是 1 到 65535 之间的整数，当前值为 "${text}"。`,
    };
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    return {
      ok: false,
      error: `${sourceLabel} 必须是 1 到 65535 之间的整数，当前值为 "${text}"。`,
    };
  }
  return { ok: true, port: value };
}

function parseModeValue(raw) {
  const text = String(raw ?? "").trim();
  if (!VALID_MODES.has(text)) {
    return {
      ok: false,
      error: `不支持的启动模式 "${text}"，可选值为 quick、rebuild、dev。`,
    };
  }
  return { ok: true, mode: text };
}

/**
 * 解析启动器命令行参数与环境变量。
 * @param {readonly string[]} argv
 * @param {Record<string, string | undefined>} [env]
 */
export function parseCliArgs(argv = [], env = {}) {
  let mode = null;
  let port = null;
  let isPortExplicit = false;
  let noBrowser = false;
  let dryRun = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);

    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--no-browser") {
      noBrowser = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--mode") {
      if (i + 1 >= argv.length) {
        return { ok: false, error: "参数 --mode 缺少值，可选值为 quick、rebuild、dev。" };
      }
      const parsedMode = parseModeValue(argv[i + 1]);
      if (!parsedMode.ok) return parsedMode;
      mode = parsedMode.mode;
      i += 1;
      continue;
    }
    if (arg.startsWith("--mode=")) {
      const parsedMode = parseModeValue(arg.slice("--mode=".length));
      if (!parsedMode.ok) return parsedMode;
      mode = parsedMode.mode;
      continue;
    }
    if (arg === "--port") {
      if (i + 1 >= argv.length) {
        return { ok: false, error: "参数 --port 缺少值，请提供 1 到 65535 之间的整数。" };
      }
      const parsedPort = parsePortValue(argv[i + 1], "端口 (--port)");
      if (!parsedPort.ok) return parsedPort;
      port = parsedPort.port;
      isPortExplicit = true;
      i += 1;
      continue;
    }
    if (arg.startsWith("--port=")) {
      const parsedPort = parsePortValue(arg.slice("--port=".length), "端口 (--port)");
      if (!parsedPort.ok) return parsedPort;
      port = parsedPort.port;
      isPortExplicit = true;
      continue;
    }

    return { ok: false, error: `未知参数 "${arg}"，使用 --help 查看可用选项。` };
  }

  if (!help && !isPortExplicit && env.PORT !== undefined && String(env.PORT).trim() !== "") {
    const parsedEnvPort = parsePortValue(env.PORT, "环境变量 PORT");
    if (!parsedEnvPort.ok) return parsedEnvPort;
    port = parsedEnvPort.port;
    isPortExplicit = true;
  }

  return {
    ok: true,
    value: {
      mode,
      port,
      isPortExplicit,
      noBrowser,
      dryRun,
      help,
    },
  };
}

/**
 * 解析交互菜单输入。
 * @param {string | null | undefined} input
 * @returns {"quick" | "rebuild" | "dev" | "exit" | null}
 */
export function parseMenuChoice(input) {
  const normalized = String(input ?? "").trim();
  if (normalized === "" || normalized === "1") return "quick";
  if (normalized === "2") return "rebuild";
  if (normalized === "3") return "dev";
  if (normalized === "0" || normalized === "q" || normalized === "Q") return "exit";
  return null;
}

/**
 * 根据模式和构建时间戳快照生成构建计划。
 * @param {"quick" | "rebuild" | "dev"} mode
 * @param {{
 *   frontendArtifactMtimeMs: number | null,
 *   frontendLatestInputMtimeMs: number | null,
 *   serverArtifactMtimeMs: number | null,
 *   serverLatestInputMtimeMs: number | null,
 * }} snapshot
 */
export function assessBuildPlan(mode, snapshot) {
  if (mode === "dev") {
    return {
      scripts: [],
      needsFrontend: false,
      needsServer: false,
      reasons: ["开发模式直接启动 Vite，无需预构建。"],
    };
  }

  if (mode === "rebuild") {
    return {
      scripts: ["build", "build:server"],
      needsFrontend: true,
      needsServer: true,
      reasons: ["已选择重新构建前端与服务端。"],
    };
  }

  const scripts = [];
  const reasons = [];

  const frontendMissing = snapshot.frontendArtifactMtimeMs === null;
  const frontendOutdated =
    !frontendMissing &&
    snapshot.frontendLatestInputMtimeMs !== null &&
    snapshot.frontendLatestInputMtimeMs > snapshot.frontendArtifactMtimeMs;
  const needsFrontend = frontendMissing || frontendOutdated;

  if (frontendMissing) {
    scripts.push("build");
    reasons.push("前端构建产物 dist/index.html 缺失，需要执行构建。");
  } else if (frontendOutdated) {
    scripts.push("build");
    reasons.push("前端源文件晚于 dist/index.html 更新，需要重新构建。");
  }

  const serverMissing = snapshot.serverArtifactMtimeMs === null;
  const serverOutdated =
    !serverMissing &&
    snapshot.serverLatestInputMtimeMs !== null &&
    snapshot.serverLatestInputMtimeMs > snapshot.serverArtifactMtimeMs;
  const needsServer = serverMissing || serverOutdated;

  if (serverMissing) {
    scripts.push("build:server");
    reasons.push("服务端构建产物 dist-server/index.mjs 缺失，需要执行构建。");
  } else if (serverOutdated) {
    scripts.push("build:server");
    reasons.push("服务端或共享源文件晚于 dist-server/index.mjs 更新，需要重新构建。");
  }

  if (scripts.length === 0) {
    reasons.push("前端与服务端构建产物已是最新，跳过构建。");
  }

  return {
    scripts,
    needsFrontend,
    needsServer,
    reasons,
  };
}

/**
 * 解析可用端口：显式端口冲突直接报错；默认端口冲突则在范围内向后顺延。
 * @param {{
 *   preferredPort: number,
 *   isExplicit: boolean,
 *   probePortFree: (port: number) => boolean | Promise<boolean>,
 *   maxScan?: number,
 * }} options
 */
export async function resolvePortCandidate({
  preferredPort,
  isExplicit,
  probePortFree,
  maxScan = PORT_SCAN_LIMIT,
}) {
  if (!Number.isInteger(preferredPort) || preferredPort < 1 || preferredPort > 65535) {
    return {
      ok: false,
      error: `端口 ${String(preferredPort)} 无效，必须是 1 到 65535 之间的整数。`,
    };
  }

  const firstFree = await probePortFree(preferredPort);
  if (firstFree) {
    return {
      ok: true,
      port: preferredPort,
      shifted: false,
      originalPort: preferredPort,
    };
  }

  if (isExplicit) {
    return {
      ok: false,
      conflictPort: preferredPort,
      error: `指定端口 ${preferredPort} 已被占用，请更换端口后重试。`,
    };
  }

  const scanCount = Number.isFinite(maxScan)
    ? Math.max(0, Math.floor(maxScan))
    : PORT_SCAN_LIMIT;
  const lastPort = Math.min(65535, preferredPort + scanCount);

  for (let candidate = preferredPort + 1; candidate <= lastPort; candidate += 1) {
    if (await probePortFree(candidate)) {
      return {
        ok: true,
        port: candidate,
        shifted: true,
        originalPort: preferredPort,
      };
    }
  }

  return {
    ok: false,
    conflictPort: preferredPort,
    error: `端口 ${preferredPort} 到 ${lastPort} 均已被占用，请先关闭占用程序或使用 --port 指定空闲端口。`,
  };
}

/**
 * 构造跨平台 npm 执行命令。
 * @param {readonly string[]} args
 * @param {string} [platform]
 */
export function buildNpmCommand(args, platform = process.platform) {
  if (platform === "win32") {
    return {
      command: "cmd.exe",
      args: ["/d", "/c", "npm.cmd", ...args],
    };
  }
  return {
    command: "npm",
    args: [...args],
  };
}

/**
 * 构造安全的跨平台浏览器打开命令，仅允许不含 shell 元字符的 http/https 地址。
 * @param {string} url
 * @param {string} [platform]
 */
export function buildBrowserCommand(url, platform = process.platform) {
  if (typeof url !== "string" || url.length === 0) {
    throw new Error("打开浏览器的地址不能为空。");
  }
  if (!/^https?:\/\//i.test(url) || UNSAFE_URL_CHAR_RE.test(url)) {
    throw new Error("仅允许打开安全的 http:// 或 https:// 地址。");
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("浏览器地址格式无效。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅允许打开 http:// 或 https:// 协议的地址。");
  }

  if (platform === "win32") {
    return {
      command: "cmd.exe",
      args: ["/d", "/c", "start", "", url],
    };
  }
  if (platform === "darwin") {
    return {
      command: "open",
      args: [url],
    };
  }
  return {
    command: "xdg-open",
    args: [url],
  };
}

/**
 * 格式化本机访问地址。
 * @param {number} port
 */
export function formatLocalUrl(port) {
  return `http://127.0.0.1:${port}/`;
}

/**
 * 格式化服务端健康检查地址。
 * @param {number} port
 */
export function formatHealthUrl(port) {
  return `http://127.0.0.1:${port}/health`;
}

/**
 * 格式化命令行帮助文案。
 */
export function formatHelpText() {
  return [
    "2D 斯诺克模拟器 - 一键启动器",
    "",
    "用法：",
    "  npm start -- [选项]",
    "  node launcher/cli.mjs [选项]",
    "  双击 一键启动.bat",
    "",
    "选项：",
    "  --mode <quick|rebuild|dev>  指定启动模式：",
    "                              quick   快速启动（默认，按需构建并启动服务）",
    "                              rebuild 重新构建前端与服务端并启动",
    "                              dev     启动 Vite 前端开发服务",
    "  --port <1-65535>            显式指定端口（冲突时报错不顺延；也读取 PORT 环境变量）",
    "  --no-browser                启动就绪后不自动打开浏览器",
    "  --dry-run                   仅执行检查并打印构建/启动计划，不实际运行",
    "  -h, --help                  显示本帮助信息",
    "",
    "示例：",
    "  node launcher/cli.mjs --mode quick",
    "  node launcher/cli.mjs --mode quick --port 3123 --no-browser",
    "  node launcher/cli.mjs --mode dev --dry-run",
  ].join("\n");
}
