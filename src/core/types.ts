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
  readonly ballMass: number;
  readonly baulkLineX: number;
  readonly dZoneRadius: number;
  readonly blackSpotOffsetFromTop: number;
}

export interface PhysicsConfig {
  readonly gravity: number;
  readonly rollingResistance: number;
  readonly ballBallRestitution: number;
  readonly cushionRestitution: number;
  readonly minCueSpeed: number;
  readonly maxCueSpeed: number;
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

export interface BallSnapshot {
  readonly id: number;
  readonly kind: BallKind;
  readonly points: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly omegaX: number;
  readonly omegaY: number;
  readonly omegaZ: number;
}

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
  readonly seed?: number;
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
