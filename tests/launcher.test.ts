import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PORTS,
  PORT_SCAN_LIMIT,
  assessBuildPlan,
  buildBrowserCommand,
  buildNpmCommand,
  formatHealthUrl,
  formatHelpText,
  formatLocalUrl,
  parseCliArgs,
  parseMenuChoice,
  resolvePortCandidate,
} from "../launcher/core.mjs";
import {
  checkDependencies,
  findAvailablePort,
  getFileMtimeMs,
  getLatestMtimeMs,
  isPortFree,
  probeSnookerHealth,
  waitForReady,
} from "../launcher/runtime.mjs";

describe("launcher/core parseCliArgs", () => {
  it("parses default options when no arguments or env PORT provided", () => {
    const result = parseCliArgs([], {});
    expect(result).toEqual({
      ok: true,
      value: {
        mode: null,
        port: null,
        isPortExplicit: false,
        noBrowser: false,
        dryRun: false,
        help: false,
      },
    });
  });

  it("parses space-separated and equals-separated flags", () => {
    expect(
      parseCliArgs(["--mode", "dev", "--port", "5200", "--no-browser", "--dry-run"], {}),
    ).toEqual({
      ok: true,
      value: {
        mode: "dev",
        port: 5200,
        isPortExplicit: true,
        noBrowser: true,
        dryRun: true,
        help: false,
      },
    });

    expect(parseCliArgs(["--mode=rebuild", "--port=3456", "-h"], {})).toEqual({
      ok: true,
      value: {
        mode: "rebuild",
        port: 3456,
        isPortExplicit: true,
        noBrowser: false,
        dryRun: false,
        help: true,
      },
    });
  });

  it("reads env.PORT as explicit port and lets --port override it", () => {
    const fromEnv = parseCliArgs([], { PORT: "4100" });
    expect(fromEnv.ok).toBe(true);
    if (fromEnv.ok) {
      expect(fromEnv.value.port).toBe(4100);
      expect(fromEnv.value.isPortExplicit).toBe(true);
    }

    const overridden = parseCliArgs(["--port", "4200"], { PORT: "4100" });
    expect(overridden.ok).toBe(true);
    if (overridden.ok) {
      expect(overridden.value.port).toBe(4200);
      expect(overridden.value.isPortExplicit).toBe(true);
    }
  });

  it("returns clear Chinese errors on invalid mode, port, env.PORT, or unknown flags", () => {
    const badMode = parseCliArgs(["--mode", "fast"], {});
    expect(badMode.ok).toBe(false);
    if (!badMode.ok) expect(badMode.error).toContain("启动模式");

    const missingMode = parseCliArgs(["--mode"], {});
    expect(missingMode.ok).toBe(false);

    const badPort = parseCliArgs(["--port", "70000"], {});
    expect(badPort.ok).toBe(false);
    if (!badPort.ok) expect(badPort.error).toContain("65535");

    const nonDecimalPort = parseCliArgs(["--port=3000abc"], {});
    expect(nonDecimalPort.ok).toBe(false);

    const badEnvPort = parseCliArgs([], { PORT: "0" });
    expect(badEnvPort.ok).toBe(false);
    if (!badEnvPort.ok) expect(badEnvPort.error).toContain("PORT");

    const unknown = parseCliArgs(["--wat"], {});
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain("--wat");
  });

  it("allows --help even when env.PORT is invalid", () => {
    const result = parseCliArgs(["--help"], { PORT: "invalid" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.help).toBe(true);
      expect(result.value.port).toBeNull();
      expect(result.value.isPortExplicit).toBe(false);
    }

    const shortHelp = parseCliArgs(["-h"], { PORT: "99999" });
    expect(shortHelp.ok).toBe(true);
    if (shortHelp.ok) {
      expect(shortHelp.value.help).toBe(true);
    }
  });
});

describe("launcher/core parseMenuChoice", () => {
  it("maps valid menu choices and rejects unknown input", () => {
    expect(parseMenuChoice("")).toBe("quick");
    expect(parseMenuChoice("   \n")).toBe("quick");
    expect(parseMenuChoice("1")).toBe("quick");
    expect(parseMenuChoice("2")).toBe("rebuild");
    expect(parseMenuChoice("3")).toBe("dev");
    expect(parseMenuChoice("0")).toBe("exit");
    expect(parseMenuChoice("q")).toBe("exit");
    expect(parseMenuChoice("Q")).toBe("exit");
    expect(parseMenuChoice("4")).toBeNull();
    expect(parseMenuChoice("abc")).toBeNull();
  });
});

