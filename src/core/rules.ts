import { DEFAULT_PHYSICS_CONFIG, getTableSpots } from "./config";
import type { TableGeometry } from "./pockets";
import { IDENTITY_QUAT } from "./quat";
import type {
  BallKind,
  BallOn,
  BallPlacementPreview,
  BallState,
  ColorBallKind,
  CuePlacementArea,
  CuePlacementPreview,
  MatchPhase,
  MatchSnapshot,
  PendingFoulDecision,
  PhysicsEvent,
  PlayerSeat,
  SessionPhase,
  SessionSnapshot,
  ShotRuleOutcome,
  SnookersStatus,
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

export function ballKindLabelZh(kind: BallKind): string {
  if (kind === "red") return "红球";
  if (kind === "cue") return "母球";
  return COLOR_LABELS_ZH[kind];
}

export function ballOnBasePoints(ballOn: BallOn, targetColor: ColorBallKind | null = null): number {
  if (ballOn.kind === "red") return 1;
  if (ballOn.kind === "color") return COLOR_POINTS[ballOn.color];
  return targetColor !== null ? COLOR_POINTS[targetColor] : 4;
}

export function isBallLegalOn(ball: Pick<BallState, "kind">, ballOn: BallOn): boolean {
  if (ball.kind === "cue") {
    return false;
  }
  if (ballOn.kind === "red") {
    return ball.kind === "red";
  }
  if (ballOn.kind === "any-color") {
    return isColorBall(ball.kind);
  }
  return ball.kind === ballOn.color;
}

export function getEligibleFreeBallIds(
  balls: readonly BallState[],
  ballOn: BallOn,
): number[] {
  return balls
    .filter((b) => !b.potted && b.kind !== "cue" && !isBallLegalOn(b, ballOn))
    .map((b) => b.id);
}

function segmentPointDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function isTargetBallFullyVisible(
  cue: BallState,
  target: BallState,
  obstructingBalls: readonly BallState[],
  radius: number,
): boolean {
  const dx = target.x - cue.x;
  const dy = target.y - cue.y;
  const dist = Math.hypot(dx, dy);
  const twoR = 2 * radius;
  if (dist <= twoR + 1e-6) {
    return true;
  }

  const ux = dx / dist;
  const uy = dy / dist;
  const px = -uy;
  const py = ux;

  // Exact extreme thin-edge grazing Ghost Ball centres on left & right sides of target ball
  const sinA = twoR / dist;
  const cosA = Math.sqrt(Math.max(0, 1 - sinA * sinA));
  const tangentLen = dist * cosA;

  const gLeftX = cue.x + tangentLen * (cosA * ux + sinA * px);
  const gLeftY = cue.y + tangentLen * (cosA * uy + sinA * py);
  const gRightX = cue.x + tangentLen * (cosA * ux - sinA * px);
  const gRightY = cue.y + tangentLen * (cosA * uy - sinA * py);
  const gCenterX = target.x - ux * twoR;
  const gCenterY = target.y - uy * twoR;

  const capsuleRadius = twoR - 1e-5;
  for (const obs of obstructingBalls) {
    if (
      segmentPointDistance(cue.x, cue.y, gLeftX, gLeftY, obs.x, obs.y) < capsuleRadius ||
      segmentPointDistance(cue.x, cue.y, gRightX, gRightY, obs.x, obs.y) < capsuleRadius ||
      segmentPointDistance(cue.x, cue.y, gCenterX, gCenterY, obs.x, obs.y) < capsuleRadius
    ) {
      return false;
    }
  }
  return true;
}

/**
 * WPBSA Section 2 Rule 17 snooker geometry check:
 * Returns true iff the cue ball is on table and NO legal Ball On can be struck
 * cleanly on both extreme thin edges without swept-capsule obstruction by a non-target ball.
 */
export function isSnookeredOnBallOn(
  balls: readonly BallState[],
  ballOn: BallOn,
  table: TableDimensions,
): boolean {
  const cue = balls.find((b) => b.kind === "cue" && !b.potted);
  if (!cue) {
    return false;
  }

  const targets = balls.filter((b) => !b.potted && isBallLegalOn(b, ballOn));
  if (targets.length === 0) {
    return false;
  }

  const obstacles = balls.filter(
    (b) => !b.potted && b.kind !== "cue" && !isBallLegalOn(b, ballOn),
  );
  if (obstacles.length === 0) {
    return false;
  }

  return targets.every((target) => !isTargetBallFullyVisible(cue, target, obstacles, table.ballRadius));
}

const POCKET_PLACEMENT_EXTRA_CLEARANCE_METERS = 0.003;

function pushOutOfCircle(
  x: number,
  y: number,
  cx: number,
  cy: number,
  minDist: number,
  fallbackX: number,
  fallbackY: number,
): { readonly x: number; readonly y: number } {
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist >= minDist) {
    return { x, y };
  }
  const pushX = dist > 1e-6 ? dx / dist : fallbackX - cx;
  const pushY = dist > 1e-6 ? dy / dist : fallbackY - cy;
  const pushLen = Math.hypot(pushX, pushY) || 1;
  return {
    x: cx + (pushX / pushLen) * minDist,
    y: cy + (pushY / pushLen) * minDist,
  };
}

