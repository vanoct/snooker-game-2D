import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "./config";
import { stepPhysicsFixed, syncRollingOmega } from "./physics";
import { createStandardOpeningRack } from "./rack";
import type {
  BallSnapshot,
  BallState,
  PhysicsConfig,
  PracticeSession,
  PracticeSessionOptions,
  SessionPhase,
  SessionSnapshot,
  StrikeInput,
  TableDimensions,
} from "./types";

const DEFAULT_MAX_SETTLE_SECONDS = 60;

function cloneBallSnapshot(ball: BallState): BallSnapshot {
  return { ...ball };
}

export function createPracticeSession(
  options: PracticeSessionOptions,
): PracticeSession {
  const table: TableDimensions = Object.freeze({
    ...STANDARD_TABLE_DIMENSIONS,
    ...options.table,
  });
  const physics: PhysicsConfig = Object.freeze({
    ...DEFAULT_PHYSICS_CONFIG,
    ...options.physics,
  });

  let currentSeed = options.seed;
  let phase: SessionPhase = "AIMING";
  let shotCount = 0;
  let timeAccumulator = 0;
  let balls: BallState[] = createStandardOpeningRack(table, physics, currentSeed);

  const getSnapshot = (): SessionSnapshot => ({
    phase,
    table,
    physics,
    balls: balls.map(cloneBallSnapshot),
    shotCount,
  });

  const advanceFixedTick = (): void => {
    const stillMoving = stepPhysicsFixed(balls, physics.fixedStepSeconds, table, physics);
    if (!stillMoving) {
      phase = "AIMING";
      timeAccumulator = 0;
    }
  };

  return {
    getSnapshot,
    strike(shot: StrikeInput): void {
      if (phase !== "AIMING") {
        return;
      }
      if (!Number.isFinite(shot.angleRad) || !Number.isFinite(shot.power) || shot.power <= 0) {
        return;
      }

      const cueBall = balls.find((b) => b.kind === "cue");
      if (!cueBall) {
        return;
      }

      const clampedPower = Math.min(1, Math.max(0, shot.power));
      const curvedPower = Math.pow(clampedPower, physics.powerCurveExponent);
      const speed =
        physics.minCueSpeed + (physics.maxCueSpeed - physics.minCueSpeed) * curvedPower;

      cueBall.vx = Math.cos(shot.angleRad) * speed;
      cueBall.vy = Math.sin(shot.angleRad) * speed;
      syncRollingOmega(cueBall, table.ballRadius);
      cueBall.omegaZ = 0;

      phase = "SIMULATING";
      shotCount += 1;
      timeAccumulator = 0;
    },
    step(dtSeconds: number): SessionSnapshot {
      if (phase !== "SIMULATING" || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return getSnapshot();
      }

      timeAccumulator += dtSeconds;
      const fixedDt = physics.fixedStepSeconds;
      while (phase === "SIMULATING" && timeAccumulator + 1e-12 >= fixedDt) {
        timeAccumulator = Math.max(0, timeAccumulator - fixedDt);
        advanceFixedTick();
      }

      return getSnapshot();
    },
    runUntilSettled(maxSimSeconds = DEFAULT_MAX_SETTLE_SECONDS): SessionSnapshot {
      const maxSteps = Math.ceil(maxSimSeconds / physics.fixedStepSeconds);
      let steps = 0;
      while (phase === "SIMULATING" && steps < maxSteps) {
        advanceFixedTick();
        steps += 1;
      }
      return getSnapshot();
    },
    resetRack(seed?: number): SessionSnapshot {
      if (seed !== undefined) {
        currentSeed = seed;
      }
      balls = createStandardOpeningRack(table, physics, currentSeed);
      phase = "AIMING";
      shotCount = 0;
      timeAccumulator = 0;
      return getSnapshot();
    },
  };
}