describe("launcher/core assessBuildPlan", () => {
  it("skips builds in dev mode and rebuilds both in rebuild mode", () => {
    const emptySnapshot = {
      frontendArtifactMtimeMs: null,
      frontendLatestInputMtimeMs: null,
      serverArtifactMtimeMs: null,
      serverLatestInputMtimeMs: null,
    };

    const devPlan = assessBuildPlan("dev", emptySnapshot);
    expect(devPlan.scripts).toEqual([]);
    expect(devPlan.needsFrontend).toBe(false);
    expect(devPlan.needsServer).toBe(false);

    const rebuildPlan = assessBuildPlan("rebuild", {
      frontendArtifactMtimeMs: 200,
      frontendLatestInputMtimeMs: 100,
      serverArtifactMtimeMs: 200,
      serverLatestInputMtimeMs: 100,
    });
    expect(rebuildPlan.scripts).toEqual(["build", "build:server"]);
    expect(rebuildPlan.needsFrontend).toBe(true);
    expect(rebuildPlan.needsServer).toBe(true);
  });

  it("handles all quick mode artifact combinations", () => {
    expect(
      assessBuildPlan("quick", {
        frontendArtifactMtimeMs: 200,
        frontendLatestInputMtimeMs: 100,
        serverArtifactMtimeMs: 200,
        serverLatestInputMtimeMs: 150,
      }).scripts,
    ).toEqual([]);

    expect(
      assessBuildPlan("quick", {
        frontendArtifactMtimeMs: null,
        frontendLatestInputMtimeMs: 100,
        serverArtifactMtimeMs: 200,
        serverLatestInputMtimeMs: 100,
      }).scripts,
    ).toEqual(["build"]);

    expect(
      assessBuildPlan("quick", {
        frontendArtifactMtimeMs: 200,
        frontendLatestInputMtimeMs: 100,
        serverArtifactMtimeMs: 150,
        serverLatestInputMtimeMs: 180,
      }).scripts,
    ).toEqual(["build:server"]);

    expect(
      assessBuildPlan("quick", {
        frontendArtifactMtimeMs: 100,
        frontendLatestInputMtimeMs: 200,
        serverArtifactMtimeMs: null,
        serverLatestInputMtimeMs: 100,
      }).scripts,
    ).toEqual(["build", "build:server"]);
  });
});

