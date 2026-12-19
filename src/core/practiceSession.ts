import { computeAimPreview as computeTableAimPreview } from "./aimPreview";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "./config";
import { isEscapeDrillId } from "./escapeDrills";
import { applyCueStrike, stepPhysicsFixed } from "./physics";
import { buildTableGeometry } from "./pockets";
import { createBallsFromPlacements, createPresetRack } from "./rack";
import {
  computeRemainingPoints,
  deriveInitialBallOn,
  evaluateCueBallPlacement,
  evaluateFreeTableBallPlacement,
  evaluateShotRules,
  findDefaultDZonePlacement,
  findLegalTablePlacement,
  isBallLegalOn,
  isColorBall,
  resetBallKinematics,
} from "./rules";
import { createShotTrailRecorder } from "./shotTrail";
import type {
  BallOn,
  BallPlacementPreview,
  BallShotTrail,
  BallSnapshot,
  BallState,
  ColorBallKind,
  CuePlacementPreview,
  FoulDecisionAction,
  LastShotInput,
  NominationSource,
  PendingFoulDecision,
  PhysicsConfig,
  PhysicsEvent,
  PracticeMode,
  PracticeSession,
  PracticeSessionOptions,
  RackPresetId,
  RuleState,
  SessionPhase,
  SessionSnapshot,
  ShotRuleOutcome,
  StrikeInput,
  TableDimensions,
  UndoResult,
} from "./types";

const DEFAULT_MAX_SETTLE_SECONDS = 60;
const MAX_UNDO_DEPTH = 50;

interface PreShotMissSnapshot {
  readonly balls: readonly BallSnapshot[];
  readonly ballOn: BallOn;
  readonly nominatedColor: ColorBallKind | null;
  readonly nominationSource: NominationSource;
  readonly isRespottedBlack: boolean;
  readonly isFreeBallActive: boolean;
  readonly freeBallBallId: number | null;
}

interface UndoEntry {
  readonly mode: PracticeMode;
  readonly tableState: PreShotMissSnapshot;
  readonly shotCount: number;
  readonly frameScore: number;
  readonly opponentScore: number;
  readonly currentBreak: number;
  readonly highestBreak: number;
  readonly pendingFoulDecision: PendingFoulDecision | null;
  readonly preShotMissSnapshot: PreShotMissSnapshot | null;
  readonly lastOutcome: ShotRuleOutcome | null;
  readonly lastShotTrail: readonly BallShotTrail[];
  readonly shotInput: LastShotInput;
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
  let mode: PracticeMode = options.mode ?? "free-table";
  let activePreset: RackPresetId = options.preset ?? "standard";
  const geometry = buildTableGeometry(table);
  const trailRecorder = createShotTrailRecorder();

  let currentSeed = options.seed;
  let shotCount = 0;
  let timeAccumulator = 0;
  let pendingStepEvents: PhysicsEvent[] = [];
  let recentEvents: PhysicsEvent[] = [];
  let shotEvents: PhysicsEvent[] = [];
  let undoStack: UndoEntry[] = [];
  let lastShotTrail: BallShotTrail[] = [];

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
  let activeShotMode: PracticeMode = mode;
  let activeShotTargetColor: ColorBallKind | null = null;
  let activeShotFreeBallId: number | null = null;
  let preShotMissSnapshot: PreShotMissSnapshot | null = null;
  let lastOutcome: ShotRuleOutcome | null = null;

  const createInitialBalls = (seed: number, preset: RackPresetId, useCustomInitial: boolean): BallState[] =>
    useCustomInitial && options.initialBalls
      ? createBallsFromPlacements(options.initialBalls)
      : createPresetRack(preset, table, physics, seed);

