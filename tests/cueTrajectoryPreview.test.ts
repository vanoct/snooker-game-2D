import { describe, expect, it } from "vitest";
import { computeAimPreview } from "../src/core/aimPreview";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { computeCuePostImpactTrail } from "../src/core/cueTrajectoryPreview";
import { buildTableGeometry } from "../src/core/pockets";
import { createPracticeSession } from "../src/core/practiceSession";
import { IDENTITY_QUAT } from "../src/core/quat";
import { computeStunTipRecommendation } from "../src/core/stunGuide";
import type { BallSnapshot, BallState } from "../src/core/types";

const TABLE = STANDARD_TABLE_DIMENSIONS;
const PHYSICS = DEFAULT_PHYSICS_CONFIG;
const GEOMETRY = buildTableGeometry(TABLE);
const CENTER_Y = TABLE.height * 0.5;
const R = TABLE.ballRadius;

function makeBall(
  id: number,
  kind: BallState["kind"],
  x: number,
  y: number,
  potted = false,
): BallState {
  return {
    id,
    kind,
    points: kind === "red" ? 1 : kind === "cue" ? 0 : 2,
    x,
    y,
    vx: 0,
    vy: 0,
    omegaX: 0,
    omegaY: 0,
    omegaZ: 0,
    quat: { ...IDENTITY_QUAT },
    potted,
  };
}

function deepSnapshot(balls: readonly BallSnapshot[]): BallSnapshot[] {
  return balls.map((b) => ({
    ...b,
    quat: { ...b.quat },
  }));
}

