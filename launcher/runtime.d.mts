import type { ChildProcess } from "node:child_process";
import type { BuildSnapshot, ResolvePortResult } from "./core.mjs";

export interface DependencyCheckResult {
  readonly ok: boolean;
  readonly missing: string[];
}

export interface FindAvailablePortOptions {
  readonly preferredPort: number;
  readonly isExplicit: boolean;
  readonly maxScan?: number;
}

export type FindAvailablePortResult = ResolvePortResult & {
  readonly existingGameServer: boolean;
};

export interface WaitForReadyOptions {
  readonly url: string;
  readonly expectHealthJson?: boolean;
  readonly isChildAlive?: () => boolean;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
}

export type WaitForReadyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "exited" | "timeout"; readonly error: string };

export interface RunNpmResult {
  readonly code: number;
  readonly signal: NodeJS.Signals | null;
}

export declare function getFileMtimeMs(filePath: string): number | null;
export declare function getLatestMtimeMs(
  projectRoot: string,
  relativePaths: readonly string[],
): number | null;
export declare function collectBuildSnapshot(projectRoot: string): BuildSnapshot;
export declare function checkDependencies(projectRoot: string): DependencyCheckResult;
export declare function isPortFree(port: number): Promise<boolean>;
export declare function probeSnookerHealth(port: number, timeoutMs?: number): Promise<boolean>;
export declare function findAvailablePort(
  options: FindAvailablePortOptions,
): Promise<FindAvailablePortResult>;
export declare function waitForReady(
  options: WaitForReadyOptions,
): Promise<WaitForReadyResult>;
export declare function runNpmCommand(
  projectRoot: string,
  args: readonly string[],
): Promise<RunNpmResult>;
export declare function spawnGameServer(projectRoot: string, port: number): ChildProcess;
export declare function spawnViteDev(projectRoot: string, port: number): ChildProcess;
export declare function openBrowser(url: string): boolean;
