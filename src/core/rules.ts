import { getTableSpots } from "./config";
import { IDENTITY_QUAT } from "./quat";
import type {
  BallKind,
  BallOn,
  BallState,
  ColorBallKind,
  CuePlacementPreview,
  PhysicsEvent,
  SessionPhase,
  ShotRuleOutcome,
  TableDimensions,
} from "./types";

export const COLOR_ORDER_ASC: readonly ColorBallKind[] = [
  "yellow",
  "green",
  "brown",
  "blue",
  "pink",
  "black",
];

export const COLOR_ORDER_DESC: readonly ColorBallKind[] = [
  "black",
  "pink",
  "blue",
  "brown",
  "green",
  "yellow",
];

export const COLOR_POINTS: Record<ColorBallKind, number> = {
  yellow: 2,
  green: 3,
  brown: 4,
  blue: 5,
  pink: 6,
  black: 7,
};

export const COLOR_LABELS_ZH: Record<ColorBallKind, string> = {
  yellow: "黄球",
  green: "绿球",
  brown: "棕球",
  blue: "蓝球",
  pink: "粉球",
  black: "黑球",
};

/** Minimum non-overlapping center distance required by spec: 2R + 0.5 mm */
export const PLACEMENT_CLEARANCE_GAP_METERS = 0.0005;
const RESPOT_SCAN_STEP_METERS = 0.0005;

export function isColorBall(kind: BallKind): kind is ColorBallKind {
  return kind !== "cue" && kind !== "red";
}

export function ballKindPoints(kind: BallKind): number {
  if (kind === "cue") return 0;
  if (kind === "red") return 1;
  return COLOR_POINTS[kind];
}

export function clampPointToDZone(
  rawX: number,
  rawY: number,
  table: TableDimensions,
): { readonly x: number; readonly y: number } {
  const cx = table.baulkLineX;
  const cy = table.height * 0.5;
  const safeX = Number.isFinite(rawX) ? rawX : cx;
  const safeY = Number.isFinite(rawY) ? rawY : cy;

  let x = Math.min(safeX, cx);
  let y = safeY;

  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > table.dZoneRadius && dist > 1e-12) {
    const scale = table.dZoneRadius / dist;
    x = cx + dx * scale;
    y = cy + dy * scale;
  }

  return {
    x: Math.max(table.ballRadius, Math.min(cx, x)),
    y: Math.max(table.ballRadius, Math.min(table.height - table.ballRadius, y)),
  };
}

export function evaluateCueBallPlacement(
  rawX: number,
  rawY: number,
  balls: readonly BallState[],
  table: TableDimensions,
): CuePlacementPreview {
  const clamped = clampPointToDZone(rawX, rawY, table);
  const minCenterDist = 2 * table.ballRadius + PLACEMENT_CLEARANCE_GAP_METERS;
  const blockingBallIds: number[] = [];

  for (const ball of balls) {
    if (ball.potted || ball.kind === "cue") {
      continue;
    }
    const dist = Math.hypot(clamped.x - ball.x, clamped.y - ball.y);
    if (dist < minCenterDist - 1e-9) {
      blockingBallIds.push(ball.id);
    }
  }

  return {
    x: clamped.x,
    y: clamped.y,
    isValid: blockingBallIds.length === 0,
    blockingBallIds,
  };
}

export function findDefaultDZonePlacement(
  balls: readonly BallState[],
  table: TableDimensions,
): { readonly x: number; readonly y: number } {
  const centerY = table.height * 0.5;
  // Pro opening break position: right on baulk line between brown and yellow
  const candidates: readonly (readonly [number, number])[] = [
    [table.baulkLineX - 0.002, centerY + table.dZoneRadius * 0.62],
    [table.baulkLineX - 0.002, centerY - table.dZoneRadius * 0.62],
    [table.baulkLineX - table.dZoneRadius * 0.5, centerY],
    [table.baulkLineX - table.dZoneRadius * 0.45, centerY + table.dZoneRadius * 0.45],
    [table.baulkLineX - table.dZoneRadius * 0.45, centerY - table.dZoneRadius * 0.45],
  ];

  for (const [cx, cy] of candidates) {
    const check = evaluateCueBallPlacement(cx, cy, balls, table);
    if (check.isValid) {
      return { x: check.x, y: check.y };
    }
  }

  // Deterministic grid scan inside D-Zone if all presets are blocked
  for (let dx = 0; dx <= table.dZoneRadius; dx += 0.02) {
    for (let dy = -table.dZoneRadius; dy <= table.dZoneRadius; dy += 0.02) {
      if (dx * dx + dy * dy > table.dZoneRadius * table.dZoneRadius) {
        continue;
      }
      const check = evaluateCueBallPlacement(
        table.baulkLineX - dx,
        centerY + dy,
        balls,
        table,
      );
      if (check.isValid) {
        return { x: check.x, y: check.y };
      }
    }
  }

  return { x: table.baulkLineX - 0.002, y: centerY + table.dZoneRadius * 0.62 };
}

