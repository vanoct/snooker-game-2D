import { spawn } from "node:child_process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PORTS,
  PORT_SCAN_LIMIT,
  assessBuildPlan,
  formatHealthUrl,
  formatHelpText,
  formatLocalUrl,
  parseCliArgs,
  parseMenuChoice,
} from "./core.mjs";
import {
  checkDependencies,
  collectBuildSnapshot,
  findAvailablePort,
  openBrowser,
  runNpmCommand,
  spawnGameServer,
  spawnViteDev,
  waitForReady,
} from "./runtime.mjs";

const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));

const MODE_LABELS = {
  quick: "快速启动（按需构建并启动服务）",
  rebuild: "重新构建（强制重编前端与服务端）",
  dev: "开发模式（Vite 前端热更新）",
};

function formatArtifactStatus(artifactMtimeMs, latestInputMtimeMs) {
  if (artifactMtimeMs === null) return "缺失";
  if (latestInputMtimeMs !== null && latestInputMtimeMs > artifactMtimeMs) return "已过期";
  return "最新";
}

function getNodeMajorVersion() {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  return Number.isNaN(major) ? 0 : major;
}

function isInteractiveTty() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function isYesAnswer(input) {
  const normalized = String(input ?? "").trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
}

function terminateChildProcess(child, force = false) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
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
      // fall through to child.kill()
    }
  }
  try {
    child.kill(force ? "SIGKILL" : "SIGTERM");
  } catch {
    // ignore
    return;
  }
  if (!force) {
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, 3000);
    killTimer.unref?.();
    child.once("close", () => clearTimeout(killTimer));
  }
}

async function promptInstallDependencies(rl) {
  const answer = await rl.question("是否现在自动运行 npm ci 安装依赖？[Y/n]：");
  return isYesAnswer(answer);
}