export function clampToPlayableBounds(
  rawX: number,
  rawY: number,
  table: TableDimensions,
  geometry: TableGeometry,
  pocketFallPullMargin: number = DEFAULT_PHYSICS_CONFIG.pocketFallPullMargin,
): { readonly x: number; readonly y: number } {
  const margin = table.ballRadius + 0.001;
  const minX = margin;
  const maxX = table.width - margin;
  const minY = margin;
  const maxY = table.height - margin;
  const centerX = table.width * 0.5;
  const centerY = table.height * 0.5;

  let x = Math.min(maxX, Math.max(minX, Number.isFinite(rawX) ? rawX : centerX));
  let y = Math.min(maxY, Math.max(minY, Number.isFinite(rawY) ? rawY : centerY));

  // Keep dragged balls strictly outside curved pocket jaws and pocket drop pull zones
  for (let pass = 0; pass < 2; pass++) {
    for (const pocket of geometry.pockets) {
      const minPocketDist =
        pocket.dropRadius + pocketFallPullMargin + POCKET_PLACEMENT_EXTRA_CLEARANCE_METERS;
      ({ x, y } = pushOutOfCircle(x, y, pocket.x, pocket.y, minPocketDist, centerX, centerY));
    }

    for (const jaw of geometry.jaws) {
      const minJawDist = jaw.radius + table.ballRadius + 0.001;
      ({ x, y } = pushOutOfCircle(x, y, jaw.x, jaw.y, minJawDist, centerX, centerY));
    }

    x = Math.min(maxX, Math.max(minX, x));
    y = Math.min(maxY, Math.max(minY, y));
  }

  return { x, y };
}

export function evaluateFreeTableBallPlacement(
  ballId: number,
  rawX: number,
  rawY: number,
  balls: readonly BallState[],
  table: TableDimensions,
  geometry: TableGeometry,
  pocketFallPullMargin: number = DEFAULT_PHYSICS_CONFIG.pocketFallPullMargin,
): BallPlacementPreview {
  const clamped = clampToPlayableBounds(rawX, rawY, table, geometry, pocketFallPullMargin);
  const minDist = 2 * table.ballRadius + PLACEMENT_CLEARANCE_GAP_METERS;
  const blockingBallIds: number[] = [];

  for (const ball of balls) {
    if (ball.id === ballId || ball.potted) {
      continue;
    }
    const dist = Math.hypot(clamped.x - ball.x, clamped.y - ball.y);
    if (dist < minDist - 1e-9) {
      blockingBallIds.push(ball.id);
    }
  }

  return {
    x: clamped.x,
    y: clamped.y,
    isValid: blockingBallIds.length === 0 &&
      isInsidePlayableBounds(clamped.x, clamped.y, table, geometry, pocketFallPullMargin),
    blockingBallIds,
  };
}

function isInsidePlayableBounds(
  x: number,
  y: number,
  table: TableDimensions,
  geometry: TableGeometry,
  pocketFallPullMargin: number,
): boolean {
  const margin = table.ballRadius + 0.001;
  const tolerance = 1e-9;
  return x >= margin - tolerance && x <= table.width - margin + tolerance &&
    y >= margin - tolerance && y <= table.height - margin + tolerance &&
    geometry.pockets.every((pocket) => Math.hypot(x - pocket.x, y - pocket.y) >=
      pocket.dropRadius + pocketFallPullMargin + POCKET_PLACEMENT_EXTRA_CLEARANCE_METERS - tolerance) &&
    geometry.jaws.every((jaw) => Math.hypot(x - jaw.x, y - jaw.y) >= jaw.radius + margin - tolerance);
}

