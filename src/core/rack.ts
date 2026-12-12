import { createSeededRng } from "./prng";
import type { BallKind, BallState, PhysicsConfig, TableDimensions } from "./types";

const RED_TRIANGLE_ROWS = 5;
const APEX_CLEARANCE_FROM_PINK_METERS = 0.001;

function createRestingBall(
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
  };
}

export function createStandardOpeningRack(
  table: TableDimensions,
  physics: PhysicsConfig,
  seed: number,
): BallState[] {
  const centerY = table.height / 2;
  const blueX = table.width / 2;
  const pinkX = (blueX + table.width) / 2;
  const blackX = table.width - table.blackSpotOffsetFromTop;

  // Cue ball starts inside D-Zone (left of baulk line, safely clear of baulk colours)
  const cueX = table.baulkLineX - table.dZoneRadius * 0.5;
  const cueY = centerY + table.dZoneRadius * 0.5;

  const balls: BallState[] = [
    createRestingBall(0, "cue", 0, cueX, cueY),
    createRestingBall(16, "yellow", 2, table.baulkLineX, centerY + table.dZoneRadius),
    createRestingBall(17, "green", 3, table.baulkLineX, centerY - table.dZoneRadius),
    createRestingBall(18, "brown", 4, table.baulkLineX, centerY),
    createRestingBall(19, "blue", 5, blueX, centerY),
    createRestingBall(20, "pink", 6, pinkX, centerY),
    createRestingBall(21, "black", 7, blackX, centerY),
  ];

  // Clamp jitter below half the gap so adjacent reds can never overlap on initialization
  const maxSafeJitter = Math.min(
    Math.max(0, physics.rackJitterMeters),
    Math.max(0, physics.rackGapMeters * 0.4),
  );
  const rng = createSeededRng(seed);

  const pitch = 2 * table.ballRadius + physics.rackGapMeters;
  const rowStepX = pitch * (Math.sqrt(3) / 2);
  const apexX = pinkX + 2 * table.ballRadius + APEX_CLEARANCE_FROM_PINK_METERS;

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