describe("computeCuePostImpactTrail", () => {
  it("distinguishes follow, stun, and draw on a dead-straight shot", () => {
    // Shoot straight up into the top-middle pocket so the potted red never bounces back into the cue ball
    const midX = TABLE.width * 0.5;
    const balls = [
      makeBall(0, "cue", midX, 1.25),
      makeBall(1, "red", midX, 0.72),
    ];
    const shotAngle = -Math.PI * 0.5;

    const preview = computeAimPreview(balls, shotAngle, TABLE, GEOMETRY);
    expect(preview?.hit.kind).toBe("ball");
    const stunRec = computeStunTipRecommendation(preview!.travelDistance, 0.42, TABLE, PHYSICS);
    expect(stunRec.status).toBe("reachable");
    if (stunRec.status !== "reachable") {
      return;
    }

    const followTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: shotAngle, power: 0.42, tipOffset: { x: 0, y: 0.9 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    const stunTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: shotAngle, power: 0.42, tipOffset: { x: 0, y: stunRec.tipY } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    const drawTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: shotAngle, power: 0.42, tipOffset: { x: 0, y: -0.95 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );

    expect(followTrail).not.toBeNull();
    expect(stunTrail).not.toBeNull();
    expect(drawTrail).not.toBeNull();

    const followEnd = followTrail!.points[followTrail!.points.length - 1];
    const drawEnd = drawTrail!.points[drawTrail!.points.length - 1];

    // Forward (-y) for follow and backward (+y) for draw
    expect(followTrail!.impactPoint.y - followEnd.y).toBeGreaterThan(0.25);
    expect(drawEnd.y - drawTrail!.impactPoint.y).toBeGreaterThan(0.25);

    expect(stunTrail!.endReason).toBe("settled");
    expect(stunTrail!.totalLengthMeters).toBeLessThan(0.02);
    expect(stunTrail!.firstTargetBallId).toBe(1);
  });

  it("curves follow forward, stun along ~90 deg, and draw backward on a 30-degree cut", () => {
    const objX = 1.9;
    const objY = CENTER_Y;
    const cutRad = Math.PI / 6; // 30 deg
    const dist = 0.65;
    // Place cue directly left of ghost ball so aim angle 0 produces an exact 30-deg cut
    const ghostX = objX - 2 * R * Math.cos(cutRad);
    const ghostY = objY - 2 * R * Math.sin(cutRad);
    const balls = [
      makeBall(0, "cue", ghostX - dist, ghostY),
      makeBall(1, "red", objX, objY),
    ];

    const preview = computeAimPreview(balls, 0, TABLE, GEOMETRY);
    expect(preview?.hit.kind).toBe("ball");
    if (!preview || preview.hit.kind !== "ball") {
      return;
    }

    const stunRec = computeStunTipRecommendation(preview.travelDistance, 0.5, TABLE, PHYSICS);
    expect(stunRec.status).toBe("reachable");
    if (stunRec.status !== "reachable") {
      return;
    }

    const tanX = preview.hit.cueTangentDirX;
    const tanY = preview.hit.cueTangentDirY;

    const followTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: 0.9 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    const stunTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: stunRec.tipY } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    const drawTrail = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: -0.95 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );

    expect(followTrail).not.toBeNull();
    expect(stunTrail).not.toBeNull();
    expect(drawTrail).not.toBeNull();

    const followEnd = followTrail!.points[followTrail!.points.length - 1];
    const stunEnd = stunTrail!.points[stunTrail!.points.length - 1];
    const drawEnd = drawTrail!.points[drawTrail!.points.length - 1];

    // Forward/backward displacement relative to the impact point along the shot axis (+x)
    const followDx = followEnd.x - followTrail!.impactPoint.x;
    const stunDx = stunEnd.x - stunTrail!.impactPoint.x;
    const drawDx = drawEnd.x - drawTrail!.impactPoint.x;

    expect(followDx).toBeGreaterThan(stunDx + 0.12);
    expect(drawDx).toBeLessThan(stunDx - 0.12);

    // Stun shot leaves nearly along the 90-degree tangent direction (check before any cushion rebound)
    const stunPreCushion = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: stunRec.tipY } },
      TABLE,
      GEOMETRY,
      PHYSICS,
      { maxPostImpactCushions: 1, maxPostImpactDistanceMeters: 0.6 },
    );
    expect(stunPreCushion).not.toBeNull();
    const stunPreEnd = stunPreCushion!.points[stunPreCushion!.points.length - 1];
    const stunVecX = stunPreEnd.x - stunPreCushion!.impactPoint.x;
    const stunVecY = stunPreEnd.y - stunPreCushion!.impactPoint.y;
    const stunLen = Math.hypot(stunVecX, stunVecY);
    expect(stunLen).toBeGreaterThan(0.1);
    const stunAlign = (stunVecX * tanX + stunVecY * tanY) / stunLen;
    expect(Math.abs(stunAlign)).toBeGreaterThan(0.95);

    // Follow and draw paths visibly bend away from a straight chord (banana curve)
    const maxChordDeviation = (points: readonly { readonly x: number; readonly y: number }[]) => {
      const a = points[0];
      const b = points[points.length - 1];
      const chordLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (chordLen < 1e-6) return 0;
      const nx = -(b.y - a.y) / chordLen;
      const ny = (b.x - a.x) / chordLen;
      let maxDev = 0;
      for (const p of points) {
        maxDev = Math.max(maxDev, Math.abs((p.x - a.x) * nx + (p.y - a.y) * ny));
      }
      return maxDev;
    };

    expect(maxChordDeviation(followTrail!.points)).toBeGreaterThan(0.01);
    expect(maxChordDeviation(drawTrail!.points)).toBeGreaterThan(0.01);
  });

  it("deflects oppositely after cushion contact with left vs right side spin", () => {
    const objX = 1.9;
    const objY = 0.28;
    const cutRad = -Math.PI / 5; // send cue upward into the top cushion
    const ghostX = objX - 2 * R * Math.cos(cutRad);
    const ghostY = objY - 2 * R * Math.sin(cutRad);
    const balls = [
      makeBall(0, "cue", ghostX - 0.55, ghostY),
      makeBall(1, "red", objX, objY),
    ];

    const leftSide = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.72, tipOffset: { x: -0.95, y: 0 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
      { maxPostImpactCushions: 2, maxPostCushionDistanceMeters: 1.5, maxPostImpactDistanceMeters: 3.0 },
    );
    const rightSide = computeCuePostImpactTrail(
      balls,
      { angleRad: 0, power: 0.72, tipOffset: { x: 0.95, y: 0 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
      { maxPostImpactCushions: 2, maxPostCushionDistanceMeters: 1.5, maxPostImpactDistanceMeters: 3.0 },
    );

    expect(leftSide).not.toBeNull();
    expect(rightSide).not.toBeNull();
    expect(leftSide!.cushionBounces).toBeGreaterThanOrEqual(1);
    expect(rightSide!.cushionBounces).toBeGreaterThanOrEqual(1);

    const leftEnd = leftSide!.points[leftSide!.points.length - 1];
    const rightEnd = rightSide!.points[rightSide!.points.length - 1];
    // Opposite running/check side produces distinctly separated post-cushion exit trajectories
    const exitSep = Math.hypot(rightEnd.x - leftEnd.x, rightEnd.y - leftEnd.y);
    expect(exitSep).toBeGreaterThan(0.08);
    expect(rightEnd.y).toBeLessThan(leftEnd.y);
  });

  it("detects secondary ball contact and cue-ball scratch", () => {
    // Secondary ball placed along the cue follow path behind the object ball (offset sideways slightly after cut)
    const objX = 1.6;
    const objY = CENTER_Y;
    const cutRad = Math.PI / 6;
    const ghostX = objX - 2 * R * Math.cos(cutRad);
    const ghostY = objY - 2 * R * Math.sin(cutRad);

    const baseBalls = [
      makeBall(0, "cue", ghostX - 0.5, ghostY),
      makeBall(1, "red", objX, objY),
    ];
    const probe = computeCuePostImpactTrail(
      baseBalls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: 0 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    expect(probe).not.toBeNull();
    expect(probe!.points.length).toBeGreaterThan(3);

    const midPt = probe!.points[Math.floor(probe!.points.length * 0.5)];
    const secondaryBalls = [...baseBalls, makeBall(2, "yellow", midPt.x, midPt.y)];
    const secondaryTrail = computeCuePostImpactTrail(
      secondaryBalls,
      { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: 0 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    expect(secondaryTrail).not.toBeNull();
    expect(secondaryTrail!.hitSecondaryBall).toBe(true);

    // Dead-straight shot into a corner pocket with strong follow causes cue-ball scratch (potted)
    const topRightPocket = GEOMETRY.pockets.find((p) => p.id === "top-right")!;
    const dirX = topRightPocket.x - 2.6;
    const dirY = topRightPocket.y - 0.7;
    const len = Math.hypot(dirX, dirY);
    const ux = dirX / len;
    const uy = dirY / len;
    const scratchAngle = Math.atan2(uy, ux);
    const scratchBalls = [
      makeBall(0, "cue", 2.6, 0.7),
      makeBall(1, "red", 2.6 + ux * 0.45, 0.7 + uy * 0.45),
    ];
    const scratchTrail = computeCuePostImpactTrail(
      scratchBalls,
      { angleRad: scratchAngle, power: 0.65, tipOffset: { x: 0, y: 0.9 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
    );
    expect(scratchTrail).not.toBeNull();
    expect(scratchTrail!.endReason).toBe("potted");
  });

  it("returns null on fallback / invalid inputs without mutating input balls", () => {
    const balls = [
      makeBall(0, "cue", 0.5, CENTER_Y),
      makeBall(1, "red", 2.5, CENTER_Y),
      makeBall(2, "yellow", 1.0, 1.0, true),
    ];
    const before = deepSnapshot(balls);

    // Direct cushion hit (aim upward into top cushion)
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: -Math.PI * 0.5, power: 0.5, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();

    // Direct cue scratch into top-left pocket
    const topLeft = GEOMETRY.pockets.find((p) => p.id === "top-left")!;
    const directPotBalls = [
      makeBall(0, "cue", 0.35, 0.35),
      makeBall(1, "red", 2.5, CENTER_Y),
    ];
    const potAngle = Math.atan2(topLeft.y - 0.35, topLeft.x - 0.35);
    expect(
      computeCuePostImpactTrail(
        directPotBalls,
        { angleRad: potAngle, power: 0.5, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();

    // Insufficient power to reach the object ball 2.0m away
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: 0, power: 0.01, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();

    // Invalid parameters
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: Number.NaN, power: 0.5, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: 0, power: 0, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: 0, power: -0.3, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();
    expect(
      computeCuePostImpactTrail(
        balls,
        { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        { ...PHYSICS, fixedStepSeconds: 0 },
      ),
    ).toBeNull();
    expect(
      computeCuePostImpactTrail(
        [makeBall(1, "red", 1.5, CENTER_Y)],
        { angleRad: 0, power: 0.5, tipOffset: { x: 0, y: 0 } },
        TABLE,
        GEOMETRY,
        PHYSICS,
      ),
    ).toBeNull();

    // Input balls remain completely unchanged
    expect(balls).toEqual(before);
  });

  it("enforces cushion-limit, distance-limit, step-limit, and determinism", () => {
    const balls = [
      makeBall(0, "cue", 1.5, 0.55),
      makeBall(1, "red", 1.75, 0.55),
    ];
    const shot = { angleRad: 0, power: 0.9, tipOffset: { x: 0, y: 0.95 } };

    // Distance limit
    const distLimited = computeCuePostImpactTrail(balls, shot, TABLE, GEOMETRY, PHYSICS, {
      maxPostImpactDistanceMeters: 0.3,
      maxPostImpactCushions: 5,
      maxPostImpactSteps: 1000,
    });
    expect(distLimited).not.toBeNull();
    expect(distLimited!.endReason).toBe("distance-limit");
    expect(distLimited!.totalLengthMeters).toBeCloseTo(0.3, 6);

    // Step limit
    const stepLimited = computeCuePostImpactTrail(balls, shot, TABLE, GEOMETRY, PHYSICS, {
      maxPostImpactDistanceMeters: 10,
      maxPostCushionDistanceMeters: 10,
      maxPostImpactCushions: 10,
      maxPostImpactSteps: 8,
    });
    expect(stepLimited).not.toBeNull();
    expect(stepLimited!.endReason).toBe("step-limit");

    // Cushion limit
    const cushionCutRad = -Math.PI / 4;
    const cObjX = 1.8;
    const cObjY = 0.25;
    const cGhostX = cObjX - 2 * R * Math.cos(cushionCutRad);
    const cGhostY = cObjY - 2 * R * Math.sin(cushionCutRad);
    const cushionBalls = [
      makeBall(0, "cue", cGhostX - 0.35, cGhostY),
      makeBall(1, "red", cObjX, cObjY),
    ];
    const cushionLimited = computeCuePostImpactTrail(
      cushionBalls,
      { angleRad: 0, power: 0.8, tipOffset: { x: 0, y: 0.4 } },
      TABLE,
      GEOMETRY,
      PHYSICS,
      {
        maxPostImpactCushions: 1,
        maxPostImpactDistanceMeters: 5,
        maxPostCushionDistanceMeters: 5,
        maxPostImpactSteps: 1000,
      },
    );
    expect(cushionLimited).not.toBeNull();
    expect(cushionLimited!.endReason).toBe("cushion-limit");
    expect(cushionLimited!.cushionBounces).toBe(1);

    // Strict determinism across repeated calls
    const runA = computeCuePostImpactTrail(balls, shot, TABLE, GEOMETRY, PHYSICS);
    const runB = computeCuePostImpactTrail(balls, shot, TABLE, GEOMETRY, PHYSICS);
    expect(runA).toEqual(runB);
  });

  it("enforces maxPostCushionDistanceMeters independently and normalizes invalid options", () => {
    const cushionCutRad = -Math.PI / 4;
    const cObjX = 1.8;
    const cObjY = 0.25;
    const cGhostX = cObjX - 2 * R * Math.cos(cushionCutRad);
    const cGhostY = cObjY - 2 * R * Math.sin(cushionCutRad);
    const cushionBalls = [
      makeBall(0, "cue", cGhostX - 0.35, cGhostY),
      makeBall(1, "red", cObjX, cObjY),
    ];
    const shot = { angleRad: 0, power: 0.8, tipOffset: { x: 0, y: 0.4 } };

    // Only maxPostCushionDistanceMeters should trigger distance-limit after the first cushion
    const postCushionLimit = 0.2;
    const postCushionLimited = computeCuePostImpactTrail(
      cushionBalls,
      shot,
      TABLE,
      GEOMETRY,
      PHYSICS,
      {
        maxPostImpactCushions: 5,
        maxPostImpactDistanceMeters: 10,
        maxPostCushionDistanceMeters: postCushionLimit,
        maxPostImpactSteps: 1000,
      },
    );
    expect(postCushionLimited).not.toBeNull();
    expect(postCushionLimited!.endReason).toBe("distance-limit");
    expect(postCushionLimited!.cushionBounces).toBe(1);

    // maxPostImpactCushions: 0 stops on the first cushion contact without incrementing cushionBounces
    const zeroCushionLimited = computeCuePostImpactTrail(
      cushionBalls,
      shot,
      TABLE,
      GEOMETRY,
      PHYSICS,
      {
        maxPostImpactCushions: 0,
        maxPostImpactDistanceMeters: 10,
        maxPostCushionDistanceMeters: 10,
        maxPostImpactSteps: 1000,
      },
    );
    expect(zeroCushionLimited).not.toBeNull();
    expect(zeroCushionLimited!.endReason).toBe("cushion-limit");
    expect(zeroCushionLimited!.cushionBounces).toBe(0);
    // Exact post-cushion arc length equals maxPostCushionDistanceMeters
    expect(
      postCushionLimited!.totalLengthMeters - zeroCushionLimited!.totalLengthMeters,
    ).toBeCloseTo(postCushionLimit, 6);

    // NaN / non-finite / non-positive sampleMinDistMeters fall back cleanly to defaults
    const defaultRun = computeCuePostImpactTrail(cushionBalls, shot, TABLE, GEOMETRY, PHYSICS);
    const nanOptionsRun = computeCuePostImpactTrail(cushionBalls, shot, TABLE, GEOMETRY, PHYSICS, {
      maxPreImpactSteps: Number.NaN,
      maxPostImpactSteps: Number.POSITIVE_INFINITY,
      maxPostImpactDistanceMeters: Number.NaN,
      maxPostCushionDistanceMeters: Number.NaN,
      maxPostImpactCushions: Number.NEGATIVE_INFINITY,
      sampleMinDistMeters: 0,
    });
    expect(nanOptionsRun).toEqual(defaultRun);

    // Negative distance / step limits clamp to 0
    const negativeLimits = computeCuePostImpactTrail(
      cushionBalls,
      shot,
      TABLE,
      GEOMETRY,
      PHYSICS,
      {
        maxPostImpactDistanceMeters: -1,
        maxPostImpactSteps: -50,
        maxPostImpactCushions: -2,
        sampleMinDistMeters: -0.05,
      },
    );
    expect(negativeLimits).not.toBeNull();
    expect(negativeLimits!.totalLengthMeters).toBe(0);
    expect(negativeLimits!.endReason).toBe("distance-limit");
  });

  it("matches real PracticeSession resting cue position with zero drift (< 1e-9 m)", () => {
    const initialBalls = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.2, y: CENTER_Y },
      { id: 1, kind: "red" as const, points: 1, x: 1.85, y: CENTER_Y - R * 0.85 },
      { id: 2, kind: "blue" as const, points: 5, x: 2.6, y: 0.4 },
    ];
    const session = createPracticeSession({
      seed: 42,
      mode: "free-table",
      initialBalls,
    });
    const beforeSnap = session.getSnapshot();
    const shot = {
      angleRad: 0.015,
      power: 0.45,
      tipOffset: { x: -0.35, y: -0.55 },
    };

    const trail = computeCuePostImpactTrail(
      beforeSnap.balls,
      shot,
      beforeSnap.table,
      buildTableGeometry(beforeSnap.table),
      beforeSnap.physics,
      {
        maxPreImpactSteps: 2000,
        maxPostImpactSteps: 5000,
        maxPostImpactDistanceMeters: 20,
        maxPostCushionDistanceMeters: 20,
        maxPostImpactCushions: 20,
      },
    );
    expect(trail).not.toBeNull();
    expect(trail!.endReason).toBe("settled");

    session.strike(shot);
    const afterSnap = session.runUntilSettled();
    const realCue = afterSnap.balls.find((b) => b.kind === "cue");
    expect(realCue).toBeDefined();
    expect(realCue!.potted).toBe(false);

    const predictedEnd = trail!.points[trail!.points.length - 1];
    const drift = Math.hypot(predictedEnd.x - realCue!.x, predictedEnd.y - realCue!.y);
    expect(drift).toBeLessThan(1e-9);
  });
});
