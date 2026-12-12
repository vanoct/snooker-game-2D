import { describe, expect, it } from "vitest";
import { createPracticeSession } from "../src/core/practiceSession";

describe("PracticeSession 2.5D spin, throw, and curved pocket jaws", () => {
  it("produces clear follow-through on topspin and screw-back on backspin", () => {
    const setupBalls = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red" as const, points: 1, x: 1.6, y: 0.889 },
    ];

    const topSpinSession = createPracticeSession({
      seed: 1,
      initialBalls: setupBalls,
    });
    topSpinSession.strike({
      angleRad: 0,
      power: 0.55,
      tipOffset: { x: 0, y: 0.85 },
    });
    const topEnd = topSpinSession.runUntilSettled();
    const topCue = topEnd.balls.find((b) => b.kind === "cue")!;

    const backSpinSession = createPracticeSession({
      seed: 1,
      initialBalls: setupBalls,
    });
    backSpinSession.strike({
      angleRad: 0,
      power: 0.55,
      tipOffset: { x: 0, y: -0.85 },
    });
    const backEnd = backSpinSession.runUntilSettled();
    const backCue = backEnd.balls.find((b) => b.kind === "cue")!;

    // Topspin follows clearly past the contact point (x = 1.6 - 2R ≈ 1.5475)
    expect(topCue.x).toBeGreaterThan(1.85);
    // Backspin pulls clearly behind the contact point
    expect(backCue.x).toBeLessThan(1.25);

    // Quaternion updates from identity and remains unit length
    const quatNorm = Math.hypot(
      backCue.quat.w,
      backCue.quat.x,
      backCue.quat.y,
      backCue.quat.z,
    );
    expect(quatNorm).toBeCloseTo(1, 5);
    expect(backCue.quat.w).toBeLessThan(0.9999);
  });

  it("deflects cushion rebounds in opposite directions under right vs left side spin", () => {
    const cueOnly = [{ id: 0, kind: "cue" as const, points: 0, x: 1.4, y: 0.889 }];

    const rightSideSession = createPracticeSession({ seed: 2, initialBalls: cueOnly });
    rightSideSession.strike({
      angleRad: -Math.PI / 2, // straight into top cushion
      power: 0.45,
      tipOffset: { x: 0.9, y: 0 },
    });
    const rightCue = rightSideSession.runUntilSettled().balls[0];

    const leftSideSession = createPracticeSession({ seed: 2, initialBalls: cueOnly });
    leftSideSession.strike({
      angleRad: -Math.PI / 2, // straight into top cushion
      power: 0.45,
      tipOffset: { x: -0.9, y: 0 },
    });
    const leftCue = leftSideSession.runUntilSettled().balls[0];

    // Right English kicks right (+x) off the top cushion; left English kicks left (-x)
    expect(rightCue.x).toBeGreaterThan(1.55);
    expect(leftCue.x).toBeLessThan(1.25);
  });

  it("applies spin-induced and collision-induced throw to the object ball", () => {
    const straightSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.2, y: 0.889 },
      { id: 1, kind: "red" as const, points: 1, x: 1.6, y: 0.889 },
    ];

    // Straight shot to the right (+x) with strong right side spin throws object ball slightly upward (-y, i.e. left of travel)
    const spinThrowSession = createPracticeSession({ seed: 3, initialBalls: straightSetup });
    spinThrowSession.strike({
      angleRad: 0,
      power: 0.35,
      tipOffset: { x: 0.9, y: 0 },
    });
    const thrownRed = spinThrowSession.runUntilSettled().balls.find((b) => b.id === 1)!;
    expect(thrownRed.y).toBeLessThan(0.889 - 0.005);

    // Opposite left side spin throws object ball in the opposite direction (+y)
    const oppositeSession = createPracticeSession({ seed: 3, initialBalls: straightSetup });
    oppositeSession.strike({
      angleRad: 0,
      power: 0.35,
      tipOffset: { x: -0.9, y: 0 },
    });
    const oppositeRed = oppositeSession.runUntilSettled().balls.find((b) => b.id === 1)!;
    expect(oppositeRed.y).toBeGreaterThan(0.889 + 0.005);

    // Pure cut-angle collision-induced throw (zero side spin): cue ball hits upper half of red
    const cutSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.2, y: 0.889 - 0.02625 },
      { id: 1, kind: "red" as const, points: 1, x: 1.6, y: 0.889 },
    ];
    const cutSession = createPracticeSession({ seed: 3, initialBalls: cutSetup });
    cutSession.strike({ angleRad: 0, power: 0.3, tipOffset: { x: 0, y: 0 } });
    // Step until right after first ball-ball contact
    let redAfterContact = cutSession.getSnapshot().balls.find((b) => b.id === 1)!;
    for (let i = 0; i < 60; i++) {
      const snap = cutSession.step(1 / 120);
      redAfterContact = snap.balls.find((b) => b.id === 1)!;
      if (snap.shotEvents.some((e) => e.kind === "ball_ball")) {
        break;
      }
    }
    // Ideal frictionless line-of-centers angle for half-ball hit (dy = R, dist = 2R) is +30 deg (PI/6)
    // Collision-induced throw pulls the object ball slightly closer to cue travel (+x), i.e., angle < 30 deg
    const actualAngleDeg = (Math.atan2(redAfterContact.vy, redAfterContact.vx) * 180) / Math.PI;
    expect(actualAngleDeg).toBeGreaterThan(20);
    expect(actualAngleDeg).toBeLessThan(29.5);
  });

  it("pots a gentle near-cushion shot into the corner pocket and spits out a hard off-angle jaw hit", () => {
    // Object ball sits near the top cushion heading cleanly into the top-right corner pocket
    const gentlePotSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 2.9, y: 0.08 },
      { id: 1, kind: "red" as const, points: 1, x: 3.28, y: 0.055 },
    ];
    const gentleSession = createPracticeSession({ seed: 4, initialBalls: gentlePotSetup });
    const gentleAngle = Math.atan2(0.055 - 0.08, 3.28 - 2.9);
    gentleSession.strike({ angleRad: gentleAngle, power: 0.32 });
    const gentleEnd = gentleSession.runUntilSettled();

    const pottedRed = gentleEnd.balls.find((b) => b.id === 1)!;
    expect(pottedRed.potted).toBe(true);
    expect(gentleEnd.shotEvents.some((e) => e.kind === "pot" && e.ballId === 1)).toBe(true);
    expect(gentleEnd.shotEvents.some((e) => e.kind === "ball_ball" && e.impulse > 0)).toBe(true);

    // Hard shot clipping the curved far corner jaw slightly off-line bounces back out onto the table
    const jawSpitSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 3.15, y: 0.046 },
    ];
    const jawSession = createPracticeSession({ seed: 4, initialBalls: jawSpitSetup });
    jawSession.strike({ angleRad: 0.045, power: 0.95 });
    const jawEnd = jawSession.runUntilSettled();
    const cueAfterJaw = jawEnd.balls.find((b) => b.id === 0)!;

    expect(cueAfterJaw.potted).toBe(false);
    expect(jawEnd.shotEvents.some((e) => e.kind === "cushion" && e.isJaw)).toBe(true);
  });

  it("clamps cue tip offset inside the safe circle and emits structured cue, ball, cushion, and pot events", () => {
    const session = createPracticeSession({
      seed: 5,
      initialBalls: [
        { id: 0, kind: "cue" as const, points: 0, x: 1.5, y: 0.889 },
      ],
    });

    session.strike({
      angleRad: -Math.PI / 2,
      power: 0.4,
      tipOffset: { x: 5, y: 5 }, // wildly out-of-bounds offset should clamp safely to unit circle
    });

    const end = session.runUntilSettled();
    const strikeEvent = end.shotEvents.find((e) => e.kind === "cue_strike");
    expect(strikeEvent).toBeDefined();
    if (strikeEvent && strikeEvent.kind === "cue_strike") {
      expect(Math.hypot(strikeEvent.tipOffsetX, strikeEvent.tipOffsetY)).toBeCloseTo(1, 5);
    }
    expect(end.shotEvents.some((e) => e.kind === "cushion" && e.impulse > 0)).toBe(true);
  });
});
