import { computeAimPreview as computeTableAimPreview } from "./aimPreview";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "./config";
import { applyCueStrike, stepPhysicsFixed } from "./physics";
import { buildTableGeometry } from "./pockets";
import { createSeededRng } from "./prng";
import { createBallsFromPlacements, createStandardOpeningRack } from "./rack";
import {
  computeRemainingPoints,
  computeSnookersStatus,
  deriveInitialBallOn,
  evaluateCueBallPlacement,
  evaluateShotRules,
  isBallLegalOn,
  isColorBall,
  resetBallKinematics,
} from "./rules";
import { createShotTrailRecorder } from "./shotTrail";
import type {
  BallOn,
  BallShotTrail,
  BallSnapshot,
  BallState,
  ColorBallKind,
  CuePlacementPreview,
  FrameResultSummary,
  MatchBestOf,
  MatchFoulDecisionAction,
  MatchOpeningChoice,
  MatchPendingFoulDecision,
  MatchPhase,
  MatchPlayerState,
  MatchSession,
  MatchSessionOptions,
  MatchSnapshot,
  MatchState,
  NominationSource,
  PhysicsConfig,
  PhysicsEvent,
  PlayerSeat,
  PottedBallCounts,
  PottedBallKind,
  ShotRuleOutcome,
  StrikeInput,
  TableDimensions,
} from "./types";

const DEFAULT_MAX_SETTLE_SECONDS = 60;

interface MutablePlayerStats {
  readonly seat: PlayerSeat;
  readonly name: string;
  frameScore: number;
  framesWon: number;
  currentBreak: number;
  frameHighestBreak: number;
  matchHighestBreak: number;
  frameFoulPointsConceded: number;
  matchFoulPointsConceded: number;
  pottedBallCounts: Record<PottedBallKind, number>;
}

function createEmptyPottedBallCounts(): Record<PottedBallKind, number> {
  return { red: 0, yellow: 0, green: 0, brown: 0, blue: 0, pink: 0, black: 0 };
}

interface MatchPreShotSnapshot {
  readonly balls: readonly BallSnapshot[];
  readonly ballOn: BallOn;
  readonly nominatedColor: ColorBallKind | null;
  readonly nominationSource: NominationSource;
  readonly isRespottedBlack: boolean;
  readonly isFreeBallActive: boolean;
  readonly freeBallBallId: number | null;
  readonly wasSnookersRequired: boolean;
}

function cloneBallSnapshot(ball: BallState): BallSnapshot {
  return {
    ...ball,
    quat: { ...ball.quat },
  };
}

function otherSeat(seat: PlayerSeat): PlayerSeat {
  return seat === 0 ? 1 : 0;
}

function sanitizePlayerName(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed.slice(0, 16) : fallback;
}

function resolveOpeningSeat(choice: MatchOpeningChoice, seed: number): PlayerSeat {
  if (choice === 0 || choice === 1) {
    return choice;
  }
  const rng = createSeededRng(seed ^ 0x5f3759df);
  return rng() < 0.5 ? 0 : 1;
}

function freezePlayer(p: MutablePlayerStats): MatchPlayerState {
  return Object.freeze({
    seat: p.seat,
    name: p.name,
    frameScore: p.frameScore,
    framesWon: p.framesWon,
    currentBreak: p.currentBreak,
    frameHighestBreak: p.frameHighestBreak,
    matchHighestBreak: p.matchHighestBreak,
    frameFoulPointsConceded: p.frameFoulPointsConceded,
    matchFoulPointsConceded: p.matchFoulPointsConceded,
    pottedBallCounts: Object.freeze({ ...p.pottedBallCounts }) as PottedBallCounts,
  });
}

