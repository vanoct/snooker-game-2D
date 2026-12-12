export type BallKind =
  | "cue"
  | "red"
  | "yellow"
  | "green"
  | "brown"
  | "blue"
  | "pink"
  | "black";

export type SessionPhase = "AIMING" | "SIMULATING";

export interface TableDimensions {
  readonly width: number;
  readonly height: number;
  readonly ballRadius: number;
  readonly baulkLineX: number;
  readonly dZoneRadius: number;
  readonly blackSpotOffsetFromTop: number;
}

export interface TableSpots {
  readonly yellow: { readonly x: number; readonly y: number };
  readonly green: { readonly x: number; readonly y: number };
  readonly brown: { readonly x: number; readonly y: number };
  readonly blue: { readonly x: number; readonly y: number };
  readonly pink: { readonly x: number; readonly y: number };
  readonly black: { readonly x: number; readonly y: number };
}

export interface PhysicsConfig {
  readonly gravity: number;
  readonly rollingResistance: number;
  readonly ballBallRestitution: number;
  readonly cushionRestitution: number;
  readonly minCueSpeed: number;
  readonly maxCueSpeed: number;
  readonly powerCurveExponent: number;
  readonly linearSettleSpeed: number;
  readonly angularSettleSpeed: number;
  readonly rackGapMeters: number;
  readonly rackJitterMeters: number;
  readonly fixedStepSeconds: number;
  readonly maxCollisionIterationsPerStep: number;
}

export interface BallState {
  readonly id: number;
  readonly kind: BallKind;
  readonly points: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  omegaX: number;
  omegaY: number;
  omegaZ: number;
}

export type BallSnapshot = Readonly<BallState>;

export interface StrikeInput {
  readonly angleRad: number;
  readonly power: number;
}

export interface SessionSnapshot {
  readonly phase: SessionPhase;
  readonly table: TableDimensions;
  readonly physics: PhysicsConfig;
  readonly balls: readonly BallSnapshot[];
  readonly shotCount: number;
}

export interface PracticeSessionOptions {
  readonly seed: number;
  readonly table?: Partial<TableDimensions>;
  readonly physics?: Partial<PhysicsConfig>;
}

export interface PracticeSession {
  getSnapshot(): SessionSnapshot;
  strike(shot: StrikeInput): void;
  step(dtSeconds: number): SessionSnapshot;
  runUntilSettled(maxSimSeconds?: number): SessionSnapshot;
  resetRack(seed?: number): SessionSnapshot;
}
