import { computeCueStrikeSpeed } from "./physics";
import type { PhysicsConfig, TableDimensions } from "./types";

export type StunGuideRecommendation =
  | { readonly status: "no-target" }
  | {
      readonly status: "reachable";
      readonly tipY: number;
      readonly minPowerForStun: number;
      readonly distanceMeters: number;
      readonly impactSpeed: number;
      readonly travelTimeSeconds: number;
    }
  | {
      readonly status: "insufficient-power";
      readonly minPowerForStun: number | null;
      readonly distanceMeters: number;
    };

export function solvePowerForCueSpeed(
  targetSpeed: number,
  physics: PhysicsConfig,
): number | null {
  if (
    !Number.isFinite(targetSpeed) ||
    !Number.isFinite(physics.minCueSpeed) ||
    !Number.isFinite(physics.maxCueSpeed) ||
    physics.maxCueSpeed <= physics.minCueSpeed ||
    !Number.isFinite(physics.powerCurveExponent) ||
    physics.powerCurveExponent <= 0
  ) {
    return null;
  }
  if (targetSpeed <= physics.minCueSpeed) {
    return 0;
  }
  if (targetSpeed > physics.maxCueSpeed) {
    return null;
  }

  const ratio = (targetSpeed - physics.minCueSpeed) / (physics.maxCueSpeed - physics.minCueSpeed);
  const power = Math.pow(ratio, 1 / physics.powerCurveExponent);
  return Math.min(1, Math.max(0, power));
}

export function computeStunTipRecommendation(
  distanceMeters: number | null | undefined,
  powerRatio: number,
  table: TableDimensions,
  physics: PhysicsConfig,
): StunGuideRecommendation {
  if (
    distanceMeters === null ||
    distanceMeters === undefined ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0 ||
    !Number.isFinite(powerRatio) ||
    table.ballRadius <= 0
  ) {
    return { status: "no-target" };
  }

  const safeDistance = distanceMeters || 0;
  const a = physics.slidingFriction * physics.gravity;
  const kMax = physics.maxTipOffsetRatio;
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(kMax) ||
    !Number.isFinite(physics.powerCurveExponent) ||
    physics.powerCurveExponent <= 0
  ) {
    return { status: "no-target" };
  }

  const v0 = computeCueStrikeSpeed(powerRatio, physics);
  if (!Number.isFinite(v0) || v0 < 0) {
    return { status: "no-target" };
  }

  if (safeDistance <= 1e-9 || a <= 0) {
    return {
      status: "reachable",
      tipY: 0,
      minPowerForStun: 0,
      distanceMeters: safeDistance,
      impactSpeed: v0,
      travelTimeSeconds: 0,
    };
  }

  if (kMax <= 0) {
    return {
      status: "insufficient-power",
      minPowerForStun: null,
      distanceMeters: safeDistance,
    };
  }

  const kEff = Math.min(1, kMax);
  const vMinStun = Math.sqrt((2 * a * safeDistance) / (kEff * (2 - kEff)));
  const minPowerForStun = solvePowerForCueSpeed(vMinStun, physics);

  const disc = v0 * v0 - 2 * a * safeDistance;
  if (disc <= 0) {
    return {
      status: "insufficient-power",
      minPowerForStun,
      distanceMeters: safeDistance,
    };
  }

  const impactSpeed = Math.sqrt(disc);
  const travelTimeSeconds = (v0 - impactSpeed) / a;
  const rawTipY = -(v0 - impactSpeed) / (kMax * v0);
  if (rawTipY < -1 - 1e-9) {
    return {
      status: "insufficient-power",
      minPowerForStun,
      distanceMeters: safeDistance,
    };
  }

  return {
    status: "reachable",
    tipY: Math.max(-1, Math.min(0, rawTipY)) || 0,
    minPowerForStun: minPowerForStun ?? Math.min(1, Math.max(0, powerRatio)),
    distanceMeters: safeDistance,
    impactSpeed,
    travelTimeSeconds,
  };
}