export function createMatchSession(options: MatchSessionOptions): MatchSession {
  const table: TableDimensions = Object.freeze({
    ...STANDARD_TABLE_DIMENSIONS,
    ...options.table,
  });
  const physics: PhysicsConfig = Object.freeze({
    ...DEFAULT_PHYSICS_CONFIG,
    ...options.physics,
  });
  const geometry = buildTableGeometry(table);
  const trailRecorder = createShotTrailRecorder();

  const bestOf: MatchBestOf = options.bestOf ?? 1;
  const framesToWin = Math.floor(bestOf / 2) + 1;
  const openingChoice: MatchOpeningChoice = options.openingChoice ?? 0;

  const players: [MutablePlayerStats, MutablePlayerStats] = [
    {
      seat: 0,
      name: sanitizePlayerName(options.playerNames?.[0], "玩家 1"),
      frameScore: 0,
      framesWon: 0,
      currentBreak: 0,
      frameHighestBreak: 0,
      matchHighestBreak: 0,
      frameFoulPointsConceded: 0,
      matchFoulPointsConceded: 0,
      pottedBallCounts: createEmptyPottedBallCounts(),
    },
    {
      seat: 1,
      name: sanitizePlayerName(options.playerNames?.[1], "玩家 2"),
      frameScore: 0,
      framesWon: 0,
      currentBreak: 0,
      frameHighestBreak: 0,
      matchHighestBreak: 0,
      frameFoulPointsConceded: 0,
      matchFoulPointsConceded: 0,
      pottedBallCounts: createEmptyPottedBallCounts(),
    },
  ];

  let matchSeed = options.seed;
  let frameNumber = 1;
  let breakerSeat: PlayerSeat = resolveOpeningSeat(openingChoice, matchSeed);
  let activeSeat: PlayerSeat = breakerSeat;
  let balls: BallState[] = [];
  let ballOn: BallOn = { kind: "red" };
  let phase: MatchPhase = "PLACING_CUE_BALL";
  let shotCount = 0;
  let timeAccumulator = 0;
  let pendingStepEvents: PhysicsEvent[] = [];
  let recentEvents: PhysicsEvent[] = [];
  let shotEvents: PhysicsEvent[] = [];
  let lastShotTrail: BallShotTrail[] = [];

  let nominatedColor: ColorBallKind | null = null;
  let nominationSource: NominationSource = null;
  let activeShotTargetColor: ColorBallKind | null = null;
  let activeShotFreeBallId: number | null = null;
  let preShotMissSnapshot: MatchPreShotSnapshot | null = null;
  let isRespottedBlack = false;
  let respottedBlackTossWinner: PlayerSeat | null = null;
  let isFreeBallActive = false;
  let freeBallBallId: number | null = null;
  let pendingFoulDecision: MatchPendingFoulDecision | null = null;
  let lastOutcome: ShotRuleOutcome | null = null;
  let lastFrameSummary: FrameResultSummary | null = null;
  let frameHistory: FrameResultSummary[] = [];
  let matchWinnerSeat: PlayerSeat | null = null;

  const getCurrentSnookers = (targetPhase: MatchPhase) => {
    const isFrameEnded = targetPhase === "FRAME_OVER" || targetPhase === "MATCH_OVER";
    const remainingPoints = computeRemainingPoints(balls, ballOn, targetPhase, isRespottedBlack);
    return {
      remainingPoints,
      snookers: computeSnookersStatus(
        [players[0].frameScore, players[1].frameScore],
        remainingPoints,
        isFrameEnded,
      ),
    };
  };

  const buildMatchState = (): MatchState => {
    const { remainingPoints, snookers } = getCurrentSnookers(phase);
    return Object.freeze({
      bestOf,
      framesToWin,
      frameNumber,
      breakerSeat,
      activeSeat,
      players: Object.freeze([freezePlayer(players[0]), freezePlayer(players[1])] as const),
      ballOn,
      nominatedColor,
      nominationSource,
      remainingPoints,
      redsRemaining: balls.filter((b) => b.kind === "red" && !b.potted).length,
      snookers,
      isRespottedBlack,
      respottedBlackTossWinner,
      isFreeBallActive,
      freeBallBallId,
      pendingFoulDecision,
      lastOutcome,
      lastFrameSummary,
      frameHistory: [...frameHistory],
      matchWinnerSeat,
    });
  };

  let cachedMatchState: MatchState;

  const refreshCachedMatch = (): void => {
    cachedMatchState = buildMatchState();
  };

  const setupFrame = (
    nextFrameNumber: number,
    nextBreakerSeat: PlayerSeat,
    useInitialCustomSetup: boolean,
  ): void => {
    frameNumber = nextFrameNumber;
    breakerSeat = nextBreakerSeat;
    activeSeat = nextBreakerSeat;

    players[0].frameScore = useInitialCustomSetup ? (options.initialScores?.[0] ?? 0) : 0;
    players[1].frameScore = useInitialCustomSetup ? (options.initialScores?.[1] ?? 0) : 0;
    players[0].currentBreak = 0;
    players[1].currentBreak = 0;
    players[0].frameHighestBreak = 0;
    players[1].frameHighestBreak = 0;
    players[0].frameFoulPointsConceded = 0;
    players[1].frameFoulPointsConceded = 0;
    players[0].pottedBallCounts = createEmptyPottedBallCounts();
    players[1].pottedBallCounts = createEmptyPottedBallCounts();

    const frameRackSeed = matchSeed + frameNumber * 131;
    balls =
      useInitialCustomSetup && options.initialBalls
        ? createBallsFromPlacements(options.initialBalls)
        : createStandardOpeningRack(table, physics, frameRackSeed);
    ballOn = deriveInitialBallOn(balls);
    phase = useInitialCustomSetup && options.initialBalls ? "AIMING" : "PLACING_CUE_BALL";
    if (phase === "PLACING_CUE_BALL") {
      const cue = balls.find((b) => b.kind === "cue");
      if (cue) {
        cue.potted = true;
      }
    }

    shotCount = 0;
    timeAccumulator = 0;
    pendingStepEvents = [];
    recentEvents = [];
    shotEvents = [];
    lastShotTrail = [];
    trailRecorder.clear();

    nominatedColor = null;
    nominationSource = null;
    activeShotTargetColor = null;
    activeShotFreeBallId = null;
    preShotMissSnapshot = null;
    isRespottedBlack = false;
    respottedBlackTossWinner = null;
    isFreeBallActive = false;
    freeBallBallId = null;
    pendingFoulDecision = null;
    lastOutcome = null;
    lastFrameSummary = null;
    refreshCachedMatch();
  };

  setupFrame(1, breakerSeat, true);

  const getSnapshot = (): MatchSnapshot => ({
    phase,
    table,
    physics,
    balls: balls.map(cloneBallSnapshot),
    shotCount,
    recentEvents: [...recentEvents],
    shotEvents: [...shotEvents],
    lastShotTrail,
    match: cachedMatchState,
  });

  const completeFrame = (
    winnerSeat: PlayerSeat,
    reason: FrameResultSummary["reason"],
  ): void => {
    players[0].currentBreak = 0;
    players[1].currentBreak = 0;
    players[winnerSeat].framesWon += 1;

    const summary: FrameResultSummary = Object.freeze({
      frameNumber,
      winnerSeat,
      reason,
      scores: [players[0].frameScore, players[1].frameScore] as const,
      highestBreaks: [players[0].frameHighestBreak, players[1].frameHighestBreak] as const,
      foulPointsConceded: [
        players[0].frameFoulPointsConceded,
        players[1].frameFoulPointsConceded,
      ] as const,
    });
    lastFrameSummary = summary;
    frameHistory = [...frameHistory, summary];
    pendingFoulDecision = null;
    isFreeBallActive = false;
    freeBallBallId = null;
    nominatedColor = null;
    nominationSource = null;

    if (players[winnerSeat].framesWon >= framesToWin) {
      matchWinnerSeat = winnerSeat;
      phase = "MATCH_OVER";
    } else {
      phase = "FRAME_OVER";
    }
    refreshCachedMatch();
  };

  const finalizeShot = (completedShotEvents: readonly PhysicsEvent[]): void => {
    lastShotTrail = trailRecorder.commit(balls);

    const strikerSeat = activeSeat;
    const oppSeat = otherSeat(strikerSeat);
    const striker = players[strikerSeat];
    const opponent = players[oppSeat];
    const wasRespottedBlack = isRespottedBlack;

    const result = evaluateShotRules({
      balls,
      shotEvents: completedShotEvents,
      ballOn,
      targetColorForShot: activeShotTargetColor,
      freeBallBallId: activeShotFreeBallId,
      frameScore: striker.frameScore,
      opponentScore: opponent.frameScore,
      currentBreak: striker.currentBreak,
      highestBreak: striker.frameHighestBreak,
      isRespottedBlack,
      table,
    });

    striker.frameScore = result.frameScore;
    opponent.frameScore = result.opponentScore;
    striker.currentBreak = result.currentBreak;
    if (result.highestBreak > striker.frameHighestBreak) {
      striker.frameHighestBreak = result.highestBreak;
    }
    if (striker.frameHighestBreak > striker.matchHighestBreak) {
      striker.matchHighestBreak = striker.frameHighestBreak;
    }
    if (result.outcome.isFoul) {
      striker.frameFoulPointsConceded += result.outcome.foulPoints;
      striker.matchFoulPointsConceded += result.outcome.foulPoints;
    } else {
      for (const kind of result.outcome.pottedKinds) {
        if (kind !== "cue") {
          striker.pottedBallCounts[kind] += 1;
        }
      }
    }

    ballOn = result.nextBallOn;
    isRespottedBlack = result.isRespottedBlack;
    lastOutcome = result.outcome;
    isFreeBallActive = false;
    freeBallBallId = null;
    nominatedColor = null;
    nominationSource = null;
    activeShotTargetColor = null;
    activeShotFreeBallId = null;
    timeAccumulator = 0;

    if (result.outcome.frameEnded) {
      const winnerSeat: PlayerSeat =
        wasRespottedBlack && result.outcome.isFoul
          ? oppSeat
          : players[0].frameScore >= players[1].frameScore
            ? 0
            : 1;
      completeFrame(winnerSeat, wasRespottedBlack ? "respotted-black" : "cleared");
      return;
    }

    if (result.outcome.enteredRespottedBlack) {
      const tossRng = createSeededRng(matchSeed ^ (frameNumber * 977 + shotCount * 31));
      const tossWinner: PlayerSeat = tossRng() < 0.5 ? 0 : 1;
      respottedBlackTossWinner = tossWinner;
      activeSeat = tossWinner;
      pendingFoulDecision = null;
      players[0].currentBreak = 0;
      players[1].currentBreak = 0;
      phase = "PLACING_CUE_BALL";
      refreshCachedMatch();
      return;
    }

    if (result.outcome.isFoul) {
      const cuePotted = completedShotEvents.some(
        (ev) => ev.kind === "pot" && balls.find((b) => b.id === ev.ballId)?.kind === "cue",
      );
      const { snookers: snookersAfter } = getCurrentSnookers("FOUL_DECISION");
      const snookersBlockedMiss =
        (preShotMissSnapshot?.wasSnookersRequired ?? false) || snookersAfter.isRequired;
      pendingFoulDecision = {
        offenderSeat: strikerSeat,
        decisionSeat: oppSeat,
        canCallMiss: Boolean(result.pendingFoulDecision?.canCallMiss) && !snookersBlockedMiss,
        canTakeFreeBall: Boolean(result.pendingFoulDecision?.canTakeFreeBall),
        nextPhaseOnContinue: cuePotted ? "PLACING_CUE_BALL" : "AIMING",
        eligibleFreeBallIds: result.pendingFoulDecision?.eligibleFreeBallIds ?? [],
      };
      phase = "FOUL_DECISION";
      refreshCachedMatch();
      return;
    }

    if (result.outcome.pointsScored > 0) {
      // Legal pot: same player continues break
      activeSeat = strikerSeat;
      phase = "AIMING";
    } else {
      // Legal non-pot: clean turn switch to opponent
      striker.currentBreak = 0;
      activeSeat = oppSeat;
      phase = "AIMING";
    }
    refreshCachedMatch();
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
      refreshCachedMatch();
      return true;
    },
    nominateColor(color: ColorBallKind): boolean {
      if (phase !== "AIMING" || isFreeBallActive || ballOn.kind !== "any-color") {
        return false;
      }
      if (!balls.some((b) => b.kind === color && !b.potted)) {
        return false;
      }
      nominatedColor = color;
      nominationSource = "manual";
      refreshCachedMatch();
      return true;
    },
    nominateFreeBall(ballId: number): boolean {
      if (phase !== "AIMING" || !isFreeBallActive) {
        return false;
      }
      const ball = balls.find((b) => b.id === ballId && !b.potted);
      if (!ball || ball.kind === "cue" || isBallLegalOn(ball, ballOn)) {
        return false;
      }
      freeBallBallId = ball.id;
      nominatedColor = isColorBall(ball.kind) ? ball.kind : null;
      nominationSource = "manual";
      refreshCachedMatch();
      return true;
    },
    resolveFoulDecision(action: MatchFoulDecisionAction): boolean {
      if (phase !== "FOUL_DECISION" || !pendingFoulDecision) {
        return false;
      }
      if (action === "take-turn" || action === "play-again") {
        activeSeat =
          action === "take-turn"
            ? pendingFoulDecision.decisionSeat
            : pendingFoulDecision.offenderSeat;
        phase = pendingFoulDecision.nextPhaseOnContinue;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        isFreeBallActive = false;
        freeBallBallId = null;
        refreshCachedMatch();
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
        activeSeat = pendingFoulDecision.offenderSeat;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        phase = "AIMING";
        refreshCachedMatch();
        return true;
      }
      if (action === "free-ball") {
        if (!pendingFoulDecision.canTakeFreeBall) {
          return false;
        }
        activeSeat = pendingFoulDecision.decisionSeat;
        isFreeBallActive = true;
        freeBallBallId = null;
        nominatedColor = null;
        nominationSource = null;
        pendingFoulDecision = null;
        preShotMissSnapshot = null;
        phase = "AIMING";
        refreshCachedMatch();
        return true;
      }
      return false;
    },
    concedeFrame(concedingSeat?: PlayerSeat): boolean {
      if (phase === "SIMULATING" || phase === "FRAME_OVER" || phase === "MATCH_OVER") {
        return false;
      }
      const allowedSeat =
        phase === "FOUL_DECISION" && pendingFoulDecision
          ? pendingFoulDecision.decisionSeat
          : activeSeat;
      if (concedingSeat !== undefined && concedingSeat !== allowedSeat) {
        return false;
      }
      completeFrame(otherSeat(allowedSeat), "conceded");
      return true;
    },
    startNextFrame(): boolean {
      if (phase !== "FRAME_OVER") {
        return false;
      }
      setupFrame(frameNumber + 1, otherSeat(breakerSeat), false);
      return true;
    },
    rematch(seed?: number): MatchSnapshot {
      if (seed !== undefined) {
        matchSeed = seed;
      }
      players[0].framesWon = 0;
      players[1].framesWon = 0;
      players[0].matchHighestBreak = 0;
      players[1].matchHighestBreak = 0;
      players[0].matchFoulPointsConceded = 0;
      players[1].matchFoulPointsConceded = 0;
      frameHistory = [];
      matchWinnerSeat = null;
      const firstBreaker = resolveOpeningSeat(openingChoice, matchSeed);
      setupFrame(1, firstBreaker, false);
      return getSnapshot();
    },
    strike(shot: StrikeInput): void {
      if (phase !== "AIMING") {
        return;
      }
      if (!Number.isFinite(shot.angleRad) || !Number.isFinite(shot.power) || shot.power <= 0) {
        return;
      }
      if (isFreeBallActive && freeBallBallId === null) {
        return;
      }
      const cueBall = balls.find((b) => b.kind === "cue" && !b.potted);
      if (!cueBall) {
        return;
      }

      const { snookers: snookersBefore } = getCurrentSnookers(phase);
      preShotMissSnapshot = {
        balls: balls.map(cloneBallSnapshot),
        ballOn,
        nominatedColor,
        nominationSource,
        isRespottedBlack,
        isFreeBallActive,
        freeBallBallId,
        wasSnookersRequired: snookersBefore.isRequired,
      };

      activeShotTargetColor = null;
      activeShotFreeBallId = isFreeBallActive ? freeBallBallId : null;
      if (!isFreeBallActive && ballOn.kind === "any-color") {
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
      refreshCachedMatch();
    },
    step(dtSeconds: number, timeScale = 1): MatchSnapshot {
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
    runUntilSettled(maxSimSeconds = DEFAULT_MAX_SETTLE_SECONDS): MatchSnapshot {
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
  };
}