export function findLegalTablePlacement(
  ballId: number,
  preferredX: number,
  preferredY: number,
  balls: readonly BallState[],
  table: TableDimensions,
  geometry: TableGeometry,
  pocketFallPullMargin: number = DEFAULT_PHYSICS_CONFIG.pocketFallPullMargin,
): { readonly x: number; readonly y: number } | null {
  const margin = table.ballRadius + 0.001;
  const usableWidth = table.width - 2 * margin;
  const usableHeight = table.height - 2 * margin;
  if (!Number.isFinite(usableWidth) || !Number.isFinite(usableHeight) ||
      usableWidth < 0 || usableHeight < 0) {
    return null;
  }

  const preview = (x: number, y: number): BallPlacementPreview =>
    evaluateFreeTableBallPlacement(ballId, x, y, balls, table, geometry, pocketFallPullMargin);
  const preferred = preview(preferredX, preferredY);
  if (preferred.isValid) return { x: preferred.x, y: preferred.y };

  const ringStep = 0.005;
  const ringCount = 60;
  const samplesPerRing = 24;
  for (let ring = 1; ring <= ringCount; ring++) {
    const radius = ring * ringStep;
    for (let sample = 0; sample < samplesPerRing; sample++) {
      const angle = sample * 2 * Math.PI / samplesPerRing;
      const point = preview(
        preferred.x + Math.cos(angle) * radius,
        preferred.y + Math.sin(angle) * radius,
      );
      if (point.isValid) return { x: point.x, y: point.y };
    }
  }

  const gridStep = Math.max(0.01, table.ballRadius * 0.5);
  const columns = Math.max(1, Math.ceil(usableWidth / gridStep));
  const rows = Math.max(1, Math.ceil(usableHeight / gridStep));
  for (let row = 0; row <= rows; row++) {
    const y = margin + row / rows * usableHeight;
    for (let column = 0; column <= columns; column++) {
      const point = preview(margin + column / columns * usableWidth, y);
      if (point.isValid) return { x: point.x, y: point.y };
    }
  }
  return null;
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

export function resolveCuePlacementArea(
  snapshot: Pick<SessionSnapshot, "phase" | "cuePlacementArea"> | Pick<MatchSnapshot, "phase">,
): CuePlacementArea | null {
  if (snapshot.phase !== "PLACING_CUE_BALL") return null;
  return "cuePlacementArea" in snapshot ? snapshot.cuePlacementArea : "d-zone";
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

export function findRespotPosition(
  color: ColorBallKind,
  balls: readonly BallState[],
  ballId: number,
  table: TableDimensions,
): { readonly x: number; readonly y: number } {
  const spots = getTableSpots(table);
  const ownSpot = spots[color];

  if (isSpotClear(ownSpot.x, ownSpot.y, balls, ballId, table)) {
    return ownSpot;
  }

  for (const candidateColor of COLOR_ORDER_DESC) {
    const spot = spots[candidateColor];
    if (isSpotClear(spot.x, spot.y, balls, ballId, table)) {
      return spot;
    }
  }

  const r = table.ballRadius;
  const lineY = table.height * 0.5;
  const startX = ownSpot.x;

  for (let x = startX + RESPOT_SCAN_STEP_METERS; x <= table.width - r; x += RESPOT_SCAN_STEP_METERS) {
    if (isSpotClear(x, lineY, balls, ballId, table)) {
      return { x, y: lineY };
    }
  }

  for (let x = startX - RESPOT_SCAN_STEP_METERS; x >= r; x -= RESPOT_SCAN_STEP_METERS) {
    if (isSpotClear(x, lineY, balls, ballId, table)) {
      return { x, y: lineY };
    }
  }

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

export function resetBallKinematics(ball: BallState): void {
  ball.vx = 0;
  ball.vy = 0;
  ball.omegaX = 0;
  ball.omegaY = 0;
  ball.omegaZ = 0;
  ball.quat = { ...IDENTITY_QUAT };
}

export function respotColorBalls(
  colorsToRespot: readonly ColorBallKind[],
  balls: BallState[],
  table: TableDimensions,
): ColorBallKind[] {
  if (colorsToRespot.length === 0) {
    return [];
  }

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
    resetBallKinematics(ball);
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
  phase: SessionPhase | MatchPhase,
  isRespottedBlack: boolean,
): number {
  if (phase === "FRAME_OVER" || phase === "MATCH_OVER") {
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
    return COLOR_POINTS.black + onTableColorsSum;
  }

  return onTableColorsSum;
}

export function computeSnookersStatus(
  scores: readonly [number, number],
  remainingPoints: number,
  isFrameEnded: boolean,
): SnookersStatus {
  if (isFrameEnded || scores[0] === scores[1]) {
    return {
      isRequired: false,
      trailingSeat: null,
      pointsBehind: 0,
      snookersRequired: 0,
    };
  }
  const trailingSeat: PlayerSeat = scores[0] < scores[1] ? 0 : 1;
  const pointsBehind = Math.abs(scores[0] - scores[1]);
  const deficit = pointsBehind - remainingPoints;
  if (deficit <= 0) {
    return {
      isRequired: false,
      trailingSeat,
      pointsBehind,
      snookersRequired: 0,
    };
  }
  return {
    isRequired: true,
    trailingSeat,
    pointsBehind,
    snookersRequired: Math.ceil(deficit / 4),
  };
}

export interface ShotEvaluationContext {
  readonly balls: BallState[];
  readonly shotEvents: readonly PhysicsEvent[];
  readonly ballOn: BallOn;
  readonly targetColorForShot: ColorBallKind | null;
  readonly freeBallBallId: number | null;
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
  readonly pendingFoulDecision: PendingFoulDecision | null;
  readonly outcome: ShotRuleOutcome;
}

export function evaluateShotRules(ctx: ShotEvaluationContext): ShotEvaluationResult {
  const { balls, shotEvents, ballOn, targetColorForShot, freeBallBallId, table } = ctx;
  const cueBall = balls.find((b) => b.kind === "cue");
  const cueId = cueBall?.id ?? 0;
  const freeBallObj =
    freeBallBallId !== null ? (balls.find((b) => b.id === freeBallBallId) ?? null) : null;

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
  const freeBallPotted = freeBallObj !== null && pottedIds.has(freeBallObj.id);

  // 3. Evaluate legality and compute WPBSA compound foul value (max of 4, ball on, first hit, wrong pots)
  const foulReasons: string[] = [];
  let maxPenaltyValue = 4;
  let missedBallOn = false;

  const raisePenalty = (value: number) => {
    if (value > maxPenaltyValue) {
      maxPenaltyValue = value;
    }
  };

  const ballOnValue = ballOnBasePoints(ballOn, targetColorForShot);
  raisePenalty(ballOnValue);

  if (cuePotted) {
    foulReasons.push("母球落袋（摔袋）");
  }

  if (firstBallHit === null) {
    missedBallOn = true;
    foulReasons.push("未击中目标球");
  } else if (freeBallObj !== null) {
    const hitFreeOrLegal =
      firstBallHit.id === freeBallObj.id || isBallLegalOn(firstBallHit, ballOn);
    if (!hitFreeOrLegal) {
      missedBallOn = true;
      const hitLabel = ballKindLabelZh(firstBallHit.kind);
      const fbLabel = isColorBall(freeBallObj.kind)
        ? COLOR_LABELS_ZH[freeBallObj.kind]
        : "自由球";
      foulReasons.push(`自由球回合已指${fbLabel}，误先撞${hitLabel}`);
      raisePenalty(ballKindPoints(firstBallHit.kind));
    }
  } else {
    const firstKind = firstBallHit.kind;
    if (ballOn.kind === "red") {
      if (firstKind !== "red") {
        missedBallOn = true;
        foulReasons.push(`应先击打红球，误撞${ballKindLabelZh(firstKind)}`);
        raisePenalty(ballKindPoints(firstKind));
      }
    } else if (ballOn.kind === "any-color") {
      if (firstKind === "red") {
        missedBallOn = true;
        foulReasons.push("彩球回合误先撞红球");
      } else if (targetColorForShot !== null && firstKind !== targetColorForShot) {
        missedBallOn = true;
        foulReasons.push(
          `已指${COLOR_LABELS_ZH[targetColorForShot]}，误先撞${ballKindLabelZh(firstKind)}`,
        );
        raisePenalty(ballKindPoints(firstKind));
      }
    } else {
      if (firstKind !== ballOn.color) {
        missedBallOn = true;
        foulReasons.push(`应先击打${COLOR_LABELS_ZH[ballOn.color]}，误撞${ballKindLabelZh(firstKind)}`);
        raisePenalty(ballKindPoints(firstKind));
      }
    }
  }

  // Check potted balls against Ball On (including nominated Free Ball)
  if (freeBallObj !== null) {
    for (const p of pottedBalls) {
      if (p.kind === "cue" || p.id === freeBallObj.id || isBallLegalOn(p, ballOn)) {
        continue;
      }
      foulReasons.push(`自由球回合误进非目标球${ballKindLabelZh(p.kind)}`);
      raisePenalty(p.points);
    }
  } else if (ballOn.kind === "red") {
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
    } else if (pottedColors.length === 1 && (allowedColor === null || pottedColors[0].kind !== allowedColor)) {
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
    if (freeBallObj !== null) {
      if (freeBallPotted) {
        pointsScored += ballOnValue;
      }
      if (ballOn.kind === "red" && pottedReds.length > 0) {
        pointsScored += pottedReds.length;
      } else if (
        ballOn.kind === "color" &&
        !freeBallPotted &&
        pottedColors.some((c) => c.kind === ballOn.color && c.id !== freeBallObj.id)
      ) {
        pointsScored += COLOR_POINTS[ballOn.color];
      }
    } else if (ballOn.kind === "red" && pottedReds.length > 0) {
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
        colorsToRespot.push("black");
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
    // Respot rules:
    // - On foul: all potted colours respot (reds NEVER respot).
    // - On legal "any-color" pot: the potted colour respots.
    // - On legal Free Ball pot: the Free Ball always respots!
    if (isFoul || ballOn.kind === "any-color") {
      for (const c of pottedColors) {
        colorsToRespot.push(c.kind);
      }
    } else if (freeBallObj !== null && freeBallPotted && isColorBall(freeBallObj.kind)) {
      colorsToRespot.push(freeBallObj.kind);
    }
  }

  if (enteredRespottedBlack && cueBall) {
    cueBall.potted = true;
    resetBallKinematics(cueBall);
  }

  const respottedColors = respotColorBalls(colorsToRespot, balls, table);

  if (!isFinalBlackTurn) {
    const redsRemaining = balls.filter((b) => b.kind === "red" && !b.potted).length;
    if (!isFoul && ballOn.kind === "red" && (pottedReds.length > 0 || freeBallPotted)) {
      nextBallOn = { kind: "any-color" };
    } else if (redsRemaining > 0) {
      nextBallOn = { kind: "red" };
    } else {
      const lowestColor = findLowestColorOnTable(balls);
      if (lowestColor === null) {
        frameEnded = true;
        nextPhase = "FRAME_OVER";
        nextBallOn = { kind: "color", color: "black" };
      } else {
        nextBallOn = { kind: "color", color: lowestColor };
      }
    }
  }

  // 5. Evaluate post-foul decision options (Miss rollback & Free Ball swept-capsule check)
  let pendingFoulDecision: PendingFoulDecision | null = null;
  if (isFoul && !frameEnded && !enteredRespottedBlack) {
    const canCallMiss = missedBallOn;
    const eligibleFreeBallIds = !cuePotted ? getEligibleFreeBallIds(balls, nextBallOn) : [];
    const canTakeFreeBall =
      !cuePotted &&
      eligibleFreeBallIds.length > 0 &&
      isSnookeredOnBallOn(balls, nextBallOn, table);

    if (canCallMiss || canTakeFreeBall) {
      pendingFoulDecision = {
        canCallMiss,
        canTakeFreeBall,
        nextPhaseOnContinue: cuePotted ? "PLACING_CUE_BALL" : "AIMING",
        eligibleFreeBallIds,
      };
      nextPhase = "FOUL_DECISION";
    }
  }

  return {
    nextPhase,
    nextBallOn,
    frameScore,
    opponentScore,
    currentBreak,
    highestBreak,
    isRespottedBlack: nextIsRespottedBlack,
    pendingFoulDecision,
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