describe("launcher/core resolvePortCandidate", () => {
  it("uses preferred port directly when free", async () => {
    const result = await resolvePortCandidate({
      preferredPort: DEFAULT_PORTS.quick,
      isExplicit: false,
      probePortFree: () => true,
    });
    expect(result).toEqual({
      ok: true,
      port: 3000,
      shifted: false,
      originalPort: 3000,
    });
  });

  it("refuses to shift when explicit port is occupied", async () => {
    const probed: number[] = [];
    const result = await resolvePortCandidate({
      preferredPort: 3123,
      isExplicit: true,
      probePortFree: (port) => {
        probed.push(port);
        return false;
      },
      maxScan: 5,
    });
    expect(result.ok).toBe(false);
    expect(probed).toEqual([3123]);
  });

  it("shifts to first free port in scan range when default port is occupied", async () => {
    const result = await resolvePortCandidate({
      preferredPort: 3000,
      isExplicit: false,
      probePortFree: (port) => port === 3003,
      maxScan: PORT_SCAN_LIMIT,
    });
    expect(result).toEqual({
      ok: true,
      port: 3003,
      shifted: true,
      originalPort: 3000,
    });
  });

  it("returns error when entire scan range is occupied", async () => {
    const result = await resolvePortCandidate({
      preferredPort: 3000,
      isExplicit: false,
      probePortFree: () => false,
      maxScan: 3,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("3000");
      expect(result.error).toContain("3003");
    }
  });

  it("falls back to default scan limit when maxScan is NaN", async () => {
    const result = await resolvePortCandidate({
      preferredPort: 3000,
      isExplicit: false,
      probePortFree: (port) => port === 3002,
      maxScan: Number.NaN,
    });
    expect(result).toEqual({
      ok: true,
      port: 3002,
      shifted: true,
      originalPort: 3000,
    });
  });
});

describe("launcher/core commands and formatting", () => {
  it("builds cross-platform npm commands", () => {
    expect(buildNpmCommand(["run", "build"], "win32")).toEqual({
      command: "cmd.exe",
      args: ["/d", "/c", "npm.cmd", "run", "build"],
    });
    expect(buildNpmCommand(["ci"], "linux")).toEqual({
      command: "npm",
      args: ["ci"],
    });
  });

  it("builds safe browser commands and rejects unsafe URLs", () => {
    expect(buildBrowserCommand("http://127.0.0.1:3000/", "win32")).toEqual({
      command: "cmd.exe",
      args: ["/d", "/c", "start", "", "http://127.0.0.1:3000/"],
    });
    expect(buildBrowserCommand("https://localhost:5173/", "darwin")).toEqual({
      command: "open",
      args: ["https://localhost:5173/"],
    });
    expect(buildBrowserCommand("http://127.0.0.1:5173/", "linux")).toEqual({
      command: "xdg-open",
      args: ["http://127.0.0.1:5173/"],
    });

    const unsafeUrls = [
      "javascript:alert(1)",
      "file:///C:/Windows/System32/cmd.exe",
      "http://127.0.0.1:3000/&calc",
      "http://127.0.0.1:3000/|whoami",
      "http://127.0.0.1:3000/;id",
      'http://127.0.0.1:3000/"test',
      "http://127.0.0.1:3000/'test",
      "http://127.0.0.1:3000/`id`",
      "http://127.0.0.1:3000/$HOME",
      "http://127.0.0.1:3000/<script>",
      "http://127.0.0.1:3000/\r\n",
      "http://127.0.0.1:3000/with space",
      "http://127.0.0.1:3000/%PATH%",
      "http://127.0.0.1:3000/^test",
      "http://127.0.0.1:3000/!var!",
      "http://127.0.0.1:3000/(group)",
    ];
    for (const badUrl of unsafeUrls) {
      expect(() => buildBrowserCommand(badUrl, "win32")).toThrow();
    }
  });

  it("formats local URL, health URL, and help text", () => {
    expect(formatLocalUrl(3000)).toBe("http://127.0.0.1:3000/");
    expect(formatHealthUrl(3000)).toBe("http://127.0.0.1:3000/health");
    expect(formatHelpText()).toContain("--dry-run");
  });
});

describe("launcher/runtime lightweight integration", () => {
  const tempDirs: string[] = [];
  const servers: Array<{ close: (cb?: () => void) => void }> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("computes latest mtime recursively and ignores missing paths", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "snooker-launcher-"));
    tempDirs.push(root);

    const nestedDir = path.join(root, "src", "nested");
    mkdirSync(nestedDir, { recursive: true });
    const olderFile = path.join(root, "src", "a.ts");
    const newerFile = path.join(nestedDir, "b.ts");
    writeFileSync(olderFile, "export const a = 1;\n");
    writeFileSync(newerFile, "export const b = 2;\n");

    const t1 = new Date("2025-01-01T00:00:00Z");
    const t2 = new Date("2025-01-02T00:00:00Z");
    utimesSync(olderFile, t1, t1);
    utimesSync(newerFile, t2, t2);

    const latest = getLatestMtimeMs(root, ["src", "does-not-exist"]);
    expect(latest).toBe(t2.getTime());
    expect(getLatestMtimeMs(root, ["missing-only"])).toBeNull();
    expect(getFileMtimeMs(path.join(root, "missing.txt"))).toBeNull();

    const deps = checkDependencies(root);
    expect(deps.ok).toBe(false);
    expect(deps.missing).toContain("node_modules");
  });

  it("detects occupied and free local ports with isPortFree", async () => {
    const server = net.createServer();
    servers.push(server);

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1" }, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Missing server address"));
        }
      });
    });

    expect(await isPortFree(port)).toBe(false);

    await new Promise<void>((resolve) => server.close(() => resolve()));
    servers.pop();

    expect(await isPortFree(port)).toBe(true);
  });

  it("finds available port and detects existing game server on conflict", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    servers.push(server);

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1" }, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Missing server address"));
        }
      });
    });

    const explicitConflict = await findAvailablePort({
      preferredPort: port,
      isExplicit: true,
      maxScan: 5,
    });
    expect(explicitConflict.ok).toBe(false);
    expect(explicitConflict.existingGameServer).toBe(true);

    const shifted = await findAvailablePort({
      preferredPort: port,
      isExplicit: false,
      maxScan: 5,
    });
    expect(shifted.ok).toBe(true);
    if (shifted.ok) {
      expect(shifted.shifted).toBe(true);
      expect(shifted.port).toBeGreaterThan(port);
    }
    expect(shifted.existingGameServer).toBe(true);
  });

  it("polls HTTP /health via waitForReady and fails fast when child exits", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    servers.push(server);

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1" }, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Missing server address"));
        }
      });
    });

    expect(await probeSnookerHealth(port)).toBe(true);

    const ready = await waitForReady({
      url: formatHealthUrl(port),
      expectHealthJson: true,
      intervalMs: 50,
      timeoutMs: 3000,
    });
    expect(ready).toEqual({ ok: true });

    const exited = await waitForReady({
      url: formatHealthUrl(port),
      expectHealthJson: true,
      isChildAlive: () => false,
      intervalMs: 50,
      timeoutMs: 3000,
    });
    expect(exited.ok).toBe(false);
    if (!exited.ok) {
      expect(exited.reason).toBe("exited");
    }
  });

  it("requires HTTP 200 in dev mode and times out on redirects", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/ok") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("ok");
        return;
      }
      res.writeHead(302, { Location: "/ok" });
      res.end();
    });
    servers.push(server);

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1" }, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Missing server address"));
        }
      });
    });

    const okReady = await waitForReady({
      url: `http://127.0.0.1:${port}/ok`,
      expectHealthJson: false,
      intervalMs: 50,
      timeoutMs: 1000,
    });
    expect(okReady).toEqual({ ok: true });

    const redirectTimeout = await waitForReady({
      url: `http://127.0.0.1:${port}/redirect`,
      expectHealthJson: false,
      intervalMs: 40,
      timeoutMs: 180,
    });
    expect(redirectTimeout.ok).toBe(false);
    if (!redirectTimeout.ok) {
      expect(redirectTimeout.reason).toBe("timeout");
    }
  });
});
