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
  isBallLegalOn,
  isColorBall,
  resetBallKinematics,
} from "./rules";
import type {
  BallOn,
  BallSnapshot,
  BallState,
  ColorBallKind,
  CuePlacementPreview,
  FoulDecisionAction,
  NominationSource,
  PendingFoulDecision,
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

interface PreShotMissSnapshot {
  readonly balls: readonly BallSnapshot[];
  readonly ballOn: BallOn;
  readonly nominatedColor: ColorBallKind | null;
  readonly nominationSource: NominationSource;
  readonly isRespottedBlack: boolean;
  readonly isFreeBallActive: boolean;
  readonly freeBallBallId: number | null;
}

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
  let isFreeBallActive = false;
  let freeBallBallId: number | null = null;
  let pendingFoulDecision: PendingFoulDecision | null = null;
  let nominatedColor: ColorBallKind | null = null;
  let nominationSource: NominationSource = null;
  let activeShotTargetColor: ColorBallKind | null = null;
  let activeShotFreeBallId: number | null = null;
  let preShotMissSnapshot: PreShotMissSnapshot | null = null;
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
    isFreeBallActive,
    freeBallBallId,
    pendingFoulDecision,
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
      isFreeBallActive,
      freeBallBallId,
      pendingFoulDecision,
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
        freeBallBallId: activeShotFreeBallId,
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
      pendingFoulDecision = result.pendingFoulDecision;
      lastOutcome = result.outcome;
      isFreeBallActive = false;
      freeBallBallId = null;
      nominatedColor = null;
      nominationSource = null;
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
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
      if (
        mode !== "rule-break" ||
        phase !== "AIMING" ||
        isFreeBallActive ||
        ballOn.kind !== "any-color"
      ) {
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
    nominateFreeBall(ballId: number): boolean {
      if (mode !== "rule-break" || phase !== "AIMING" || !isFreeBallActive) {
        return false;
      }
      const ball = balls.find((b) => b.id === ballId && !b.potted);
      if (!ball || ball.kind === "cue" || isBallLegalOn(ball, ballOn)) {
        return false;
      }
      freeBallBallId = ball.id;
      nominatedColor = isColorBall(ball.kind) ? ball.kind : null;
      nominationSource = "manual";
      refreshCachedRules();
      return true;
    },
    resolveFoulDecision(action: FoulDecisionAction): boolean {
      if (mode !== "rule-break" || phase !== "FOUL_DECISION" || !pendingFoulDecision) {
        return false;
      }

      if (action === "continue") {
        phase = pendingFoulDecision.nextPhaseOnContinue;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        refreshCachedRules();
        return true;
      }

      if (action === "miss") {
        if (!pendingFoulDecision.canCallMiss || !preShotMissSnapshot) {
          return false;
        }
        for (const saved of preShotMissSnapshot.balls) {
          const target = balls.find((b) => b.id === saved.id);
          if (!target) continue;
          target.x = saved.x;
          target.y = saved.y;
          target.potted = saved.potted;
          resetBallKinematics(target);
          target.quat = { ...saved.quat };
        }
        ballOn = preShotMissSnapshot.ballOn;
        nominatedColor = preShotMissSnapshot.nominatedColor;
        nominationSource = preShotMissSnapshot.nominationSource;
        isRespottedBlack = preShotMissSnapshot.isRespottedBlack;
        isFreeBallActive = preShotMissSnapshot.isFreeBallActive;
        freeBallBallId = preShotMissSnapshot.freeBallBallId;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        phase = "AIMING";
        refreshCachedRules();
        return true;
      }

      if (action === "free-ball") {
        if (!pendingFoulDecision.canTakeFreeBall) {
          return false;
        }
        isFreeBallActive = true;
        freeBallBallId = null;
        nominatedColor = null;
        nominationSource = null;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        phase = "AIMING";
        refreshCachedRules();
        return true;
      }

      return false;
    },
    strike(shot: StrikeInput): void {
      if (phase !== "AIMING") {
        return;
      }
      if (!Number.isFinite(shot.angleRad) || !Number.isFinite(shot.power) || shot.power <= 0) {
        return;
      }
      // Enforce mandatory explicit nomination before striking on an active Free Ball turn
      if (mode === "rule-break" && isFreeBallActive && freeBallBallId === null) {
        return;
      }

      const cueBall = balls.find((b) => b.kind === "cue" && !b.potted);
      if (!cueBall) {
        return;
      }

      if (mode === "rule-break") {
        preShotMissSnapshot = {
          balls: balls.map(cloneBallSnapshot),
          ballOn,
          nominatedColor,
          nominationSource,
          isRespottedBlack,
          isFreeBallActive,
          freeBallBallId,
        };
      }

      activeShotTargetColor = null;
      activeShotFreeBallId = mode === "rule-break" && isFreeBallActive ? freeBallBallId : null;
      if (mode === "rule-break" && !isFreeBallActive && ballOn.kind === "any-color") {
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
      isFreeBallActive = false;
      freeBallBallId = null;
      pendingFoulDecision = null;
      nominatedColor = null;
      nominationSource = null;
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
      preShotMissSnapshot = null;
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
