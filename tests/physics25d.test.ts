import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { createPracticeSession } from "../src/core/practiceSession";

function stepUntilFirstCushion(
  session: ReturnType<typeof createPracticeSession>,
): { readonly vx: number; readonly vy: number } {
  for (let i = 0; i < 400; i++) {
    const snap = session.step(1 / 120);
    if (snap.recentEvents.some((e) => e.kind === "cushion")) {
      const cue = snap.balls[0];
      return { vx: cue.vx, vy: cue.vy };
    }
  }
  throw new Error("Expected cushion collision did not occur");
}

describe("PracticeSession 2.5D spin, throw, and curved pocket jaws", () => {
  it("produces clear follow-through on topspin and screw-back on backspin", () => {
    // Straight shot into the top-middle pocket so the object ball pots cleanly without rebounding back
    const midX = 3.569 * 0.5;
    const setupBalls = [
      { id: 0, kind: "cue" as const, points: 0, x: midX, y: 0.85 },
      { id: 1, kind: "red" as const, points: 1, x: midX, y: 0.45 },
    ];

    const topSpinSession = createPracticeSession({
      seed: 1,
      initialBalls: setupBalls,
    });
    topSpinSession.strike({
      angleRad: -Math.PI / 2,
      power: 0.5,
      tipOffset: { x: 0, y: 0.85 },
    });
    const topEnd = topSpinSession.runUntilSettled();
    const topRed = topEnd.balls.find((b) => b.id === 1)!;
    const topCue = topEnd.balls.find((b) => b.kind === "cue")!;

    const backSpinSession = createPracticeSession({
      seed: 1,
      initialBalls: setupBalls,
    });
    backSpinSession.strike({
      angleRad: -Math.PI / 2,
      power: 0.5,
      tipOffset: { x: 0, y: -0.85 },
    });
    const backEnd = backSpinSession.runUntilSettled();
    const backRed = backEnd.balls.find((b) => b.id === 1)!;
    const backCue = backEnd.balls.find((b) => b.kind === "cue")!;

    expect(topRed.potted).toBe(true);
    expect(backRed.potted).toBe(true);
    const topCuePot = topEnd.shotEvents.find((e) => e.kind === "pot" && e.ballId === 0);
    const backCuePot = backEnd.shotEvents.find((e) => e.kind === "pot" && e.ballId === 0);

    // Topspin follows clearly forward past the contact point (y ≈ 0.5025) toward/into top-middle
    expect(
      (topCuePot?.kind === "pot" && topCuePot.pocketId === "top-middle") ||
        (!topCue.potted && topCue.y < 0.25),
    ).toBe(true);
    // Backspin pulls clearly backward behind the contact point toward/into bottom-middle
    expect(
      (backCuePot?.kind === "pot" && backCuePot.pocketId === "bottom-middle") ||
        (!backCue.potted && backCue.y > 0.8),
    ).toBe(true);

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

  it("shifts oblique cushion rebound angle and exit speed oppositely for running vs check side", () => {
    const cueOnly = [{ id: 0, kind: "cue" as const, points: 0, x: 1.0, y: 0.45 }];
    // Oblique 45-degree shot heading up-right into top cushion (y = 0)
    const obliqueAngle = -Math.PI / 4;

    const run = (tipX: number) => {
      const session = createPracticeSession({ seed: 2, initialBalls: cueOnly });
      session.strike({ angleRad: obliqueAngle, power: 0.5, tipOffset: { x: tipX, y: 0 } });
      const v = stepUntilFirstCushion(session);
      // Rebound angle measured from cushion normal (+y) toward +x: wider angle = larger vx/vy
      return {
        reboundAngleFromNormal: Math.atan2(v.vx, v.vy),
        exitSpeed: Math.hypot(v.vx, v.vy),
      };
    };

    const runningSide = run(0.9); // right side = running side when heading up-right into top rail
    const plainShot = run(0);
    const checkSide = run(-0.9); // left side = check side

    // Running side widens exit angle and preserves/adds exit speed; check side narrows angle and slows ball
    expect(runningSide.reboundAngleFromNormal).toBeGreaterThan(
      plainShot.reboundAngleFromNormal + 0.05,
    );
    expect(checkSide.reboundAngleFromNormal).toBeLessThan(
      plainShot.reboundAngleFromNormal - 0.05,
    );
    expect(runningSide.exitSpeed).toBeGreaterThan(plainShot.exitSpeed);
    expect(checkSide.exitSpeed).toBeLessThan(plainShot.exitSpeed);
  });

  it("applies spin-induced and collision-induced throw to the object ball", () => {
    const straightSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.2, y: 0.889 },
      { id: 1, kind: "red" as const, points: 1, x: 1.6, y: 0.889 },
    ];

    // Straight shot to the right (+x) with strong right side spin throws object ball slightly upward (-y)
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

    // Pure cut-angle collision-induced throw (zero side spin): half-ball hit ideal angle is 30 deg
    const cutSetup = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.2, y: 0.889 - 0.02625 },
      { id: 1, kind: "red" as const, points: 1, x: 1.6, y: 0.889 },
    ];
    const cutSession = createPracticeSession({ seed: 3, initialBalls: cutSetup });
    cutSession.strike({ angleRad: 0, power: 0.3, tipOffset: { x: 0, y: 0 } });

    let redAfterContact = cutSession.getSnapshot().balls.find((b) => b.id === 1)!;
    for (let i = 0; i < 60; i++) {
      const snap = cutSession.step(1 / 120);
      redAfterContact = snap.balls.find((b) => b.id === 1)!;
      if (snap.shotEvents.some((e) => e.kind === "ball_ball")) {
        break;
      }
    }
    const actualAngleDeg = (Math.atan2(redAfterContact.vy, redAfterContact.vx) * 180) / Math.PI;
    expect(actualAngleDeg).toBeGreaterThan(20);
    expect(actualAngleDeg).toBeLessThan(29.8);
  });

  it("pots a long 1.8m cut shot aimed dead-on with topspin and zero side spin without excessive throw", () => {
    const r = 0.02625;
    // Target red sits ~1.8m from top-right corner pocket; cue ball makes a 35 deg cut shot into it
    const pocketX = 3.569;
    const pocketY = 0;
    const redX = 2.05;
    const redY = 0.9;
    const toPocketAngle = Math.atan2(pocketY - redY, pocketX - redX);
    const ghostX = redX - Math.cos(toPocketAngle) * (2 * r);
    const ghostY = redY - Math.sin(toPocketAngle) * (2 * r);
    // Place cue ball 0.65m away at a 35 deg cut angle to the pocket line
    const cueApproachAngle = toPocketAngle + (35 * Math.PI) / 180;
    const cueX = ghostX - Math.cos(cueApproachAngle) * 0.65;
    const cueY = ghostY - Math.sin(cueApproachAngle) * 0.65;

    const session = createPracticeSession({
      seed: 12,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: cueX, y: cueY },
        { id: 1, kind: "red", points: 1, x: redX, y: redY },
      ],
    });

    const aimAngle = Math.atan2(ghostY - cueY, ghostX - cueX);
    const preview = session.computeAimPreview(aimAngle);
    expect(preview?.hit.kind).toBe("ball");
    if (preview?.hit.kind === "ball") {
      expect(preview.hit.intendedPocket?.id).toBe("top-right");
      expect(preview.hit.intendedPocket?.alignedToPot).toBe(true);
    }

    session.strike({
      angleRad: aimAngle,
      power: 0.6,
      tipOffset: { x: 0, y: 0.65 },
    });
    const end = session.runUntilSettled();
    const red = end.balls.find((b) => b.id === 1)!;
    expect(red.potted).toBe(true);
  });

  it("pots a gentle near-cushion shot and spits out a hard shot along the exact same jaw line", () => {
    // Exact same starting position and angle grazing the top-right curved far jaw inside the pocket mouth
    const sameLineBall = [{ id: 0, kind: "cue" as const, points: 0, x: 3.32, y: 0.036 }];
    const sameAngle = 0.055;

    const gentleSession = createPracticeSession({ seed: 4, initialBalls: sameLineBall });
    gentleSession.strike({ angleRad: sameAngle, power: 0.16 });
    const gentleEnd = gentleSession.runUntilSettled();

    expect(gentleEnd.balls[0].potted).toBe(true);
    expect(gentleEnd.shotEvents.some((e) => e.kind === "pot" && e.pocketId === "top-right")).toBe(
      true,
    );

    const hardSession = createPracticeSession({ seed: 4, initialBalls: sameLineBall });
    hardSession.strike({ angleRad: sameAngle, power: 0.95 });
    const hardEnd = hardSession.runUntilSettled();

    expect(hardEnd.balls[0].potted).toBe(false);
    expect(hardEnd.shotEvents.some((e) => e.kind === "cushion" && e.isJaw)).toBe(true);
  });

  it("deflects off-center shots at the middle pocket jaw instead of potting prematurely", () => {
    const midX = 3.569 * 0.5;
    // x = midX + 0.030 lies outside the +-0.01975 throat clearance and must strike the right middle jaw first
    const offCenterMid = [{ id: 0, kind: "cue" as const, points: 0, x: midX + 0.03, y: 0.35 }];
    const session = createPracticeSession({ seed: 6, initialBalls: offCenterMid });
    session.strike({ angleRad: -Math.PI / 2, power: 0.65 });
    const end = session.runUntilSettled();

    expect(end.shotEvents.some((e) => e.kind === "cushion" && e.isJaw)).toBe(true);
  });

  it("clamps cue tip offset safely and flushes cue_strike into recentEvents on the next step", () => {
    const session = createPracticeSession({
      seed: 5,
      initialBalls: [{ id: 0, kind: "cue" as const, points: 0, x: 1.5, y: 0.889 }],
    });

    session.strike({
      angleRad: -Math.PI / 2,
      power: 0.4,
      tipOffset: { x: 5, y: 5 },
    });

    // Audio consumers polling recentEvents after frame step(dt) must receive cue_strike
    const firstFrame = session.step(1 / 60);
    const strikeEvent = firstFrame.recentEvents.find((e) => e.kind === "cue_strike");
    expect(strikeEvent).toBeDefined();
    if (strikeEvent && strikeEvent.kind === "cue_strike") {
      expect(Math.hypot(strikeEvent.tipOffset.x, strikeEvent.tipOffset.y)).toBeCloseTo(1, 5);
    }

    const end = session.runUntilSettled();
    expect(end.shotEvents.some((e) => e.kind === "cushion" && e.impulse > 0)).toBe(true);
  });

  it("carries an 80% safety break off the edge of the red pack back past the table centerline", () => {
    const session = createPracticeSession({ seed: 20260101 });
    const start = session.getSnapshot();
    const cue = start.balls.find((b) => b.kind === "cue")!;
    // Authentic quarter-ball safety break clip off the corner red (center-to-center contact distance is 2R)
    const cornerRed = start.balls.find((b) => b.id === 15)!;
    const clipAngle = Math.atan2(
      cornerRed.y + start.table.ballRadius * 1.5 - cue.y,
      cornerRed.x - cue.x,
    );

    session.strike({ angleRad: clipAngle, power: 0.8 });

    // Track minimum X reached by the cue ball AFTER impacting the red pack (proves it rebounds back past centerline)
    let hitRedPack = false;
    let minReturnX = start.table.width;
    let steps = 0;
    while (session.getSnapshot().phase === "SIMULATING" && steps < 4000) {
      const snap = session.step(1 / 120);
      if (snap.shotEvents.some((e) => e.kind === "ball_ball")) {
        hitRedPack = true;
      }
      if (hitRedPack) {
        const curCue = snap.balls.find((b) => b.kind === "cue")!;
        if (!curCue.potted && curCue.x < minReturnX) {
          minReturnX = curCue.x;
        }
      }
      steps += 1;
    }

    const finalCue = session.getSnapshot().balls.find((b) => b.kind === "cue")!;
    expect(hitRedPack).toBe(true);
    expect(finalCue.potted).toBe(false);
    // Cue ball must rebound off the top/side cushions and travel back past the mid-table blue spot
    expect(minReturnX).toBeLessThan(start.table.width * 0.5);
  });

  it("rebounds cleanly off a cushion without artificial reverse-spin braking or sharp hook on low + right side", () => {
    const session = createPracticeSession({
      seed: 10,
      initialBalls: [{ id: 0, kind: "cue" as const, points: 0, x: 1.2, y: 0.8 }],
    });

    // Strike straight into the top cushion with low + right side spin
    session.strike({
      angleRad: -Math.PI / 2,
      power: 0.75,
      tipOffset: { x: 0.65, y: -0.65 },
    });

    const vAtRebound = stepUntilFirstCushion(session);
    const angleAtRebound = Math.atan2(vAtRebound.vy, vAtRebound.vx);
    const speedAtRebound = Math.hypot(vAtRebound.vx, vAtRebound.vy);

    // Advance 0.35s after leaving the cushion (before hitting another rail)
    const afterRebound = session.step(0.35);
    const cueLater = afterRebound.balls[0];
    const angleLater = Math.atan2(cueLater.vy, cueLater.vx);
    const speedLater = Math.hypot(cueLater.vx, cueLater.vy);

    // Heading must stay smooth (no weird sideways J-hook) and retain healthy rolling speed
    const headingDriftRad = Math.abs(angleLater - angleAtRebound);
    expect(headingDriftRad).toBeLessThan(0.15);
    expect(speedLater).toBeGreaterThan(speedAtRebound * 0.7);
  });

  it("keeps a full-power center-ball straight hit at 0.70m tight near impact instead of excessive forward roll", () => {
    const cueStartX = 1.0;
    const objStartX = 1.7; // 0.70m separation, matching user's short-medium straight shot
    const session = createPracticeSession({
      seed: 11,
      initialBalls: [
        { id: 0, kind: "cue" as const, points: 0, x: cueStartX, y: 0.889 },
        { id: 1, kind: "red" as const, points: 1, x: objStartX, y: 0.889 },
      ],
    });

    session.strike({ angleRad: 0, power: 1.0, tipOffset: { x: 0, y: 0 } });
    // Advance until cue ball settles after the first impact (stop before object ball rebounds off far rail)
    let ballHits = 0;
    let settledCueX = cueStartX;
    for (let i = 0; i < 400; i++) {
      const snap = session.step(1 / 120);
      ballHits += snap.recentEvents.filter((e) => e.kind === "ball_ball").length;
      if (ballHits >= 2) {
        break;
      }
      settledCueX = snap.balls[0].x;
      if (
        ballHits === 1 &&
        Math.hypot(snap.balls[0].vx, snap.balls[0].vy) < 0.01 &&
        Math.hypot(snap.balls[0].omegaX, snap.balls[0].omegaY) < 0.2
      ) {
        break;
      }
    }

    const impactCueX = objStartX - session.getSnapshot().table.ballRadius * 2;
    const postImpactForwardDrift = settledCueX - impactCueX;

    // With realistic Aramith COR (0.97), Strachan cloth (0.20), and 3D vertical spin scrub,
    // a 100% power 0.70m straight center hit creeps only ~1.2-2 ball diameters instead of ~40cm.
    expect(ballHits).toBeGreaterThanOrEqual(1);
    expect(postImpactForwardDrift).toBeGreaterThanOrEqual(0);
    expect(postImpactForwardDrift).toBeLessThan(0.16);
  });

  it("finishes a mid-low cut shot backspin curve early and rolls straight in the second half of the trajectory", () => {
    // Reproduces user's yellow-ball cut shot: cue near bottom rail shooting up into yellow at ~32 deg cut,
    // 68% power, mid-low tip (-0.55)
    const session = createPracticeSession({
      seed: 12,
      initialBalls: [
        { id: 0, kind: "cue" as const, points: 0, x: 0.75, y: 1.54 },
        { id: 16, kind: "yellow" as const, points: 2, x: 0.737, y: 1.181 },
      ],
    });

    const aimAngle = Math.atan2(1.181 - 1.54, 0.737 + 0.028 - 0.75);
    session.strike({ angleRad: aimAngle, power: 0.68, tipOffset: { x: 0, y: -0.55 } });

    // Advance 0.65s after strike (cue has struck yellow and traveled ~0.8-1.0m across the table)
    const mid = session.step(0.65);
    const cueMid = mid.balls[0];
    const headingMid = Math.atan2(cueMid.vy, cueMid.vx);

    // Advance another 0.45s (late trajectory): cue ball must already be in pure straight roll (< 2 deg drift)
    const late = session.step(0.45);
    const cueLate = late.balls[0];
    const headingLate = Math.atan2(cueLate.vy, cueLate.vx);

    expect(Math.hypot(cueLate.vx, cueLate.vy)).toBeGreaterThan(0.3);
    expect(Math.abs(headingLate - headingMid)).toBeLessThan((2 * Math.PI) / 180);
  });

  it("matches intuitive snooker pace benchmarks: 30% cleanly pots the centre blue ball into a corner pocket, and 25%/50%/100% scale by cushion lengths", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const cornerX = STANDARD_TABLE_DIMENSIONS.width;
    const cornerY = 0;

    // 1. Blue ball on centre spot (x=1.7845, y=0.889), cue ball 0.90m behind along the exact straight line to top-right corner pocket
    const pDx = cornerX - spots.blue.x;
    const pDy = cornerY - spots.blue.y;
    const pLen = Math.hypot(pDx, pDy);
    const ux = pDx / pLen;
    const uy = pDy / pLen;

    const potSession = createPracticeSession({
      seed: 13,
      initialBalls: [
        { id: 0, kind: "cue" as const, points: 0, x: spots.blue.x - ux * 0.9, y: spots.blue.y - uy * 0.9 },
        { id: 19, kind: "blue" as const, points: 5, x: spots.blue.x, y: spots.blue.y },
      ],
    });
    potSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.3 });
    const potEnd = potSession.runUntilSettled();
    expect(potEnd.balls.find((b) => b.kind === "blue")!.potted).toBe(true);

    // 2. Open-table baulk-line pace scale (firing straight toward top cushion):
    const countCushions = (power: number) => {
      const s = createPracticeSession({
        seed: 14,
        initialBalls: [
          {
            id: 0,
            kind: "cue" as const,
            points: 0,
            x: STANDARD_TABLE_DIMENSIONS.baulkLineX,
            y: STANDARD_TABLE_DIMENSIONS.height * 0.5,
          },
        ],
      });
      s.strike({ angleRad: 0, power });
      const end = s.runUntilSettled();
      return end.shotEvents.filter((e) => e.kind === "cushion").length;
    };

    // 25% reaches 1 cushion, 50% reaches >= 2 cushions, 100% reaches >= 3 cushions (nearly 4 table lengths)
    expect(r).toBeGreaterThan(0);
    expect(countCushions(0.25)).toBeGreaterThanOrEqual(1);
    expect(countCushions(0.5)).toBeGreaterThanOrEqual(2);
    expect(countCushions(1.0)).toBeGreaterThanOrEqual(3);
  });
});