async function promptModeMenu(rl, snapshot) {
  const frontendStatus = formatArtifactStatus(
    snapshot.frontendArtifactMtimeMs,
    snapshot.frontendLatestInputMtimeMs,
  );
  const serverStatus = formatArtifactStatus(
    snapshot.serverArtifactMtimeMs,
    snapshot.serverLatestInputMtimeMs,
  );

  console.log("");
  console.log("=== 2D 斯诺克模拟器 - 一键启动 ===");
  console.log(`构建状态：前端 ${frontendStatus} | 服务端 ${serverStatus}`);
  console.log("请选择启动方式：");
  console.log("  [1] 快速启动（默认，按需构建并启动本机/局域网服务）");
  console.log("  [2] 重新构建并启动（强制重编前端与服务端）");
  console.log("  [3] 开发模式（启动 Vite 前端热更新）");
  console.log("  [0] 退出");

  while (true) {
    let input;
    try {
      input = await rl.question("请输入选项编号（直接回车默认 1）：");
    } catch {
      return "exit";
    }
    const choice = parseMenuChoice(input);
    if (choice !== null) {
      return choice;
    }
    console.log("输入无效，请输入 1、2、3 或 0（也可直接回车选择默认 1）。");
  }
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2), process.env);
  if (!parsed.ok) {
    console.error(`[错误] ${parsed.error}`);
    console.error("");
    console.error(formatHelpText());
    return 1;
  }

  const options = parsed.value;
  if (options.help) {
    console.log(formatHelpText());
    return 0;
  }

  const nodeMajor = getNodeMajorVersion();
  if (nodeMajor > 0 && nodeMajor < 20) {
    console.warn(
      `[提示] 当前 Node.js 版本为 ${process.version}，建议升级至 Node.js 22 LTS 以获得最佳兼容性。`,
    );
  }

  const interactive = isInteractiveTty();
  const depCheck = checkDependencies(PROJECT_ROOT);
  let rl = null;

  try {
    if (interactive && !options.dryRun && (!depCheck.ok || options.mode === null)) {
      rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
    }

    if (!depCheck.ok) {
      console.log(`[提示] 检测到项目依赖不完整，缺少：${depCheck.missing.join("、")}`);
      if (options.dryRun) {
        console.log("[预览] 实际运行时会提示执行 npm ci 安装依赖。");
      } else if (rl) {
        let shouldInstall = false;
        try {
          shouldInstall = await promptInstallDependencies(rl);
        } catch {
          shouldInstall = false;
        }
        rl.close();
        rl = null;
        if (!shouldInstall) {
          console.log("已取消安装。请先在项目根目录运行 npm ci，然后再重新启动。");
          return 1;
        }
        console.log("正在执行 npm ci 安装依赖...");
        const installResult = await runNpmCommand(PROJECT_ROOT, ["ci"]);
        if (installResult.code !== 0) {
          console.error(`[错误] 依赖安装失败（退出码 ${installResult.code}），请手动检查后运行 npm ci。`);
          return installResult.code || 1;
        }
        const recheck = checkDependencies(PROJECT_ROOT);
        if (!recheck.ok) {
          console.error(`[错误] 安装完成后仍缺少依赖：${recheck.missing.join("、")}`);
          return 1;
        }
      } else {
        console.error("[错误] 缺少项目依赖，请先在项目根目录运行 npm ci 后重试。");
        return 1;
      }
    }

    const snapshot = collectBuildSnapshot(PROJECT_ROOT);
    let mode = options.mode;

    if (mode === null) {
      if (interactive) {
        if (!rl) {
          rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
          });
        }
        const choice = await promptModeMenu(rl, snapshot);
        if (choice === "exit") {
          console.log("已退出启动器。");
          return 0;
        }
        mode = choice;
      } else {
        mode = "quick";
      }
    }

    if (rl) {
      rl.close();
      rl = null;
    }

    const buildPlan = assessBuildPlan(mode, snapshot);
    const preferredPort = options.port ?? DEFAULT_PORTS[mode];
    const portResult = await findAvailablePort({
      preferredPort,
      isExplicit: options.isPortExplicit,
      maxScan: PORT_SCAN_LIMIT,
    });

    if (!portResult.ok) {
      console.error(`[错误] ${portResult.error}`);
      if (portResult.existingGameServer) {
        console.error(
          `[提示] 检测到 ${formatLocalUrl(preferredPort)} 似乎已有 2D 斯诺克游戏服务在运行，您可以直接打开该地址。`,
        );
      }
      return 1;
    }

    const port = portResult.port;
    const localUrl = formatLocalUrl(port);
    const healthUrl = formatHealthUrl(port);

    if (portResult.shifted) {
      console.log(`[提示] 默认端口 ${preferredPort} 已被占用，已自动顺延至 ${port}。`);
      if (portResult.existingGameServer) {
        console.log(
          `[提示] 原端口 ${preferredPort} 似乎已有 2D 斯诺克游戏服务在运行，您也可以直接访问 ${formatLocalUrl(preferredPort)}。`,
        );
      }
    }

    if (options.dryRun) {
      console.log("=== 启动计划预览（--dry-run） ===");
      console.log(`启动模式：${mode} - ${MODE_LABELS[mode]}`);
      console.log(`依赖检查：${depCheck.ok ? "通过" : `缺失 (${depCheck.missing.join("、")})`}`);
      console.log(
        `构建状态：前端 ${formatArtifactStatus(snapshot.frontendArtifactMtimeMs, snapshot.frontendLatestInputMtimeMs)} | 服务端 ${formatArtifactStatus(snapshot.serverArtifactMtimeMs, snapshot.serverLatestInputMtimeMs)}`,
      );
      console.log(
        `构建步骤：${buildPlan.scripts.length > 0 ? buildPlan.scripts.join(" -> ") : "无需构建"}`,
      );
      for (const reason of buildPlan.reasons) {
        console.log(`  - ${reason}`);
      }
      console.log(
        `计划端口：${port}${portResult.shifted ? `（原默认端口 ${preferredPort} 被占用，已顺延）` : ""}`,
      );
      console.log(`访问地址：${localUrl}`);
      console.log(`自动打开浏览器：${options.noBrowser ? "否（--no-browser）" : "是"}`);
      console.log(`服务启动方式：${mode === "dev" ? "Vite 开发服务" : "Node 服务端 (dist-server/index.mjs)"}`);
      return 0;
    }

    console.log(`启动模式：${MODE_LABELS[mode]}`);
    for (const reason of buildPlan.reasons) {
      console.log(`  - ${reason}`);
    }

    for (const script of buildPlan.scripts) {
      console.log(`正在执行构建：npm run ${script} ...`);
      const buildResult = await runNpmCommand(PROJECT_ROOT, ["run", script]);
      if (buildResult.code !== 0) {
        console.error(`[错误] 构建步骤 "${script}" 失败（退出码 ${buildResult.code}）。`);
        return buildResult.code || 1;
      }
    }

    console.log(`正在启动服务，端口 ${port} ...`);
    const child =
      mode === "dev"
        ? spawnViteDev(PROJECT_ROOT, port)
        : spawnGameServer(PROJECT_ROOT, port);

    let childAlive = true;
    let shuttingDown = false;
    let childExitCode = 0;

    const exitPromise = new Promise((resolve) => {
      child.once("error", (err) => {
        childAlive = false;
        childExitCode = 1;
        console.error(`[错误] 启动服务进程失败：${err.message}`);
        resolve(1);
      });
      child.once("close", (code, signal) => {
        childAlive = false;
        childExitCode = code ?? (signal ? 1 : 0);
        resolve(childExitCode);
      });
    });

    const handleSignal = () => {
      if (shuttingDown) {
        console.log("\n正在强制停止服务...");
        terminateChildProcess(child, true);
        return;
      }
      shuttingDown = true;
      console.log("\n正在停止服务...");
      terminateChildProcess(child);
    };

    process.on("SIGINT", handleSignal);
    process.on("SIGTERM", handleSignal);

    try {
      const readyUrl = mode === "dev" ? localUrl : healthUrl;
      const readyResult = await waitForReady({
        url: readyUrl,
        expectHealthJson: mode !== "dev",
        isChildAlive: () => childAlive,
        intervalMs: 200,
        timeoutMs: 30000,
      });

      if (!readyResult.ok) {
        if (shuttingDown) {
          await exitPromise;
          return 0;
        }
        console.error(`[错误] ${readyResult.error}`);
        terminateChildProcess(child);
        await exitPromise;
        return 1;
      }

      console.log("");
      console.log(`服务已就绪：${localUrl}`);
      if (mode !== "dev") {
        console.log(`健康检查：${healthUrl}`);
      }
      console.log("按 Ctrl+C 可停止服务。");
      console.log("");

      if (!options.noBrowser) {
        openBrowser(localUrl);
      }

      const code = await exitPromise;
      return shuttingDown ? 0 : code;
    } finally {
      process.off("SIGINT", handleSignal);
      process.off("SIGTERM", handleSignal);
    }
  } finally {
    if (rl) {
      rl.close();
    }
  }
}

const exitCode = await main();
process.exitCode = exitCode;
