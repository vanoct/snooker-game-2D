import { computeAimPreview as computeTableAimPreview } from "./aimPreview";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "./config";
import { applyCueStrike, stepPhysicsFixed } from "./physics";
import { buildTableGeometry } from "./pockets";
import { createBallsFromPlacements, createStandardOpeningRack } from "./rack";
import {
  computeRemainingPoints,
  deriveInitialBallOn,
  evaluateCueBallPlacement,
  evaluateShotRules,
  isColorBall,
  resetBallKinematics,
} from "./rules";
import type {
  BallOn,
  BallSnapshot,
  BallState,
  ColorBallKind,
  CuePlacementPreview,
  NominationSource,
  PhysicsConfig,
  PhysicsEvent,
  PracticeMode,
  PracticeSession,
  PracticeSessionOptions,
  RuleState,
  SessionPhase,
  SessionSnapshot,
  ShotRuleOutcome,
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
  const mode: PracticeMode = options.mode ?? "free-table";
  const geometry = buildTableGeometry(table);

  let currentSeed = options.seed;
  let shotCount = 0;
  let timeAccumulator = 0;
  let pendingStepEvents: PhysicsEvent[] = [];
  let recentEvents: PhysicsEvent[] = [];
  let shotEvents: PhysicsEvent[] = [];

  let highestBreak = 0;
  let frameScore = options.initialScores?.frameScore ?? 0;
  let opponentScore = options.initialScores?.opponentScore ?? 0;
  let currentBreak = 0;
  let isRespottedBlack = false;
  let nominatedColor: ColorBallKind | null = null;
  let nominationSource: NominationSource = null;
  let activeShotTargetColor: ColorBallKind | null = null;
  let lastOutcome: ShotRuleOutcome | null = null;

  const createInitialBalls = (seed: number): BallState[] =>
    options.initialBalls
      ? createBallsFromPlacements(options.initialBalls)
      : createStandardOpeningRack(table, physics, seed);

  let balls: BallState[] = createInitialBalls(currentSeed);
  let ballOn: BallOn = deriveInitialBallOn(balls);
  let phase: SessionPhase =
    mode === "rule-break" && !options.initialBalls ? "PLACING_CUE_BALL" : "AIMING";

  if (phase === "PLACING_CUE_BALL") {
    const cue = balls.find((b) => b.kind === "cue");
    if (cue) {
      cue.potted = true;
    }
  }

  let cachedRules: RuleState = Object.freeze({
    mode,
    ballOn,
    nominatedColor,
    nominationSource,
    frameScore,
    opponentScore,
    currentBreak,
    highestBreak,
    remainingPoints: computeRemainingPoints(balls, ballOn, phase, isRespottedBlack),
    redsRemaining: balls.filter((b) => b.kind === "red" && !b.potted).length,
    isRespottedBlack,
    lastOutcome,
  });

  const refreshCachedRules = (): void => {
    cachedRules = Object.freeze({
      mode,
      ballOn,
      nominatedColor,
      nominationSource,
      frameScore,
      opponentScore,
      currentBreak,
      highestBreak,
      remainingPoints: computeRemainingPoints(balls, ballOn, phase, isRespottedBlack),
      redsRemaining: balls.filter((b) => b.kind === "red" && !b.potted).length,
      isRespottedBlack,
      lastOutcome,
    });
  };

  const getSnapshot = (): SessionSnapshot => ({
    phase,
    table,
    physics,
    balls: balls.map(cloneBallSnapshot),
    shotCount,
    recentEvents: [...recentEvents],
    shotEvents: [...shotEvents],
    rules: cachedRules,
  });

  const finalizeShot = (completedShotEvents: readonly PhysicsEvent[]): void => {
    if (mode === "rule-break") {
      const result = evaluateShotRules({
        balls,
        shotEvents: completedShotEvents,
        ballOn,
        targetColorForShot: activeShotTargetColor,
        frameScore,
        opponentScore,
        currentBreak,
        highestBreak,
        isRespottedBlack,
        table,
      });

      phase = result.nextPhase;
      ballOn = result.nextBallOn;
      frameScore = result.frameScore;
      opponentScore = result.opponentScore;
      currentBreak = result.currentBreak;
      highestBreak = result.highestBreak;
      isRespottedBlack = result.isRespottedBlack;
      lastOutcome = result.outcome;
      nominatedColor = null;
      nominationSource = null;
      activeShotTargetColor = null;
      refreshCachedRules();
    } else {
      phase = "AIMING";
      refreshCachedRules();
    }
    timeAccumulator = 0;
  };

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
      finalizeShot([...shotEvents, ...tickEvents]);
    }
  };

  return {
    getSnapshot,
    computeAimPreview(angleRad: number) {
      return computeTableAimPreview(balls, angleRad, table, geometry);
    },
    previewCueBallPlacement(x: number, y: number): CuePlacementPreview {
      return evaluateCueBallPlacement(x, y, balls, table);
    },
    placeCueBall(x: number, y: number): boolean {
      if (phase !== "PLACING_CUE_BALL") {
        return false;
      }
      const preview = evaluateCueBallPlacement(x, y, balls, table);
      if (!preview.isValid) {
        return false;
      }
      const cueBall = balls.find((b) => b.kind === "cue");
      if (!cueBall) {
        return false;
      }
      cueBall.x = preview.x;
      cueBall.y = preview.y;
      resetBallKinematics(cueBall);
      cueBall.potted = false;
      phase = "AIMING";
      refreshCachedRules();
      return true;
    },
    nominateColor(color: ColorBallKind): boolean {
      if (mode !== "rule-break" || phase !== "AIMING" || ballOn.kind !== "any-color") {
        return false;
      }
      const onTable = balls.some((b) => b.kind === color && !b.potted);
      if (!onTable) {
        return false;
      }
      nominatedColor = color;
      nominationSource = "manual";
      refreshCachedRules();
      return true;
    },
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

      // Resolve effective target colour before striking on an any-color turn:
      // explicit strike arg > manual nomination > smart auto-lock along aim ray
      activeShotTargetColor = null;
      if (mode === "rule-break" && ballOn.kind === "any-color") {
        if (shot.nominatedColor && balls.some((b) => b.kind === shot.nominatedColor && !b.potted)) {
          nominatedColor = shot.nominatedColor;
          nominationSource = "manual";
          activeShotTargetColor = shot.nominatedColor;
        } else if (nominationSource === "manual" && nominatedColor !== null) {
          activeShotTargetColor = nominatedColor;
        } else {
          const preview = computeTableAimPreview(balls, shot.angleRad, table, geometry);
          if (preview && preview.hit.kind === "ball" && isColorBall(preview.hit.ballKind)) {
            nominatedColor = preview.hit.ballKind;
            nominationSource = "auto";
            activeShotTargetColor = preview.hit.ballKind;
          }
        }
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
      pendingStepEvents = [strikeEvent];
      recentEvents = [strikeEvent];
      shotEvents = [strikeEvent];
      refreshCachedRules();
    },
    step(dtSeconds: number, timeScale = 1): SessionSnapshot {
      const stepEvents: PhysicsEvent[] = pendingStepEvents;
      pendingStepEvents = [];

      const safeScale = Number.isFinite(timeScale) && timeScale > 0 ? timeScale : 1;
      if (phase !== "SIMULATING" || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        recentEvents = stepEvents;
        return getSnapshot();
      }

      const simEvents: PhysicsEvent[] = [];
      timeAccumulator += dtSeconds * safeScale;
      const fixedDt = physics.fixedStepSeconds;
      while (phase === "SIMULATING" && timeAccumulator + 1e-12 >= fixedDt) {
        timeAccumulator = Math.max(0, timeAccumulator - fixedDt);
        advanceFixedTick(simEvents);
      }

      if (simEvents.length > 0) {
        shotEvents.push(...simEvents);
        stepEvents.push(...simEvents);
      }
      recentEvents = stepEvents;
      return getSnapshot();
    },
    runUntilSettled(maxSimSeconds = DEFAULT_MAX_SETTLE_SECONDS): SessionSnapshot {
      const accumulatedEvents: PhysicsEvent[] = pendingStepEvents;
      pendingStepEvents = [];

      const simEvents: PhysicsEvent[] = [];
      const maxSteps = Math.ceil(maxSimSeconds / physics.fixedStepSeconds);
      let steps = 0;
      while (phase === "SIMULATING" && steps < maxSteps) {
        advanceFixedTick(simEvents);
        steps += 1;
      }
      if (simEvents.length > 0) {
        shotEvents.push(...simEvents);
        accumulatedEvents.push(...simEvents);
      }
      recentEvents = accumulatedEvents;
      return getSnapshot();
    },
    resetRack(seed?: number): SessionSnapshot {
      if (seed !== undefined) {
        currentSeed = seed;
      }
      balls = createInitialBalls(currentSeed);
      ballOn = deriveInitialBallOn(balls);
      phase = mode === "rule-break" && !options.initialBalls ? "PLACING_CUE_BALL" : "AIMING";
      if (phase === "PLACING_CUE_BALL") {
        const cue = balls.find((b) => b.kind === "cue");
        if (cue) {
          cue.potted = true;
        }
      }
      shotCount = 0;
      frameScore = options.initialScores?.frameScore ?? 0;
      opponentScore = options.initialScores?.opponentScore ?? 0;
      currentBreak = 0;
      isRespottedBlack = false;
      nominatedColor = null;
      nominationSource = null;
      activeShotTargetColor = null;
      lastOutcome = null;
      timeAccumulator = 0;
      pendingStepEvents = [];
      recentEvents = [];
      shotEvents = [];
      refreshCachedRules();
      return getSnapshot();
    },
  };
}
