import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "./config";
import { ESCAPE_DRILL_LABELS_ZH, getEscapeDrillById } from "./escapeDrills";
import { buildTableGeometry } from "./pockets";
import { createSeededRng } from "./prng";
import { IDENTITY_QUAT } from "./quat";
import { findLegalTablePlacement, PLACEMENT_CLEARANCE_GAP_METERS } from "./rules";
import type {
  BallKind,
  BallState,
  InitialBallPlacement,
  PhysicsConfig,
  RackPresetId,
  TableDimensions,
  TableSpots,
} from "./types";

export const RACK_PRESET_LABELS_ZH: Record<RackPresetId, string> = {
  ...ESCAPE_DRILL_LABELS_ZH,
  standard: "标准开球",
  "snake-clearance": "蛇彩清台",
  "black-spot-break": "黑球围球",
  "long-pot-screw": "长台拉杆",
  "snooker-escape": "解球/自由球",
};

const RED_TRIANGLE_ROWS = 5;
const APEX_CLEARANCE_FROM_PINK_METERS = 0.001;

function createPottedBall(id: number, kind: BallKind, points: number): BallState {
  return {
    ...createRestingBall(id, kind, points, 0, 0),
    potted: true,
  };
}

export function createRestingBall(
  id: number,
  kind: BallKind,
  points: number,
  x: number,
  y: number,
): BallState {
  return {
    id,
    kind,
    points,
    x,
    y,
    vx: 0,
    vy: 0,
    omegaX: 0,
    omegaY: 0,
    omegaZ: 0,
    quat: IDENTITY_QUAT,
    potted: false,
  };
}

export function createBallsFromPlacements(
  placements: readonly InitialBallPlacement[],
): BallState[] {
  return placements.map((p) => createRestingBall(p.id, p.kind, p.points, p.x, p.y));
}

export function createStandardOpeningRack(
  table: TableDimensions,
  physics: PhysicsConfig,
  seed: number,
): BallState[] {
  const spots = getTableSpots(table);
  const centerY = table.height * 0.5;

  // Pro tournament break-off position: on the baulk line between Brown and Yellow (slightly toward Yellow)
  const cueX = table.baulkLineX;
  const cueY = centerY + table.dZoneRadius * 0.56;

  const balls: BallState[] = [
    createRestingBall(0, "cue", 0, cueX, cueY),
    createRestingBall(16, "yellow", 2, spots.yellow.x, spots.yellow.y),
    createRestingBall(17, "green", 3, spots.green.x, spots.green.y),
    createRestingBall(18, "brown", 4, spots.brown.x, spots.brown.y),
    createRestingBall(19, "blue", 5, spots.blue.x, spots.blue.y),
    createRestingBall(20, "pink", 6, spots.pink.x, spots.pink.y),
    createRestingBall(21, "black", 7, spots.black.x, spots.black.y),
  ];

  // Clamp jitter below half the gap so adjacent reds can never overlap on initialization
  const maxSafeJitter = Math.min(
    Math.max(0, physics.rackJitterMeters),
    Math.max(0, physics.rackGapMeters * 0.4),
  );
  const rng = createSeededRng(seed);

  const pitch = 2 * table.ballRadius + physics.rackGapMeters;
  const rowStepX = pitch * (Math.sqrt(3) / 2);
  const apexX = spots.pink.x + 2 * table.ballRadius + APEX_CLEARANCE_FROM_PINK_METERS;

  let redId = 1;
  for (let row = 0; row < RED_TRIANGLE_ROWS; row++) {
    const baseX = apexX + row * rowStepX;
    for (let col = 0; col <= row; col++) {
      const baseY = centerY + (col - row / 2) * pitch;
      const jitterX = maxSafeJitter > 0 ? (rng() * 2 - 1) * maxSafeJitter : 0;
      const jitterY = maxSafeJitter > 0 ? (rng() * 2 - 1) * maxSafeJitter : 0;
      balls.push(createRestingBall(redId, "red", 1, baseX + jitterX, baseY + jitterY));
      redId += 1;
    }
  }

  return balls;
}

function buildDrillRack(
  preset: RackPresetId,
  table: TableDimensions,
  physics: PhysicsConfig,
  cuePos: { readonly x: number; readonly y: number },
  redPositions: readonly { readonly x: number; readonly y: number }[],
  colorPositions?: Partial<TableSpots>,
): BallState[] {
  const spots = { ...getTableSpots(table), ...colorPositions };
  const balls: BallState[] = [
    createRestingBall(0, "cue", 0, cuePos.x, cuePos.y),
    createRestingBall(16, "yellow", 2, spots.yellow.x, spots.yellow.y),
    createRestingBall(17, "green", 3, spots.green.x, spots.green.y),
    createRestingBall(18, "brown", 4, spots.brown.x, spots.brown.y),
    createRestingBall(19, "blue", 5, spots.blue.x, spots.blue.y),
    createRestingBall(20, "pink", 6, spots.pink.x, spots.pink.y),
    createRestingBall(21, "black", 7, spots.black.x, spots.black.y),
  ];

  for (let i = 0; i < 15; i++) {
    const id = i + 1;
    if (i < redPositions.length) {
      balls.push(createRestingBall(id, "red", 1, redPositions[i].x, redPositions[i].y));
    } else {
      balls.push(createPottedBall(id, "red", 1));
    }
  }

  const geometry = buildTableGeometry(table);
  const placed: BallState[] = [];
  // Keep the colours at their intended spots first, then fit the reds and finally the cue.
  for (const ball of [...balls.slice(1), balls[0]]) {
    if (ball.potted) continue;
    const position = findLegalTablePlacement(
      ball.id, ball.x, ball.y, placed, table, geometry, physics.pocketFallPullMargin,
    );
    if (!position) throw unplaceablePreset(preset, table);
    ball.x = position.x;
    ball.y = position.y;
    placed.push(ball);
  }
  return balls;
}