function isSpotClear(
  x: number,
  y: number,
  balls: readonly BallState[],
  ignoreBallId: number,
  table: TableDimensions,
): boolean {
  const r = table.ballRadius;
  if (x < r - 1e-9 || x > table.width - r + 1e-9 || y < r - 1e-9 || y > table.height - r + 1e-9) {
    return false;
  }
  const minDist = 2 * r + PLACEMENT_CLEARANCE_GAP_METERS;
  for (const ball of balls) {
    if (ball.potted || ball.id === ignoreBallId) {
      continue;
    }
    if (Math.hypot(x - ball.x, y - ball.y) < minDist - 1e-9) {
      return false;
    }
  }
  return true;
}

/**
 * WPBSA three-step colour respot algorithm:
 * 1. Own spot if unoccupied.
 * 2. Highest-value unoccupied colour spot (black -> pink -> blue -> brown -> green -> yellow).
 * 3. Nearest clear position along the longitudinal line toward the top cushion (+x);
 *    if no room on the top-cushion side, nearest clear position toward the baulk cushion (-x).
 */
export function findRespotPosition(
  color: ColorBallKind,
  balls: readonly BallState[],
  ballId: number,
  table: TableDimensions,
): { readonly x: number; readonly y: number } {
  const spots = getTableSpots(table);
  const ownSpot = spots[color];

  // Step 1: Own spot
  if (isSpotClear(ownSpot.x, ownSpot.y, balls, ballId, table)) {
    return ownSpot;
  }

  // Step 2: Highest-value unoccupied colour spot
  for (const candidateColor of COLOR_ORDER_DESC) {
    const spot = spots[candidateColor];
    if (isSpotClear(spot.x, spot.y, balls, ballId, table)) {
      return spot;
    }
  }

  // Step 3a: Along longitudinal centre line (or colour's longitudinal line) toward top cushion (+x)
  const r = table.ballRadius;
  const lineY = table.height * 0.5;
  const startX = ownSpot.x;

  for (let x = startX + RESPOT_SCAN_STEP_METERS; x <= table.width - r; x += RESPOT_SCAN_STEP_METERS) {
    if (isSpotClear(x, lineY, balls, ballId, table)) {
      return { x, y: lineY };
    }
  }

  // Step 3b: Fallback toward baulk cushion (-x) from own spot along longitudinal centre line
  for (let x = startX - RESPOT_SCAN_STEP_METERS; x >= r; x -= RESPOT_SCAN_STEP_METERS) {
    if (isSpotClear(x, lineY, balls, ballId, table)) {
      return { x, y: lineY };
    }
  }

  // Defensive fallback if centre line is completely packed
  for (let dy = 0.02; dy < table.height * 0.45; dy += 0.02) {
    for (const sign of [1, -1]) {
      const y = lineY + sign * dy;
      for (let x = table.width - r; x >= r; x -= 0.01) {
        if (isSpotClear(x, y, balls, ballId, table)) {
          return { x, y };
        }
      }
    }
  }

  return ownSpot;
}

export function respotColorBalls(
  colorsToRespot: readonly ColorBallKind[],
  balls: BallState[],
  table: TableDimensions,
): ColorBallKind[] {
  if (colorsToRespot.length === 0) {
    return [];
  }

  // WPBSA priority: when multiple colours respot simultaneously, place highest-value first
  const uniqueSorted = [...new Set(colorsToRespot)].sort(
    (a, b) => COLOR_POINTS[b] - COLOR_POINTS[a],
  );
  const respotted: ColorBallKind[] = [];

  for (const color of uniqueSorted) {
    const ball = balls.find((b) => b.kind === color);
    if (!ball) {
      continue;
    }
    const pos = findRespotPosition(color, balls, ball.id, table);
    ball.x = pos.x;
    ball.y = pos.y;
    ball.vx = 0;
    ball.vy = 0;
    ball.omegaX = 0;
    ball.omegaY = 0;
    ball.omegaZ = 0;
    ball.quat = { ...IDENTITY_QUAT };
    ball.potted = false;
    respotted.push(color);
  }

  return respotted;
}

