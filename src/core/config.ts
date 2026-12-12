import type { PhysicsConfig, TableDimensions, TableSpots } from "./types";

/**
 * Standard 12ft full-size WPBSA snooker table dimensions in SI units (meters).
 * Coordinate origin (0, 0) is the top-left inner cushion corner:
 * - +x points from baulk cushion (0) toward top cushion (width)
 * - +y points downward across the table (0 to height)
 */
export const STANDARD_TABLE_DIMENSIONS: TableDimensions = Object.freeze({
  width: 3.569,
  height: 1.778,
  ballRadius: 0.02625,
  baulkLineX: 0.737,
  dZoneRadius: 0.292,
  blackSpotOffsetFromTop: 0.324,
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
 * Centralized tunable physics constants for feel calibration and regression testing.
 */
export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = Object.freeze({
  gravity: 9.81,
  rollingResistance: 0.028,
  ballBallRestitution: 0.92,
  cushionRestitution: 0.72,
  minCueSpeed: 0.15,
  maxCueSpeed: 5.2,
  powerCurveExponent: 1.5,
  linearSettleSpeed: 0.005,
  angularSettleSpeed: 0.1,
  rackGapMeters: 0.0002,
  rackJitterMeters: 0.00005,
  fixedStepSeconds: 1 / 120,
  maxCollisionIterationsPerStep: 128,
});
