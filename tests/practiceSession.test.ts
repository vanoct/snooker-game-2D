import { describe, expect, it } from "vitest";
import { createPracticeSession } from "../src/core/practiceSession";

describe("PracticeSession", () => {
  it("initializes a standard 12ft snooker table with 22 non-overlapping balls and tunable physics defaults", () => {
    const session = createPracticeSession({
      seed: 42,
      physics: { rackJitterMeters: 0 },
    });

    const snapshot = session.getSnapshot();

    expect(snapshot.phase).toBe("AIMING");
    expect(snapshot.table.width).toBeCloseTo(3.569, 6);
    expect(snapshot.table.height).toBeCloseTo(1.778, 6);
    expect(snapshot.table.ballRadius).toBeCloseTo(0.02625, 6);
    expect(snapshot.table.baulkLineX).toBeCloseTo(0.737, 6);
    expect(snapshot.table.dZoneRadius).toBeCloseTo(0.292, 6);

    expect(snapshot.physics.linearSettleSpeed).toBe(0.005);
    expect(snapshot.physics.angularSettleSpeed).toBe(0.1);
    expect(snapshot.physics.rackGapMeters).toBe(0.0002);

    expect(snapshot.balls).toHaveLength(22);
    expect(snapshot.balls.filter((b) => b.kind === "cue")).toHaveLength(1);
    expect(snapshot.balls.filter((b) => b.kind === "red")).toHaveLength(15);
    expect(snapshot.balls.filter((b) => b.kind !== "cue" && b.kind !== "red")).toHaveLength(6);

    // Cue ball starts inside D-Zone (x <= baulkLineX and within dZoneRadius of baulk center)
    const cueBall = snapshot.balls.find((b) => b.kind === "cue")!;
    const dxD = cueBall.x - snapshot.table.baulkLineX;
    const dyD = cueBall.y - snapshot.table.height / 2;
    expect(cueBall.x).toBeLessThanOrEqual(snapshot.table.baulkLineX + 1e-9);
    expect(Math.hypot(dxD, dyD)).toBeLessThanOrEqual(snapshot.table.dZoneRadius + 1e-9);

    // Every ball lies strictly inside inner cushion bounds and no two balls overlap
    const r = snapshot.table.ballRadius;
    for (let i = 0; i < snapshot.balls.length; i++) {
      const a = snapshot.balls[i];
      expect(a.x).toBeGreaterThanOrEqual(r);
      expect(a.x).toBeLessThanOrEqual(snapshot.table.width - r);
      expect(a.y).toBeGreaterThanOrEqual(r);
      expect(a.y).toBeLessThanOrEqual(snapshot.table.height - r);

      for (let j = i + 1; j < snapshot.balls.length; j++) {
        const b = snapshot.balls[j];
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(2 * r - 1e-9);
      }
    }
  });

  it("applies deterministic seeded rack jitter and allows disabling jitter for exact symmetry", () => {
    const a1 = createPracticeSession({ seed: 1001 }).getSnapshot();
    const a2 = createPracticeSession({ seed: 1001 }).getSnapshot();
    const b = createPracticeSession({ seed: 2002 }).getSnapshot();
    const zeroJitter = createPracticeSession({
      seed: 1001,
      physics: { rackJitterMeters: 0 },
    }).getSnapshot();

    expect(a1.balls).toEqual(a2.balls);

    const aRed1 = a1.balls.find((ball) => ball.id === 1)!;
    const bRed1 = b.balls.find((ball) => ball.id === 1)!;
    expect(aRed1.x !== bRed1.x || aRed1.y !== bRed1.y).toBe(true);

    const exactApexRed = zeroJitter.balls.find((ball) => ball.id === 1)!;
    expect(exactApexRed.y).toBeCloseTo(zeroJitter.table.height / 2, 12);
  });

  it("strikes the cue ball along the aimed angle, decelerates smoothly, and settles back to AIMING", () => {
    const session = createPracticeSession({
      seed: 42,
      physics: { rackJitterMeters: 0 },
    });

    const beforeCue = session.getSnapshot().balls.find((b) => b.kind === "cue")!;
    // Aim straight up along open baulk cloth (x = 0.591 has ~1.0m clear cloth to the top rail)
    session.strike({ angleRad: -Math.PI / 2, power: 0.18 });

    const during = session.getSnapshot();
    expect(during.phase).toBe("SIMULATING");
    expect(during.shotCount).toBe(1);

    const afterOneStep = session.step(1 / 60);
    const movingCue = afterOneStep.balls.find((b) => b.kind === "cue")!;
    expect(movingCue.y).toBeLessThan(beforeCue.y);
    expect(movingCue.x).toBeCloseTo(beforeCue.x, 9);

    const settled = session.runUntilSettled();
    expect(settled.phase).toBe("AIMING");

    const finalCue = settled.balls.find((b) => b.kind === "cue")!;
    expect(finalCue.y).toBeLessThan(beforeCue.y - 0.3);
    expect(finalCue.vx).toBe(0);
    expect(finalCue.vy).toBe(0);
    expect(finalCue.omegaX).toBe(0);
    expect(finalCue.omegaY).toBe(0);
    expect(finalCue.omegaZ).toBe(0);
  });

  it("rebounds cleanly off cushions without ever leaving legal table bounds", () => {
    const session = createPracticeSession({
      seed: 42,
      physics: { rackJitterMeters: 0 },
    });

    const initial = session.getSnapshot();
    const r = initial.table.ballRadius;

    // Fire straight into the baulk cushion (x = 0) at medium power
    session.strike({ angleRad: Math.PI, power: 0.45 });

    let reversedDirection = false;
    let steps = 0;
    while (session.getSnapshot().phase === "SIMULATING" && steps < 4000) {
      const snap = session.step(1 / 120);
      const cue = snap.balls.find((b) => b.kind === "cue")!;
      expect(cue.x).toBeGreaterThanOrEqual(r - 1e-6);
      expect(cue.x).toBeLessThanOrEqual(snap.table.width - r + 1e-6);
      expect(cue.y).toBeGreaterThanOrEqual(r - 1e-6);
      expect(cue.y).toBeLessThanOrEqual(snap.table.height - r + 1e-6);
      if (cue.vx > 0.2) {
        reversedDirection = true;
      }
      steps += 1;
    }

    expect(reversedDirection).toBe(true);
    expect(session.getSnapshot().phase).toBe("AIMING");
  });

  it("handles a full-power break into the 15-red pack deterministically with zero tunneling or overlap", () => {
    const runBreak = () => {
      const session = createPracticeSession({ seed: 2026 });
      const start = session.getSnapshot();
      const cue = start.balls.find((b) => b.kind === "cue")!;
      const apexRed = start.balls.find((b) => b.id === 1)!;
      const angleToPack = Math.atan2(apexRed.y - cue.y, apexRed.x - cue.x);

      session.strike({ angleRad: angleToPack, power: 1.0 });

      const r = start.table.ballRadius;
      let minPairwiseDistance = Number.POSITIVE_INFINITY;
      let outOfBoundsDetected = false;
      let nonFiniteDetected = false;
      let steps = 0;

      while (session.getSnapshot().phase === "SIMULATING" && steps < 8000) {
        const snap = session.step(1 / 120);
        const balls = snap.balls;
        for (let i = 0; i < balls.length; i++) {
          const a = balls[i];
          if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) {
            nonFiniteDetected = true;
          }
          if (
            a.x < r - 1e-5 ||
            a.x > snap.table.width - r + 1e-5 ||
            a.y < r - 1e-5 ||
            a.y > snap.table.height - r + 1e-5
          ) {
            outOfBoundsDetected = true;
          }
          for (let j = i + 1; j < balls.length; j++) {
            const b = balls[j];
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            if (dist < minPairwiseDistance) {
              minPairwiseDistance = dist;
            }
          }
        }
        steps += 1;
      }

      expect(nonFiniteDetected).toBe(false);
      expect(outOfBoundsDetected).toBe(false);
      expect(minPairwiseDistance).toBeGreaterThanOrEqual(2 * r - 1e-5);

      return { start, end: session.getSnapshot() };
    };

    const first = runBreak();
    const second = runBreak();

    expect(first.end.phase).toBe("AIMING");
    expect(first.end.balls).toEqual(second.end.balls);

    // Confirm multiple red balls scattered from their starting coordinates
    const movedReds = first.end.balls.filter((ball) => {
      if (ball.kind !== "red") return false;
      const initialBall = first.start.balls.find((b) => b.id === ball.id)!;
      return Math.hypot(ball.x - initialBall.x, ball.y - initialBall.y) > 0.05;
    });
    expect(movedReds.length).toBeGreaterThanOrEqual(5);

    // No ball-ball overlap after settling
    const r = first.end.table.ballRadius;
    for (let i = 0; i < first.end.balls.length; i++) {
      for (let j = i + 1; j < first.end.balls.length; j++) {
        const a = first.end.balls[i];
        const b = first.end.balls[j];
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(2 * r - 1e-5);
      }
    }
  });

  it("respects custom tunable physics config overrides", () => {
    const fastCloth = createPracticeSession({
      seed: 42,
      physics: { rackJitterMeters: 0, rollingResistance: 0.01 },
    });
    const slowCloth = createPracticeSession({
      seed: 42,
      physics: { rackJitterMeters: 0, rollingResistance: 0.04 },
    });

    const startCueY = fastCloth.getSnapshot().balls.find((b) => b.kind === "cue")!.y;
    fastCloth.strike({ angleRad: -Math.PI / 2, power: 0.12 });
    slowCloth.strike({ angleRad: -Math.PI / 2, power: 0.12 });

    const fastDist = startCueY - fastCloth.runUntilSettled().balls.find((b) => b.kind === "cue")!.y;
    const slowDist = startCueY - slowCloth.runUntilSettled().balls.find((b) => b.kind === "cue")!.y;

    expect(fastDist).toBeGreaterThan(slowDist * 2);
  });
});