export function findLowestColorOnTable(balls: readonly BallState[]): ColorBallKind | null {
  for (const color of COLOR_ORDER_ASC) {
    if (balls.some((b) => b.kind === color && !b.potted)) {
      return color;
    }
  }
  return null;
}

export function deriveInitialBallOn(balls: readonly BallState[]): BallOn {
  const redsRemaining = balls.filter((b) => b.kind === "red" && !b.potted).length;
  if (redsRemaining > 0) {
    return { kind: "red" };
  }
  const lowestColor = findLowestColorOnTable(balls);
  if (lowestColor !== null) {
    return { kind: "color", color: lowestColor };
  }
  return { kind: "color", color: "black" };
}

export function computeRemainingPoints(
  balls: readonly BallState[],
  ballOn: BallOn,
  phase: SessionPhase,
  isRespottedBlack: boolean,
): number {
  if (phase === "FRAME_OVER") {
    return 0;
  }
  if (isRespottedBlack) {
    return COLOR_POINTS.black;
  }

  const redsRemaining = balls.filter((b) => b.kind === "red" && !b.potted).length;
  const onTableColorsSum = balls
    .filter((b) => !b.potted && isColorBall(b.kind))
    .reduce((sum, b) => sum + b.points, 0);

  if (redsRemaining > 0) {
    const freeColorBonus = ballOn.kind === "any-color" ? COLOR_POINTS.black : 0;
    return redsRemaining * 8 + freeColorBonus + onTableColorsSum;
  }

  if (ballOn.kind === "any-color") {
    // Last red was just potted: 1 free colour (max 7) + full remaining clearance colours
    return COLOR_POINTS.black + onTableColorsSum;
  }

  return onTableColorsSum;
}

export interface ShotEvaluationContext {
  readonly balls: BallState[];
  readonly shotEvents: readonly PhysicsEvent[];
  readonly ballOn: BallOn;
  readonly targetColorForShot: ColorBallKind | null;
  readonly frameScore: number;
  readonly opponentScore: number;
  readonly currentBreak: number;
  readonly highestBreak: number;
  readonly isRespottedBlack: boolean;
  readonly table: TableDimensions;
}

export interface ShotEvaluationResult {
  readonly nextPhase: SessionPhase;
  readonly nextBallOn: BallOn;
  readonly frameScore: number;
  readonly opponentScore: number;
  readonly currentBreak: number;
  readonly highestBreak: number;
  readonly isRespottedBlack: boolean;
  readonly outcome: ShotRuleOutcome;
}

