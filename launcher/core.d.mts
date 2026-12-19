export type LaunchMode = "quick" | "rebuild" | "dev";
export type MenuChoice = LaunchMode | "exit";

export declare const DEFAULT_PORTS: Readonly<Record<LaunchMode, number>>;
export declare const PORT_SCAN_LIMIT: number;
export declare const FRONTEND_INPUT_PATHS: readonly string[];
export declare const SERVER_INPUT_PATHS: readonly string[];

export interface ParsedCliOptions {
  readonly mode: LaunchMode | null;
  readonly port: number | null;
  readonly isPortExplicit: boolean;
  readonly noBrowser: boolean;
  readonly dryRun: boolean;
  readonly help: boolean;
}

export type ParseCliArgsResult =
  | { readonly ok: true; readonly value: ParsedCliOptions }
  | { readonly ok: false; readonly error: string };

export interface BuildSnapshot {
  readonly frontendArtifactMtimeMs: number | null;
  readonly frontendLatestInputMtimeMs: number | null;
  readonly serverArtifactMtimeMs: number | null;
  readonly serverLatestInputMtimeMs: number | null;
}

export interface BuildPlan {
  readonly scripts: string[];
  readonly needsFrontend: boolean;
  readonly needsServer: boolean;
  readonly reasons: string[];
}

export interface ResolvePortOptions {
  readonly preferredPort: number;
  readonly isExplicit: boolean;
  readonly probePortFree: (port: number) => boolean | Promise<boolean>;
  readonly maxScan?: number;
}

export type ResolvePortResult =
  | {
      readonly ok: true;
      readonly port: number;
      readonly shifted: boolean;
      readonly originalPort: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly conflictPort?: number;
    };

export interface CommandSpec {
  readonly command: string;
  readonly args: string[];
}

export declare function parseCliArgs(
  argv?: readonly string[],
  env?: Record<string, string | undefined>,
): ParseCliArgsResult;

export declare function parseMenuChoice(
  input: string | null | undefined,
): MenuChoice | null;

export declare function assessBuildPlan(
  mode: LaunchMode,
  snapshot: BuildSnapshot,
): BuildPlan;

export declare function resolvePortCandidate(
  options: ResolvePortOptions,
): Promise<ResolvePortResult>;

export declare function buildNpmCommand(
  args: readonly string[],
  platform?: string,
): CommandSpec;

export declare function buildBrowserCommand(
  url: string,
  platform?: string,
): CommandSpec;

export declare function formatLocalUrl(port: number): string;
export declare function formatHealthUrl(port: number): string;
export declare function formatHelpText(): string;
