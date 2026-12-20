import { describe, expect, it } from "vitest";
import { computeAimPreview } from "../src/core/aimPreview";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { applyCueStrike, computeCueStrikeSpeed, stepPhysicsFixed } from "../src/core/physics";
import { buildTableGeometry } from "../src/core/pockets";
import { IDENTITY_QUAT } from "../src/core/quat";
import { computeStunTipRecommendation, solvePowerForCueSpeed } from "../src/core/stunGuide";
import type { BallState, CueTipOffset, PhysicsConfig, PhysicsEvent, TableDimensions } from "../src/core/types";

const TABLE = STANDARD_TABLE_DIMENSIONS;
const PHYSICS = DEFAULT_PHYSICS_CONFIG;
const GEOMETRY = buildTableGeometry(TABLE);

function makeBall(id: number, kind: BallState["kind"], x: number, y: number): BallState {
  return {
    id,
    kind,
    points: kind === "red" ? 1 : 0,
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

function simulateShot(
  ballsInput: readonly BallState[],
  angleRad: number,
  power: number,
  tipOffset: CueTipOffset,
  options?: {
    readonly removeObjectAfterSeparation?: boolean;
    readonly captureCueAngleAtStepAfterImpact?: number;
  },
  table: TableDimensions = TABLE,
  physics: PhysicsConfig = PHYSICS,
): {
  readonly balls: BallState[];
  readonly preImpactOmegaParallel: number;
  readonly postImpactCueVel: { readonly x: number; readonly y: number };
  readonly postImpactObjVel: { readonly x: number; readonly y: number };
  readonly contactCuePos: { readonly x: number; readonly y: number };
  readonly sampledCueVel: { readonly x: number; readonly y: number } | null;
} {
  const balls = ballsInput.map((b) => ({ ...b }));
  const cue = balls[0];
  const obj = balls[1];
  const dirX = Math.cos(angleRad);
  const dirY = Math.sin(angleRad);

  applyCueStrike(cue, angleRad, power, tipOffset, table, physics);

  let impactRecorded = false;
  let impactStep = -1;
  let preImpactOmegaParallel = NaN;
  let postImpactCueVel = { x: 0, y: 0 };
  let postImpactObjVel = { x: 0, y: 0 };
  let contactCuePos = { x: cue.x, y: cue.y };
  let sampledCueVel: { readonly x: number; readonly y: number } | null = null;

  const events: PhysicsEvent[] = [];
  const maxSteps = 2400;
  for (let i = 0; i < maxSteps; i++) {
    const prevOmegaX = cue.omegaX;
    const prevOmegaY = cue.omegaY;
    const prevCueX = cue.x;
    const prevCueY = cue.y;

    events.length = 0;
    const moving = stepPhysicsFixed(balls, physics.fixedStepSeconds, table, GEOMETRY, physics, events);

    if (!impactRecorded && events.some((e) => e.kind === "ball_ball")) {
      impactRecorded = true;
      impactStep = i;
      // Roll spin axis along shot direction (dirX, dirY) is (dirY, -dirX)
      preImpactOmegaParallel = prevOmegaX * dirY - prevOmegaY * dirX;
      postImpactCueVel = { x: cue.vx, y: cue.vy };
      postImpactObjVel = { x: obj.vx, y: obj.vy };
      contactCuePos = { x: prevCueX, y: prevCueY };
    } else if (impactRecorded) {
      if (
        options?.captureCueAngleAtStepAfterImpact !== undefined &&
        sampledCueVel === null &&
        (i - impactStep === options.captureCueAngleAtStepAfterImpact ||
          events.some((e) => e.kind === "cushion" && e.ballId === cue.id))
      ) {
        sampledCueVel = { x: cue.vx, y: cue.vy };
      }
      if (
        options?.removeObjectAfterSeparation &&
        !obj.potted &&
        Math.hypot(obj.x - contactCuePos.x, obj.y - contactCuePos.y) > 0.25
      ) {
        // Prevent the straight-shot object ball from rebounding off the far rail back into the cue ball
        obj.potted = true;
        obj.vx = 0;
        obj.vy = 0;
        obj.omegaX = 0;
        obj.omegaY = 0;
        obj.omegaZ = 0;
      }
    }

    if (!moving) {
      break;
    }
  }

  expect(impactRecorded).toBe(true);
  return {
    balls,
    preImpactOmegaParallel,
    postImpactCueVel,
    postImpactObjVel,
    contactCuePos,
    sampledCueVel,
  };
}

describe("stunGuide pure helpers", () => {
  it("matches applyCueStrike speed across valid and clamped power values", () => {
    for (const p of [-0.5, 0, 0.01, 0.25, 0.5, 0.78, 1, 1.5]) {
      const cue = makeBall(0, "cue", 1.0, 0.9);
      const ev = applyCueStrike(cue, 0, p, { x: 0, y: 0 }, TABLE, PHYSICS);
      expect(ev.kind).toBe("cue_strike");
      if (ev.kind === "cue_strike") {
        expect(computeCueStrikeSpeed(p, PHYSICS)).toBeCloseTo(ev.speed, 12);
      }
    }
  });

  it("returns no-target for invalid distances, non-finite power, or non-positive ball radius", () => {
    expect(computeStunTipRecommendation(null, 0.5, TABLE, PHYSICS)).toEqual({ status: "no-target" });
    expect(computeStunTipRecommendation(undefined, 0.5, TABLE, PHYSICS)).toEqual({
      status: "no-target",
    });
    expect(computeStunTipRecommendation(Number.NaN, 0.5, TABLE, PHYSICS)).toEqual({
      status: "no-target",
    });
    expect(computeStunTipRecommendation(Number.POSITIVE_INFINITY, 0.5, TABLE, PHYSICS)).toEqual({
      status: "no-target",
    });
    expect(computeStunTipRecommendation(-0.05, 0.5, TABLE, PHYSICS)).toEqual({
      status: "no-target",
    });
    expect(computeStunTipRecommendation(1.0, Number.NaN, TABLE, PHYSICS)).toEqual({
      status: "no-target",
    });
    expect(
      computeStunTipRecommendation(1.0, 0.5, { ...TABLE, ballRadius: 0 }, PHYSICS),
    ).toEqual({ status: "no-target" });
  });

  it("handles touching distance (0m) and zero sliding friction without negative zero", () => {
    const zeroDist = computeStunTipRecommendation(0, 0.5, TABLE, PHYSICS);
    expect(zeroDist.status).toBe("reachable");
    if (zeroDist.status === "reachable") {
      expect(Object.is(zeroDist.tipY, 0)).toBe(true);
      expect(zeroDist.minPowerForStun).toBe(0);
      expect(zeroDist.travelTimeSeconds).toBe(0);
      expect(zeroDist.impactSpeed).toBeCloseTo(computeCueStrikeSpeed(0.5, PHYSICS), 12);
    }

    const zeroFriction = computeStunTipRecommendation(
      1.2,
      0.5,
      TABLE,
      { ...PHYSICS, slidingFriction: 0 },
    );
    expect(zeroFriction.status).toBe("reachable");
    if (zeroFriction.status === "reachable") {
      expect(Object.is(zeroFriction.tipY, 0)).toBe(true);
      expect(zeroFriction.minPowerForStun).toBe(0);
      expect(zeroFriction.travelTimeSeconds).toBe(0);
    }
  });

  it("is monotonic with respect to distance and power", () => {
    const dShort = computeStunTipRecommendation(0.4, 0.6, TABLE, PHYSICS);
    const dMid = computeStunTipRecommendation(1.2, 0.6, TABLE, PHYSICS);
    const dLong = computeStunTipRecommendation(2.2, 0.6, TABLE, PHYSICS);
    expect(dShort.status).toBe("reachable");
    expect(dMid.status).toBe("reachable");
    expect(dLong.status).toBe("reachable");
    if (
      dShort.status === "reachable" &&
      dMid.status === "reachable" &&
      dLong.status === "reachable"
    ) {
      expect(dShort.tipY).toBeGreaterThan(dMid.tipY);
      expect(dMid.tipY).toBeGreaterThan(dLong.tipY);
      expect(dShort.minPowerForStun).toBeLessThan(dMid.minPowerForStun);
      expect(dMid.minPowerForStun).toBeLessThan(dLong.minPowerForStun);
    }

    const pLow = computeStunTipRecommendation(1.0, 0.4, TABLE, PHYSICS);
    const pHigh = computeStunTipRecommendation(1.0, 0.85, TABLE, PHYSICS);
    expect(pLow.status).toBe("reachable");
    expect(pHigh.status).toBe("reachable");
    if (pLow.status === "reachable" && pHigh.status === "reachable") {
      expect(Math.abs(pLow.tipY)).toBeGreaterThan(Math.abs(pHigh.tipY));
    }
  });

  it("round-trips minPowerForStun between insufficient-power and reachable", () => {
    const distance = 2.0;
    const lowRes = computeStunTipRecommendation(distance, 0.1, TABLE, PHYSICS);
    expect(lowRes.status).toBe("insufficient-power");
    if (lowRes.status !== "insufficient-power") {
      return;
    }
    expect(lowRes.minPowerForStun).not.toBeNull();
    const minP = lowRes.minPowerForStun!;
    expect(minP).toBeGreaterThan(0.1);
    expect(minP).toBeLessThan(1);

    const justBelow = computeStunTipRecommendation(distance, minP - 0.005, TABLE, PHYSICS);
    expect(justBelow.status).toBe("insufficient-power");

    const atMin = computeStunTipRecommendation(distance, minP, TABLE, PHYSICS);
    expect(atMin.status).toBe("reachable");
    if (atMin.status === "reachable") {
      expect(atMin.tipY).toBeCloseTo(-1, 6);
    }

    const ceilPctPower = Math.ceil(minP * 100) / 100;
    const atCeil = computeStunTipRecommendation(distance, ceilPctPower, TABLE, PHYSICS);
    expect(atCeil.status).toBe("reachable");
  });

  it("returns null minPowerForStun when maxCueSpeed cannot achieve stun or maxTipOffsetRatio <= 0", () => {
    const slowPhysics: PhysicsConfig = {
      ...PHYSICS,
      minCueSpeed: 0.2,
      maxCueSpeed: 1.5,
    };
    const res = computeStunTipRecommendation(2.5, 1.0, TABLE, slowPhysics);
    expect(res.status).toBe("insufficient-power");
    if (res.status === "insufficient-power") {
      expect(res.minPowerForStun).toBeNull();
    }

    const zeroTip = computeStunTipRecommendation(1.0, 0.5, TABLE, {
      ...PHYSICS,
      maxTipOffsetRatio: 0,
    });
    expect(zeroTip).toEqual({
      status: "insufficient-power",
      minPowerForStun: null,
      distanceMeters: 1.0,
    });

    expect(solvePowerForCueSpeed(Number.NaN, PHYSICS)).toBeNull();
    expect(solvePowerForCueSpeed(PHYSICS.minCueSpeed - 0.1, PHYSICS)).toBe(0);
    expect(solvePowerForCueSpeed(PHYSICS.maxCueSpeed + 0.1, PHYSICS)).toBeNull();
  });

  it("guards against invalid physics parameters, negative zero distance, power = 0, maxTipOffsetRatio > 1, and full-power tolerance", () => {
    // solvePowerForCueSpeed validates degenerate configs even when targetSpeed <= minCueSpeed
    expect(
      solvePowerForCueSpeed(0, { ...PHYSICS, maxCueSpeed: PHYSICS.minCueSpeed }),
    ).toBeNull();
    expect(
      solvePowerForCueSpeed(0, { ...PHYSICS, maxCueSpeed: PHYSICS.minCueSpeed - 0.1 }),
    ).toBeNull();
    expect(
      solvePowerForCueSpeed(0, { ...PHYSICS, powerCurveExponent: 0 }),
    ).toBeNull();
    expect(
      solvePowerForCueSpeed(0, { ...PHYSICS, powerCurveExponent: -1 }),
    ).toBeNull();
    expect(
      solvePowerForCueSpeed(0, { ...PHYSICS, powerCurveExponent: Number.NaN }),
    ).toBeNull();

    // computeStunTipRecommendation returns no-target for invalid physics parameters
    expect(
      computeStunTipRecommendation(1.0, 0.5, TABLE, { ...PHYSICS, slidingFriction: Number.NaN }),
    ).toEqual({ status: "no-target" });
    expect(
      computeStunTipRecommendation(1.0, 0.5, TABLE, { ...PHYSICS, maxTipOffsetRatio: Number.NaN }),
    ).toEqual({ status: "no-target" });
    expect(
      computeStunTipRecommendation(1.0, 0.5, TABLE, { ...PHYSICS, powerCurveExponent: 0 }),
    ).toEqual({ status: "no-target" });
    expect(
      computeStunTipRecommendation(1.0, 0.5, TABLE, { ...PHYSICS, powerCurveExponent: -0.5 }),
    ).toEqual({ status: "no-target" });
    expect(
      computeStunTipRecommendation(1.0, 0.5, TABLE, { ...PHYSICS, powerCurveExponent: Number.NaN }),
    ).toEqual({ status: "no-target" });

    // Negative zero distance is normalized to +0
    const negZero = computeStunTipRecommendation(-0, 0.5, TABLE, PHYSICS);
    expect(negZero.status).toBe("reachable");
    if (negZero.status === "reachable") {
      expect(Object.is(negZero.distanceMeters, 0)).toBe(true);
      expect(Object.is(negZero.tipY, 0)).toBe(true);
    }

    // power = 0
    const zeroPowerAtDist = computeStunTipRecommendation(1.0, 0, TABLE, PHYSICS);
    expect(zeroPowerAtDist.status).toBe("insufficient-power");
    if (zeroPowerAtDist.status === "insufficient-power") {
      expect(zeroPowerAtDist.minPowerForStun).not.toBeNull();
      expect(zeroPowerAtDist.minPowerForStun!).toBeGreaterThan(0);
    }
    const zeroPowerTouching = computeStunTipRecommendation(0, 0, TABLE, PHYSICS);
    expect(zeroPowerTouching.status).toBe("reachable");
    if (zeroPowerTouching.status === "reachable") {
      expect(Object.is(zeroPowerTouching.tipY, 0)).toBe(true);
    }

    // maxTipOffsetRatio > 1 remains bounded and finite
    const largeRatio = computeStunTipRecommendation(1.0, 0.6, TABLE, {
      ...PHYSICS,
      maxTipOffsetRatio: 1.2,
    });
    expect(largeRatio.status).toBe("reachable");
    if (largeRatio.status === "reachable") {
      expect(largeRatio.tipY).toBeGreaterThanOrEqual(-1);
      expect(largeRatio.tipY).toBeLessThanOrEqual(0);
      expect(Number.isFinite(largeRatio.minPowerForStun)).toBe(true);
    }

    // Full-power tolerance zone: vMinStun slightly exceeds maxCueSpeed so solvePowerForCueSpeed
    // returns null, yet rawTipY is within [-1 - 1e-9, -1] -> minPowerForStun must NOT fall back to 0
    const a = PHYSICS.slidingFriction * PHYSICS.gravity;
    const kEff = Math.min(1, PHYSICS.maxTipOffsetRatio);
    const vMax = PHYSICS.maxCueSpeed;
    const dExactMaxStun = (kEff * (2 - kEff) * vMax * vMax) / (2 * a);
    const boundaryDist = dExactMaxStun * (1 + 1e-10);
    const boundaryRes = computeStunTipRecommendation(boundaryDist, 1.0, TABLE, PHYSICS);
    expect(boundaryRes.status).toBe("reachable");
    if (boundaryRes.status === "reachable") {
      expect(boundaryRes.tipY).toBe(-1);
      expect(boundaryRes.minPowerForStun).toBe(1);
    }
  });
});

describe("stunGuide 2.5D physics closed-loop verification", () => {
  it("stops the cue ball dead on straight shots at 0.4m, 1.2m, and 2.2m", () => {
    const r = TABLE.ballRadius;
    const y = TABLE.height * 0.5;
    const cases = [
      { distance: 0.4, power: 0.5 },
      { distance: 1.2, power: 0.6 },
      { distance: 2.2, power: 0.7 },
    ];

    for (const { distance, power } of cases) {
      const cueX = 0.6;
      const objX = cueX + distance + 2 * r;
      const balls = [makeBall(0, "cue", cueX, y), makeBall(1, "red", objX, y)];
      const preview = computeAimPreview(balls, 0, TABLE, GEOMETRY);
      expect(preview?.hit.kind).toBe("ball");
      expect(preview!.travelDistance).toBeCloseTo(distance, 6);

      const stun = computeStunTipRecommendation(preview!.travelDistance, power, TABLE, PHYSICS);
      expect(stun.status).toBe("reachable");
      if (stun.status !== "reachable") {
        continue;
      }

      const idealContactX = objX - 2 * r;
      const straightOpts = { removeObjectAfterSeparation: true };
      const stunSim = simulateShot(balls, 0, power, { x: 0, y: stun.tipY }, straightOpts);
      const plainSim = simulateShot(balls, 0, power, { x: 0, y: 0 }, straightOpts);
      const deepScrewSim = simulateShot(
        balls,
        0,
        power,
        {
          x: 0,
          y: Math.max(-1, stun.tipY - 0.25),
        },
        straightOpts,
      );

      const stunOffset = Math.hypot(stunSim.balls[0].x - idealContactX, stunSim.balls[0].y - y);
      const plainForward = plainSim.balls[0].x - idealContactX;
      const deepBackward = idealContactX - deepScrewSim.balls[0].x;

      // Angular roll velocity right before impact is near zero (within ~1 step of 120Hz discretization)
      expect(Math.abs(stunSim.preImpactOmegaParallel)).toBeLessThan(2);
      // Cue ball stops cleanly near the impact point
      expect(stunOffset).toBeLessThan(0.015);
      // Plain center shot clearly rolls forward; deeper backspin clearly pulls back
      expect(plainForward).toBeGreaterThan(0.1);
      expect(deepBackward).toBeGreaterThan(0.1);
    }
  });

  it("achieves ~90 degree separation angle on a 30 degree cut shot (d = 1.0m, power = 0.6)", () => {
    const r = TABLE.ballRadius;
    const distance = 1.0;
    const power = 0.6;
    const cutRad = (30 * Math.PI) / 180;
    const cueX = 1.0;
    const cueY = 0.9;
    const ghostX = cueX + distance;
    const ghostY = cueY;
    const objX = ghostX + 2 * r * Math.cos(cutRad);
    const objY = ghostY + 2 * r * Math.sin(cutRad);

    const balls = [makeBall(0, "cue", cueX, cueY), makeBall(1, "red", objX, objY)];
    const preview = computeAimPreview(balls, 0, TABLE, GEOMETRY);
    expect(preview?.hit.kind).toBe("ball");
    expect(preview!.travelDistance).toBeCloseTo(distance, 5);

    const stun = computeStunTipRecommendation(preview!.travelDistance, power, TABLE, PHYSICS);
    expect(stun.status).toBe("reachable");
    if (stun.status !== "reachable") {
      return;
    }

    const measureSeparationDeg = (tipY: number): number => {
      // Sample after sliding transitions into pure rolling (~0.83s, before hitting any cushion)
      const sim = simulateShot(
        balls,
        0,
        power,
        { x: 0, y: tipY },
        { captureCueAngleAtStepAfterImpact: 100 },
      );
      const cv = sim.sampledCueVel ?? sim.postImpactCueVel;
      const ov = sim.postImpactObjVel;
      const cMag = Math.hypot(cv.x, cv.y);
      const oMag = Math.hypot(ov.x, ov.y);
      const cosAngle = Math.max(-1, Math.min(1, (cv.x * ov.x + cv.y * ov.y) / (cMag * oMag)));
      return (Math.acos(cosAngle) * 180) / Math.PI;
    };

    const stunSepDeg = measureSeparationDeg(stun.tipY);
    const plainSepDeg = measureSeparationDeg(0);
    const fullScrewSepDeg = measureSeparationDeg(-1);

    expect(stunSepDeg).toBeGreaterThanOrEqual(85);
    expect(stunSepDeg).toBeLessThanOrEqual(93);
    expect(plainSepDeg).toBeLessThan(75);
    expect(fullScrewSepDeg).toBeGreaterThan(105);
  });

  it("preserves stun stop accuracy when combined with legal side spin (tipX = 0.3)", () => {
    const r = TABLE.ballRadius;
    const distance = 1.0;
    const power = 0.6;
    const cueX = 0.8;
    const y = TABLE.height * 0.5;
    const objX = cueX + distance + 2 * r;
    const balls = [makeBall(0, "cue", cueX, y), makeBall(1, "red", objX, y)];

    const stun = computeStunTipRecommendation(distance, power, TABLE, PHYSICS);
    expect(stun.status).toBe("reachable");
    if (stun.status !== "reachable") {
      return;
    }

    expect(Math.hypot(0.3, stun.tipY)).toBeLessThanOrEqual(1);
    const sim = simulateShot(
      balls,
      0,
      power,
      { x: 0.3, y: stun.tipY },
      { removeObjectAfterSeparation: true },
    );
    const idealContactX = objX - 2 * r;
    const stopOffset = Math.hypot(sim.balls[0].x - idealContactX, sim.balls[0].y - y);
    expect(stopOffset).toBeLessThan(0.02);
  });
});
