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

export type PocketId =
  | "top-left"
  | "top-middle"
  | "top-right"
  | "bottom-left"
  | "bottom-middle"
  | "bottom-right";

export interface Quat {
  readonly w: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CueTipOffset {
  /** Normalized horizontal offset in [-1, 1]: negative = left side, positive = right side */
  readonly x: number;
  /** Normalized vertical offset in [-1, 1]: negative = low/screw, positive = high/follow */
  readonly y: number;
}

export interface TableDimensions {
  readonly width: number;
  readonly height: number;
  readonly ballRadius: number;
  readonly ballMass: number;
  readonly baulkLineX: number;
  readonly dZoneRadius: number;
  readonly blackSpotOffsetFromTop: number;
  readonly cornerPocketMouth: number;
  readonly middlePocketMouth: number;
  readonly cornerJawRadius: number;
  readonly middleJawRadius: number;
  readonly cornerPocketInset: number;
  readonly cornerPocketDropRadius: number;
  readonly cornerPocketVisualRadius: number;
  readonly middlePocketInset: number;
  readonly middlePocketDropRadius: number;
  readonly middlePocketVisualRadius: number;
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
  readonly slidingFriction: number;
  readonly rollingResistance: number;
  readonly spinFriction: number;
  readonly ballBallRestitution: number;
  readonly ballBallFriction: number;
  readonly ballBallSpeedFrictionDecay: number;
  readonly cushionRestitution: number;
  readonly minCushionRestitution: number;
  readonly cushionSpeedLoss: number;
  readonly cushionFriction: number;
  readonly cushionTangentialDrag: number;
  readonly cushionNoseTorqueFactor: number;
  readonly pocketFallPullMargin: number;
  readonly pocketFallAcceleration: number;
  readonly maxTipOffsetRatio: number;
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

export interface InitialBallPlacement {
  readonly id: number;
  readonly kind: BallKind;
  readonly points: number;
  readonly x: number;
  readonly y: number;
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
  quat: Quat;
  potted: boolean;
}

export type BallSnapshot = Readonly<BallState>;

export type PhysicsEvent =
  | {
      readonly kind: "cue_strike";
      readonly speed: number;
      readonly tipOffset: CueTipOffset;
    }
  | {
      readonly kind: "ball_ball";
      readonly ballIdA: number;
      readonly ballIdB: number;
      readonly impulse: number;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly kind: "cushion";
      readonly ballId: number;
      readonly impulse: number;
      readonly isJaw: boolean;
      readonly x: number;
      readonly y: number;
      readonly nx: number;
      readonly ny: number;
    }
  | {
      readonly kind: "pot";
      readonly ballId: number;
      readonly pocketId: PocketId;
      readonly speed: number;
    };

export interface IntendedPocket {
  readonly id: PocketId;
  readonly x: number;
  readonly y: number;
  readonly alignedToPot: boolean;
}

export type AimHit =
  | {
      readonly kind: "ball";
      readonly ballId: number;
      readonly ballKind: BallKind;
      readonly ballX: number;
      readonly ballY: number;
      readonly objectDirX: number;
      readonly objectDirY: number;
      readonly objectEndX: number;
      readonly objectEndY: number;
      readonly objectTravelDistance: number;
      readonly intendedPocket: IntendedPocket | null;
      readonly cueTangentDirX: number;
      readonly cueTangentDirY: number;
    }
  | {
      readonly kind: "cushion";
      readonly contactX: number;
      readonly contactY: number;
      readonly nx: number;
      readonly ny: number;
      readonly reflectDirX: number;
      readonly reflectDirY: number;
      readonly isJaw: boolean;
    }
  | {
      readonly kind: "pocket";
      readonly pocketId: PocketId;
    };

export interface AimPreview {
  readonly cueX: number;
  readonly cueY: number;
  readonly ghostX: number;
  readonly ghostY: number;
  readonly travelDistance: number;
  readonly hit: AimHit;
}

export interface StrikeInput {
  readonly angleRad: number;
  readonly power: number;
  readonly tipOffset?: CueTipOffset;
}

export interface SessionSnapshot {
  readonly phase: SessionPhase;
  readonly table: TableDimensions;
  readonly physics: PhysicsConfig;
  readonly balls: readonly BallSnapshot[];
  readonly shotCount: number;
  readonly recentEvents: readonly PhysicsEvent[];
  readonly shotEvents: readonly PhysicsEvent[];
}

export interface PracticeSessionOptions {
  readonly seed: number;
  readonly table?: Partial<TableDimensions>;
  readonly physics?: Partial<PhysicsConfig>;
  readonly initialBalls?: readonly InitialBallPlacement[];
}

export interface PracticeSession {
  getSnapshot(): SessionSnapshot;
  computeAimPreview(angleRad: number): AimPreview | null;
  strike(shot: StrikeInput): void;
  step(dtSeconds: number, timeScale?: number): SessionSnapshot;
  runUntilSettled(maxSimSeconds?: number): SessionSnapshot;
  resetRack(seed?: number): SessionSnapshot;
}