function unplaceablePreset(preset: RackPresetId, table: TableDimensions): RangeError {
  return new RangeError(
    `Cannot place rack "${preset}" on a ${table.width} × ${table.height} m table with ball radius ${table.ballRadius} m.`,
  );
}

function createSnakeRedPositions(table: TableDimensions, spots: TableSpots) {
  const minSpacing = 2 * table.ballRadius + PLACEMENT_CLEARANCE_GAP_METERS;
  const segments = [
    { startX: spots.brown.x, endX: spots.blue.x, target: 7 },
    { startX: spots.blue.x, endX: spots.pink.x, target: 5 },
    { startX: spots.pink.x, endX: spots.black.x, target: 3 },
  ].map(({ startX, endX, target }) => {
    const length = endX - startX;
    const capacity = Math.max(0, Math.floor(length / minSpacing) - 1);
    return { startX, length, capacity, count: Math.min(target, capacity) };
  });
  let remaining = 15 - segments.reduce((total, segment) => total + segment.count, 0);
  while (remaining > 0) {
    const widest = segments.filter((segment) => segment.count < segment.capacity)
      .sort((a, b) => b.length / (b.count + 1) - a.length / (a.count + 1))[0];
    if (!widest) throw unplaceablePreset("snake-clearance", table);
    widest.count++;
    remaining--;
  }

  return segments.flatMap(({ startX, length, count }) => {
    const stepX = length / (count + 1);
    return Array.from({ length: count }, (_, index) => ({
      x: startX + stepX * (index + 1),
      y: table.height * 0.5,
    }));
  });
}

export function createPresetRack(
  preset: RackPresetId,
  table: TableDimensions,
  physics: PhysicsConfig,
  seed: number,
): BallState[] {
  if (preset === "standard") {
    return createStandardOpeningRack(table, physics, seed);
  }

  const centerY = table.height * 0.5;
  const spots = getTableSpots(table);

  if (preset === "snake-clearance") {
    const cuePos = {
      x: table.baulkLineX,
      y: centerY + table.dZoneRadius * 0.56,
    };
    return buildDrillRack(preset, table, physics, cuePos, createSnakeRedPositions(table, spots));
  }

  const scaleX = table.width / STANDARD_TABLE_DIMENSIONS.width;
  const scaleY = table.height / STANDARD_TABLE_DIMENSIONS.height;

  if (preset === "black-spot-break") {
    // Black-spot break-building drill: 8 open reds fanned around black & pink spots
    const offsetFrom = (spot: { readonly x: number; readonly y: number }, dx: number, dy: number) => ({
      x: spot.x + dx * scaleX,
      y: spot.y + dy * scaleY,
    });
    const cuePos = offsetFrom(spots.black, -0.34, 0.32);
    return buildDrillRack(preset, table, physics, cuePos, [
      offsetFrom(spots.black, -0.08, -0.36),
      offsetFrom(spots.black, -0.24, -0.22),
      offsetFrom(spots.black, -0.26, 0.08),
      offsetFrom(spots.black, -0.06, 0.36),
      offsetFrom(spots.pink, 0.16, -0.30),
      offsetFrom(spots.pink, 0.14, 0.28),
      offsetFrom(spots.pink, -0.18, -0.18),
      offsetFrom(spots.pink, -0.18, 0.18),
    ]);
  }

  if (preset === "long-pot-screw") {
    // Long pot & deep screw drill from baulk toward top-end corner pockets
    const cuePos = { x: table.baulkLineX - 0.04 * scaleX, y: centerY + 0.17 * scaleY };
    return buildDrillRack(preset, table, physics, cuePos, [
      { x: 2.62 * scaleX, y: 0.44 * scaleY },
      { x: 2.94 * scaleX, y: 0.32 * scaleY },
      { x: 2.84 * scaleX, y: table.height - 0.38 * scaleY },
      { x: 3.12 * scaleX, y: table.height - 0.58 * scaleY },
    ]);
  }

  const drill = getEscapeDrillById(preset);
  if (!drill) throw new Error(`Unknown rack preset: ${preset}`);
  const { cue, reds, colors } = drill.layout(table);
  return buildDrillRack(preset, table, physics, cue, reds, colors);
}
