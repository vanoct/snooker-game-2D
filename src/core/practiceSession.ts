import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "./config";
import { applyCueStrike, stepPhysicsFixed } from "./physics";
import { buildTableGeometry } from "./pockets";
import { createBallsFromPlacements, createStandardOpeningRack } from "./rack";
import type {
  BallSnapshot,
  BallState,
  PhysicsConfig,
  PhysicsEvent,
  PracticeSession,
  PracticeSessionOptions,
  SessionPhase,
  SessionSnapshot,
  StrikeInput,
  TableDimensions,
} from "./types";

const DEFAULT_MAX_SETTLE_SECONDS = 60;

function cloneBallSnapshot(ball: BallState): BallSnapshot {
  return {
    ...ball,
    quat: { ...ball.quat },
  };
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
  const geometry = buildTableGeometry(table);

  let currentSeed = options.seed;
  let phase: SessionPhase = "AIMING";
  let shotCount = 0;
  let timeAccumulator = 0;
  let recentEvents: PhysicsEvent[] = [];
  let shotEvents: PhysicsEvent[] = [];

  const createInitialBalls = (seed: number): BallState[] =>
    options.initialBalls
      ? createBallsFromPlacements(options.initialBalls)
      : createStandardOpeningRack(table, physics, seed);

  let balls: BallState[] = createInitialBalls(currentSeed);

  const getSnapshot = (): SessionSnapshot => ({
    phase,
    table,
    physics,
    balls: balls.map(cloneBallSnapshot),
    shotCount,
    recentEvents: [...recentEvents],
    shotEvents: [...shotEvents],
  });

  const advanceFixedTick = (tickEvents: PhysicsEvent[]): void => {
    const stillMoving = stepPhysicsFixed(
      balls,
      physics.fixedStepSeconds,
      table,
      geometry,
      physics,
      tickEvents,
    );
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

      const cueBall = balls.find((b) => b.kind === "cue" && !b.potted);
      if (!cueBall) {
        return;
      }

      const strikeEvent = applyCueStrike(
        cueBall,
        shot.angleRad,
        shot.power,
        shot.tipOffset,
        table,
        physics,
      );

      phase = "SIMULATING";
      shotCount += 1;
      timeAccumulator = 0;
      recentEvents = [strikeEvent];
      shotEvents = [strikeEvent];
    },
    step(dtSeconds: number): SessionSnapshot {
      if (phase !== "SIMULATING" || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        recentEvents = [];
        return getSnapshot();
      }

      const stepEvents: PhysicsEvent[] = [];
      timeAccumulator += dtSeconds;
      const fixedDt = physics.fixedStepSeconds;
      while (phase === "SIMULATING" && timeAccumulator + 1e-12 >= fixedDt) {
        timeAccumulator = Math.max(0, timeAccumulator - fixedDt);
        advanceFixedTick(stepEvents);
      }

      recentEvents = stepEvents;
      if (stepEvents.length > 0) {
        shotEvents.push(...stepEvents);
      }
      return getSnapshot();
    },
    runUntilSettled(maxSimSeconds = DEFAULT_MAX_SETTLE_SECONDS): SessionSnapshot {
      const maxSteps = Math.ceil(maxSimSeconds / physics.fixedStepSeconds);
      const accumulatedEvents: PhysicsEvent[] = [];
      let steps = 0;
      while (phase === "SIMULATING" && steps < maxSteps) {
        advanceFixedTick(accumulatedEvents);
        steps += 1;
      }
      recentEvents = accumulatedEvents;
      if (accumulatedEvents.length > 0) {
        shotEvents.push(...accumulatedEvents);
      }
      return getSnapshot();
    },
    resetRack(seed?: number): SessionSnapshot {
      if (seed !== undefined) {
        currentSeed = seed;
      }
      balls = createInitialBalls(currentSeed);
      phase = "AIMING";
      shotCount = 0;
      timeAccumulator = 0;
      recentEvents = [];
      shotEvents = [];
      return getSnapshot();
    },
  };
}