  const prepareRackStart = (
    rackBalls: BallState[],
    preset: RackPresetId,
    useCustomInitial: boolean,
  ): { phase: SessionPhase; isFullTableCuePlacement: boolean } => {
    const isFixedEscapeDrill = isEscapeDrillId(preset);
    const phase: SessionPhase =
      mode === "rule-break" && !useCustomInitial && !isFixedEscapeDrill
        ? "PLACING_CUE_BALL"
        : "AIMING";
    if (phase === "PLACING_CUE_BALL") {
      const cue = rackBalls.find((b) => b.kind === "cue");
      if (cue) {
        cue.potted = true;
      }
    }
    return {
      phase,
      isFullTableCuePlacement: phase === "PLACING_CUE_BALL" && preset !== "standard",
    };
  };

  let balls: BallState[] = createInitialBalls(currentSeed, activePreset, Boolean(options.initialBalls));
  let ballOn: BallOn = deriveInitialBallOn(balls);
  let { phase, isFullTableCuePlacement } = prepareRackStart(
    balls, activePreset, Boolean(options.initialBalls),
  );

  const buildRuleState = (): RuleState =>
    Object.freeze({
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

  let cachedRules: RuleState = buildRuleState();

  const refreshCachedRules = (): void => {
    cachedRules = buildRuleState();
  };

  const getSnapshot = (): SessionSnapshot => ({
    phase,
    cuePlacementArea: phase === "PLACING_CUE_BALL"
      ? (isFullTableCuePlacement ? "full-table" : "d-zone")
      : null,
    table,
    physics,
    balls: balls.map(cloneBallSnapshot),
    shotCount,
    recentEvents: [...recentEvents],
    shotEvents: [...shotEvents],
    rules: cachedRules,
    activePreset,
    canUndo: undoStack.length > 0,
    undoDepth: undoStack.length,
    lastShotTrail,
  });

  const previewCueBallPlacement = (x: number, y: number): CuePlacementPreview =>
    isFullTableCuePlacement
      ? evaluateFreeTableBallPlacement(0, x, y, balls, table, geometry, physics.pocketFallPullMargin)
      : evaluateCueBallPlacement(x, y, balls, table);

  const restoreBallsFromSnapshots = (savedBalls: readonly BallSnapshot[]): void => {
    for (const saved of savedBalls) {
      const target = balls.find((b) => b.id === saved.id);
      if (!target) continue;
      target.x = saved.x;
      target.y = saved.y;
      target.potted = saved.potted;
      resetBallKinematics(target);
      target.quat = { ...saved.quat };
    }
  };

  const finalizeShot = (completedShotEvents: readonly PhysicsEvent[]): void => {
    // Capture final trail endpoints BEFORE rule respot relocates any potted colours
    lastShotTrail = trailRecorder.commit(balls);

    if (mode === "rule-break" && activeShotMode === "rule-break") {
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
    } else if (mode === "rule-break") {
      // Shot began in free-table and player switched to rule-break mid-roll:
      // settle cleanly into rule-break without applying stale foul rules to an in-flight free-table shot.
      ballOn = deriveInitialBallOn(balls);
      currentBreak = 0;
      isRespottedBlack = false;
      isFreeBallActive = false;
      freeBallBallId = null;
      nominatedColor = null;
      nominationSource = null;
      pendingFoulDecision = null;
      preShotMissSnapshot = null;
      lastOutcome = null;
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
      const cue = balls.find((b) => b.kind === "cue");
      phase = !cue || cue.potted ? "PLACING_CUE_BALL" : "AIMING";
      refreshCachedRules();
    } else {
      isFreeBallActive = false;
      freeBallBallId = null;
      nominatedColor = null;
      nominationSource = null;
      pendingFoulDecision = null;
      preShotMissSnapshot = null;
      lastOutcome = null;
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
      phase = "AIMING";
      refreshCachedRules();
    }
    timeAccumulator = 0;
  };

  const advanceFixedTick = (tickEvents: PhysicsEvent[]): void => {
    const preLen = tickEvents.length;
    const stillMoving = stepPhysicsFixed(
      balls,
      physics.fixedStepSeconds,
      table,
      geometry,
      physics,
      tickEvents,
    );
    const stepSubEvents = tickEvents.length > preLen ? tickEvents.slice(preLen) : [];
    trailRecorder.sample(balls, stepSubEvents);
    if (!stillMoving) {
      finalizeShot([...shotEvents, ...tickEvents]);
    }
  };

  const resetTableStateForRack = (
    nextPreset: RackPresetId,
    seed: number,
    useCustomInitial: boolean,
  ): SessionSnapshot => {
    const rackBalls = createInitialBalls(seed, nextPreset, useCustomInitial);
    const rackStart = prepareRackStart(rackBalls, nextPreset, useCustomInitial);
    activePreset = nextPreset;
    currentSeed = seed;
    balls = rackBalls;
    ballOn = deriveInitialBallOn(balls);
    ({ phase, isFullTableCuePlacement } = rackStart);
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
    undoStack = [];
    lastShotTrail = [];
    trailRecorder.clear();
    timeAccumulator = 0;
    pendingStepEvents = [];
    recentEvents = [];
    shotEvents = [];
    refreshCachedRules();
    return getSnapshot();
  };

  return {
    getSnapshot,
    setMode(nextMode: PracticeMode): SessionSnapshot {
      if (nextMode === mode) {
        return getSnapshot();
      }
      mode = nextMode;
      pendingFoulDecision = null;
      isFreeBallActive = false;
      freeBallBallId = null;
      nominatedColor = null;
      nominationSource = null;
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
      preShotMissSnapshot = null;

      if (phase !== "SIMULATING") {
        if (mode === "free-table") {
          const cue = balls.find((b) => b.kind === "cue");
          if (cue && cue.potted) {
            const preferred = isFullTableCuePlacement
              ? cue
              : findDefaultDZonePlacement(balls, table);
            const preview = evaluateFreeTableBallPlacement(
              cue.id, preferred.x, preferred.y, balls, table, geometry, physics.pocketFallPullMargin,
            );
            const position = preview.isValid ? preview : findLegalTablePlacement(
              cue.id, cue.x, cue.y, balls, table, geometry, physics.pocketFallPullMargin,
            );
            if (position) {
              cue.x = position.x;
              cue.y = position.y;
              resetBallKinematics(cue);
              cue.potted = false;
            }
          }
          lastOutcome = null;
          phase = "AIMING";
        } else {
          ballOn = deriveInitialBallOn(balls);
          currentBreak = 0;
          isRespottedBlack = false;
          lastOutcome = null;
          const cue = balls.find((b) => b.kind === "cue");
          phase = !cue || cue.potted ? "PLACING_CUE_BALL" : "AIMING";
        }
      }

      isFullTableCuePlacement = false;
      refreshCachedRules();
      return getSnapshot();
    },
    loadPreset(preset: RackPresetId, seed?: number): SessionSnapshot {
      return resetTableStateForRack(preset, seed ?? currentSeed, false);
    },
    computeAimPreview(angleRad: number) {
      return computeTableAimPreview(balls, angleRad, table, geometry);
    },
    previewCueBallPlacement,
    placeCueBall(x: number, y: number): boolean {
      if (phase !== "PLACING_CUE_BALL") {
        return false;
      }
      const preview = previewCueBallPlacement(x, y);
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
      isFullTableCuePlacement = false;
      refreshCachedRules();
      return true;
    },
    previewBallPlacement(ballId: number, x: number, y: number): BallPlacementPreview {
      return evaluateFreeTableBallPlacement(
        ballId,
        x,
        y,
        balls,
        table,
        geometry,
        physics.pocketFallPullMargin,
      );
    },
    placeBall(ballId: number, x: number, y: number): boolean {
      if (mode !== "free-table" || phase !== "AIMING") {
        return false;
      }
      const ball = balls.find((b) => b.id === ballId);
      if (!ball) {
        return false;
      }
      const preview = evaluateFreeTableBallPlacement(
        ballId,
        x,
        y,
        balls,
        table,
        geometry,
        physics.pocketFallPullMargin,
      );
      if (!preview.isValid) {
        return false;
      }
      ball.x = preview.x;
      ball.y = preview.y;
      resetBallKinematics(ball);
      ball.potted = false;
      ballOn = deriveInitialBallOn(balls);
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
        restoreBallsFromSnapshots(preShotMissSnapshot.balls);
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
    undo(): UndoResult | null {
      const entry = undoStack.pop();
      if (!entry) {
        return null;
      }

      restoreBallsFromSnapshots(entry.tableState.balls);
      shotCount = entry.shotCount;
      lastShotTrail = [...entry.lastShotTrail];
      trailRecorder.clear();
      activeShotTargetColor = null;
      activeShotFreeBallId = null;
      timeAccumulator = 0;
      pendingStepEvents = [];
      recentEvents = [];
      shotEvents = [];

      if (mode === "rule-break" && entry.mode === "rule-break") {
        ballOn = entry.tableState.ballOn;
        nominatedColor = entry.tableState.nominatedColor;
        nominationSource = entry.tableState.nominationSource;
        frameScore = entry.frameScore;
        opponentScore = entry.opponentScore;
        currentBreak = entry.currentBreak;
        highestBreak = entry.highestBreak;
        isRespottedBlack = entry.tableState.isRespottedBlack;
        isFreeBallActive = entry.tableState.isFreeBallActive;
        freeBallBallId = entry.tableState.freeBallBallId;
        pendingFoulDecision = entry.pendingFoulDecision;
        preShotMissSnapshot = entry.preShotMissSnapshot;
        lastOutcome = entry.lastOutcome;
      } else if (mode === "rule-break") {
        // Cross-mode undo from a free-table shot while now in rule-break: keep rule state consistent
        ballOn = deriveInitialBallOn(balls);
        nominatedColor = null;
        nominationSource = null;
        currentBreak = 0;
        isRespottedBlack = false;
        isFreeBallActive = false;
        freeBallBallId = null;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        lastOutcome = null;
      } else {
        // Free-table mode never restores rule-break Free Ball / foul / break interruptions
        ballOn = deriveInitialBallOn(balls);
        nominatedColor = null;
        nominationSource = null;
        isRespottedBlack = false;
        isFreeBallActive = false;
        freeBallBallId = null;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        lastOutcome = null;
      }

      phase = "AIMING";
      isFullTableCuePlacement = false;
      refreshCachedRules();

      return {
        restoredShot: {
          angleRad: entry.shotInput.angleRad,
          power: entry.shotInput.power,
          tipOffset: { ...entry.shotInput.tipOffset },
        },
        snapshot: getSnapshot(),
      };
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

      const tableStateSnapshot: PreShotMissSnapshot = {
        balls: balls.map(cloneBallSnapshot),
        ballOn,
        nominatedColor,
        nominationSource,
        isRespottedBlack,
        isFreeBallActive,
        freeBallBallId,
      };
      const clampedPower = Math.min(1, Math.max(0, shot.power));
      const normalizedTipOffset = {
        x: shot.tipOffset?.x ?? 0,
        y: shot.tipOffset?.y ?? 0,
      };

      undoStack.push({
        mode,
        tableState: tableStateSnapshot,
        shotCount,
        frameScore,
        opponentScore,
        currentBreak,
        highestBreak,
        pendingFoulDecision,
        preShotMissSnapshot,
        lastOutcome,
        lastShotTrail: [...lastShotTrail],
        shotInput: {
          angleRad: shot.angleRad,
          power: clampedPower,
          tipOffset: normalizedTipOffset,
        },
      });
      if (undoStack.length > MAX_UNDO_DEPTH) {
        undoStack.shift();
      }

      activeShotMode = mode;
      if (mode === "rule-break") {
        preShotMissSnapshot = tableStateSnapshot;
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

      trailRecorder.start(balls);
      lastShotTrail = [];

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
      return resetTableStateForRack(
        activePreset,
        seed ?? currentSeed,
        Boolean(options.initialBalls),
      );
    },
  };
}