export function evaluateShotRules(ctx: ShotEvaluationContext): ShotEvaluationResult {
  const { balls, shotEvents, ballOn, targetColorForShot, table } = ctx;
  const cueBall = balls.find((b) => b.kind === "cue");
  const cueId = cueBall?.id ?? 0;

  // 1. Identify first object ball struck by cue ball
  let firstBallHit: BallState | null = null;
  for (const ev of shotEvents) {
    if (ev.kind === "ball_ball" && (ev.ballIdA === cueId || ev.ballIdB === cueId)) {
      const otherId = ev.ballIdA === cueId ? ev.ballIdB : ev.ballIdA;
      firstBallHit = balls.find((b) => b.id === otherId) ?? null;
      break;
    }
  }

  // 2. Collect all balls potted during this shot
  const pottedIds = new Set<number>();
  for (const ev of shotEvents) {
    if (ev.kind === "pot") {
      pottedIds.add(ev.ballId);
    }
  }
  const pottedBalls = [...pottedIds]
    .map((id) => balls.find((b) => b.id === id))
    .filter((b): b is BallState => b !== undefined);

  const cuePotted = pottedBalls.some((b) => b.kind === "cue");
  const pottedReds = pottedBalls.filter((b) => b.kind === "red");
  const pottedColors = pottedBalls.filter((b): b is BallState & { readonly kind: ColorBallKind } =>
    isColorBall(b.kind),
  );

  // 3. Evaluate legality and compute WPBSA compound foul value (max of 4, ball on, first hit, wrong pots)
  const foulReasons: string[] = [];
  let maxPenaltyValue = 4;

  const raisePenalty = (value: number) => {
    if (value > maxPenaltyValue) {
      maxPenaltyValue = value;
    }
  };

  if (ballOn.kind === "color") {
    raisePenalty(COLOR_POINTS[ballOn.color]);
  } else if (ballOn.kind === "any-color" && targetColorForShot !== null) {
    raisePenalty(COLOR_POINTS[targetColorForShot]);
  }

  if (cuePotted) {
    foulReasons.push("母球落袋（摔袋）");
  }

  if (firstBallHit === null) {
    foulReasons.push("未击中目标球");
  } else {
    const firstKind = firstBallHit.kind;
    if (ballOn.kind === "red") {
      if (firstKind !== "red") {
        foulReasons.push(`应先击打红球，误撞${COLOR_LABELS_ZH[firstKind as ColorBallKind]}`);
        raisePenalty(ballKindPoints(firstKind));
      }
    } else if (ballOn.kind === "any-color") {
      if (firstKind === "red") {
        foulReasons.push("彩球回合误先撞红球");
      } else if (targetColorForShot !== null && firstKind !== targetColorForShot) {
        foulReasons.push(
          `已指${COLOR_LABELS_ZH[targetColorForShot]}，误先撞${COLOR_LABELS_ZH[firstKind as ColorBallKind]}`,
        );
        raisePenalty(ballKindPoints(firstKind));
      }
    } else {
      if (firstKind !== ballOn.color) {
        const hitLabel = firstKind === "red" ? "红球" : COLOR_LABELS_ZH[firstKind as ColorBallKind];
        foulReasons.push(`应先击打${COLOR_LABELS_ZH[ballOn.color]}，误撞${hitLabel}`);
        raisePenalty(ballKindPoints(firstKind));
      }
    }
  }

  // Check potted balls against Ball On
  if (ballOn.kind === "red") {
    for (const c of pottedColors) {
      foulReasons.push(`红球回合误进${COLOR_LABELS_ZH[c.kind]}`);
      raisePenalty(c.points);
    }
  } else if (ballOn.kind === "any-color") {
    if (pottedReds.length > 0) {
      foulReasons.push("彩球回合误进红球");
    }
    const allowedColor =
      targetColorForShot ??
      (firstBallHit && isColorBall(firstBallHit.kind) ? firstBallHit.kind : null);
    if (pottedColors.length > 1) {
      foulReasons.push("彩球回合同时打进多颗彩球");
      for (const c of pottedColors) {
        raisePenalty(c.points);
      }
    } else if (pottedColors.length === 1 && allowedColor !== null && pottedColors[0].kind !== allowedColor) {
      foulReasons.push(`误进非目标彩球${COLOR_LABELS_ZH[pottedColors[0].kind]}`);
      raisePenalty(pottedColors[0].points);
    }
  } else {
    if (pottedReds.length > 0) {
      foulReasons.push("清彩阶段误进红球");
    }
    for (const c of pottedColors) {
      if (c.kind !== ballOn.color) {
        foulReasons.push(`误进非目标球${COLOR_LABELS_ZH[c.kind]}`);
        raisePenalty(c.points);
      }
    }
  }

  const isFoul = foulReasons.length > 0;
  const foulPoints = isFoul ? maxPenaltyValue : 0;

  let frameScore = ctx.frameScore;
  let opponentScore = ctx.opponentScore;
  let currentBreak = ctx.currentBreak;
  let highestBreak = ctx.highestBreak;
  let pointsScored = 0;

  if (isFoul) {
    opponentScore += foulPoints;
    currentBreak = 0;
  } else {
    if (ballOn.kind === "red" && pottedReds.length > 0) {
      pointsScored = pottedReds.length;
    } else if (ballOn.kind === "any-color" && pottedColors.length === 1) {
      pointsScored = pottedColors[0].points;
    } else if (ballOn.kind === "color" && pottedColors.length === 1 && pottedColors[0].kind === ballOn.color) {
      pointsScored = pottedColors[0].points;
    }

    if (pointsScored > 0) {
      frameScore += pointsScored;
      currentBreak += pointsScored;
      if (currentBreak > highestBreak) {
        highestBreak = currentBreak;
      }
    } else {
      currentBreak = 0;
    }
  }

  // 4. Determine respot, Re-spotted Black, frame completion, and next Ball On
  const isFinalBlackTurn = ballOn.kind === "color" && ballOn.color === "black";
  const blackPotted = pottedColors.some((c) => c.kind === "black");
  let nextIsRespottedBlack = ctx.isRespottedBlack;
  let enteredRespottedBlack = false;
  let frameEnded = false;
  let nextPhase: SessionPhase = cuePotted ? "PLACING_CUE_BALL" : "AIMING";
  let nextBallOn: BallOn = ballOn;
  const colorsToRespot: ColorBallKind[] = [];

  if (isFinalBlackTurn) {
    if (!isFoul && blackPotted) {
      if (!ctx.isRespottedBlack && frameScore === opponentScore) {
        // WPBSA Re-spotted Black: tied score after final black -> respot black & cue ball in D-Zone
        colorsToRespot.push("black");
        nextIsRespottedBlack = true;
        enteredRespottedBlack = true;
        nextBallOn = { kind: "color", color: "black" };
        nextPhase = "PLACING_CUE_BALL";
      } else {
        frameEnded = true;
        nextPhase = "FRAME_OVER";
        nextBallOn = { kind: "color", color: "black" };
      }
    } else if (isFoul) {
      if (ctx.isRespottedBlack) {
        frameEnded = true;
        nextPhase = "FRAME_OVER";
      } else if (frameScore === opponentScore) {
        if (blackPotted) {
          colorsToRespot.push("black");
        }
        nextIsRespottedBlack = true;
        enteredRespottedBlack = true;
        nextBallOn = { kind: "color", color: "black" };
        nextPhase = "PLACING_CUE_BALL";
      } else if (blackPotted) {
        frameEnded = true;
        nextPhase = "FRAME_OVER";
      } else {
        nextBallOn = { kind: "color", color: "black" };
        nextPhase = cuePotted ? "PLACING_CUE_BALL" : "AIMING";
      }
    } else {
      nextBallOn = { kind: "color", color: "black" };
      nextPhase = "AIMING";
    }
  } else {
    // Respot rules outside final black:
    // - On foul: all potted colours respot (reds NEVER respot).
    // - On legal "any-color" pot: the potted colour respots.
    // - On legal clearance "color" pot: stays potted.
    if (isFoul) {
      for (const c of pottedColors) {
        colorsToRespot.push(c.kind);
      }
    } else if (ballOn.kind === "any-color") {
      for (const c of pottedColors) {
        colorsToRespot.push(c.kind);
      }
    }

    const redsRemaining = balls.filter((b) => b.kind === "red" && !b.potted).length;
    if (!isFoul && ballOn.kind === "red" && pottedReds.length > 0) {
      nextBallOn = { kind: "any-color" };
    } else if (redsRemaining > 0) {
      nextBallOn = { kind: "red" };
    } else {
      // Perform respot before inspecting lowest remaining colour on table (e.g., after potting colour on last red)
      const respottedNow = respotColorBalls(colorsToRespot, balls, table);
      colorsToRespot.length = 0;

      const lowestColor = findLowestColorOnTable(balls);
      if (lowestColor === null) {
        frameEnded = true;
        nextPhase = "FRAME_OVER";
        nextBallOn = { kind: "color", color: "black" };
      } else {
        nextBallOn = { kind: "color", color: lowestColor };
      }

      return {
        nextPhase,
        nextBallOn,
        frameScore,
        opponentScore,
        currentBreak,
        highestBreak,
        isRespottedBlack: nextIsRespottedBlack,
        outcome: {
          isFoul,
          foulPoints,
          foulReasons,
          pointsScored,
          firstBallHitKind: firstBallHit ? firstBallHit.kind : null,
          pottedKinds: pottedBalls.map((b) => b.kind),
          respottedColors: respottedNow,
          enteredRespottedBlack,
          frameEnded,
        },
      };
    }
  }

  // If entering Re-spotted Black, pick up cue ball so it doesn't block the black spot during respot
  if (enteredRespottedBlack && cueBall) {
    cueBall.potted = true;
    cueBall.vx = 0;
    cueBall.vy = 0;
    cueBall.omegaX = 0;
    cueBall.omegaY = 0;
    cueBall.omegaZ = 0;
  }

  const respottedColors = respotColorBalls(colorsToRespot, balls, table);

  return {
    nextPhase,
    nextBallOn,
    frameScore,
    opponentScore,
    currentBreak,
    highestBreak,
    isRespottedBlack: nextIsRespottedBlack,
    outcome: {
      isFoul,
      foulPoints,
      foulReasons,
      pointsScored,
      firstBallHitKind: firstBallHit ? firstBallHit.kind : null,
      pottedKinds: pottedBalls.map((b) => b.kind),
      respottedColors,
      enteredRespottedBlack,
      frameEnded,
    },
  };
}
