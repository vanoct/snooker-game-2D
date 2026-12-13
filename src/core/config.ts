import type { PhysicsConfig, TableDimensions, TableSpots } from "./types";

/**
 * Standard 12ft full-size WPBSA snooker table dimensions in SI units (meters, kilograms).
 * Right-handed 3D coordinate frame:
 * - +x points from baulk cushion (0) toward top cushion (width)
 * - +y points downward across the table (0 to height)
 * - +z points downward into the table surface
 */
export const STANDARD_TABLE_DIMENSIONS: TableDimensions = Object.freeze({
  width: 3.569,
  height: 1.778,
  ballRadius: 0.02625,
  ballMass: 0.14,
  baulkLineX: 0.737,
  dZoneRadius: 0.292,
  blackSpotOffsetFromTop: 0.324,
  cornerPocketMouth: 0.088,
  middlePocketMouth: 0.092,
  cornerJawRadius: 0.045,
  middleJawRadius: 0.06,
  cornerPocketInset: 0.024,
  cornerPocketDropRadius: 0.054,
  cornerPocketVisualRadius: 0.048,
  middlePocketInset: 0.064,
  middlePocketDropRadius: 0.046,
  middlePocketVisualRadius: 0.046,
});

export function getTableSpots(table: TableDimensions): TableSpots {
  const centerY = table.height * 0.5;
  const blueX = table.width * 0.5;
  const pinkX = (blueX + table.width) * 0.5;
  const blackX = table.width - table.blackSpotOffsetFromTop;

  return {
    yellow: { x: table.baulkLineX, y: centerY + table.dZoneRadius },
    green: { x: table.baulkLineX, y: centerY - table.dZoneRadius },
    brown: { x: table.baulkLineX, y: centerY },
    blue: { x: blueX, y: centerY },
    pink: { x: pinkX, y: centerY },
    black: { x: blackX, y: centerY },
  };
}

/**
 * Centralized tunable physics constants referencing published snooker baize,
 * Aramith 1G phenolic resin ball, and Northern Rubber cushion measurements.
 */
export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = Object.freeze({
  gravity: 9.81,
  slidingFriction: 0.175,
  rollingResistance: 0.015,
  spinFriction: 0.044,
  ballBallRestitution: 0.965,
  ballBallFriction: 0.025,
  ballBallSpeedFrictionDecay: 0.65,
  cushionRestitution: 0.76,
  minCushionRestitution: 0.62,
  cushionSpeedLoss: 0.02,
  cushionFriction: 0.22,
  cushionTangentialDrag: 0.06,
  cushionNoseTorqueFactor: 0.78,
  pocketFallPullMargin: 0.025,
  pocketFallAcceleration: 2.2,
  maxTipOffsetRatio: 0.65,
  minCueSpeed: 0.18,
  maxCueSpeed: 6.2,
  powerCurveExponent: 1.5,
  linearSettleSpeed: 0.005,
  angularSettleSpeed: 0.1,
  rackGapMeters: 0.0002,
  rackJitterMeters: 0.00005,
  fixedStepSeconds: 1 / 120,
  maxCollisionIterationsPerStep: 128,
});
