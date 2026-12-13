import { describe, expect, it } from "vitest";
import { createPracticeSession } from "../src/core/practiceSession";

describe("PracticeSession aim preview and lossless 3x fast-forward", () => {
  it("computes exact ghost ball position, object separation direction, and perpendicular cue tangent on a cut shot", () => {
    const r = 0.02625;
    // Cue ball aims straight right (+x) at the upper half of a red ball offset by +R vertically (exact 30 deg cut)
    const session = createPracticeSession({
      seed: 1,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 - r },
        { id: 1, kind: "red", points: 1, x: 1.8, y: 0.889 },
      ],
    });

    const preview = session.computeAimPreview(0);
    expect(preview).not.toBeNull();
    expect(preview!.hit.kind).toBe("ball");

    if (preview && preview.hit.kind === "ball") {
      // Distance from ghost ball to object ball center must equal exact ball diameter 2R
      const distGhostToObj = Math.hypot(
        preview.hit.ballX - preview.ghostX,
        preview.hit.ballY - preview.ghostY,
      );
      expect(distGhostToObj).toBeCloseTo(2 * r, 6);

      // Half-ball hit: sin(theta) = R / (2R) = 0.5 -> object ball separates at +30 deg
      const objectAngleDeg = (Math.atan2(preview.hit.objectDirY, preview.hit.objectDirX) * 180) / Math.PI;
      expect(objectAngleDeg).toBeCloseTo(30, 3);

      // Cue ball tangent line must be strictly perpendicular to object separation and point into the cut (-60 deg)
      const dot =
        preview.hit.objectDirX * preview.hit.cueTangentDirX +
        preview.hit.objectDirY * preview.hit.cueTangentDirY;
      expect(dot).toBeCloseTo(0, 6);

      const tangentAngleDeg =
        (Math.atan2(preview.hit.cueTangentDirY, preview.hit.cueTangentDirX) * 180) / Math.PI;
      expect(tangentAngleDeg).toBeCloseTo(-60, 3);
    }
  });

  it("detects straight cushion, curved pocket jaw, and direct pocket mouth hits accurately", () => {
    const midX = 3.569 * 0.5;
    const session = createPracticeSession({
      seed: 2,
      initialBalls: [{ id: 0, kind: "cue", points: 0, x: 1.2, y: 0.5 }],
    });

    // Aim straight up into the straight top cushion
    const cushionPreview = session.computeAimPreview(-Math.PI / 2);
    expect(cushionPreview?.hit.kind).toBe("cushion");
    if (cushionPreview?.hit.kind === "cushion") {
      expect(cushionPreview.hit.isJaw).toBe(false);
      expect(cushionPreview.ghostY).toBeCloseTo(0.02625, 5);
    }

    // Aim straight into the top-middle pocket mouth from directly below
    const pocketSession = createPracticeSession({
      seed: 2,
      initialBalls: [{ id: 0, kind: "cue", points: 0, x: midX, y: 0.5 }],
    });
    const pocketPreview = pocketSession.computeAimPreview(-Math.PI / 2);
    expect(pocketPreview?.hit.kind).toBe("pocket");
    if (pocketPreview?.hit.kind === "pocket") {
      expect(pocketPreview.hit.pocketId).toBe("top-middle");
    }

    // Aim off-center straight into the right curved jaw of top-middle pocket
    const jawSession = createPracticeSession({
      seed: 2,
      initialBalls: [{ id: 0, kind: "cue", points: 0, x: midX + 0.03, y: 0.5 }],
    });
    const jawPreview = jawSession.computeAimPreview(-Math.PI / 2);
    expect(jawPreview?.hit.kind).toBe("cushion");
    if (jawPreview?.hit.kind === "cushion") {
      expect(jawPreview.hit.isJaw).toBe(true);
    }
  });

  it("produces bit-for-bit identical ball states and shotEvents under 3x lossless fast-forward vs 1x stepping", () => {
    const runAtScale = (timeScale: number) => {
      const session = createPracticeSession({ seed: 20260101 });
      const start = session.getSnapshot();
      const cue = start.balls.find((b) => b.kind === "cue")!;
      const apexRed = start.balls.find((b) => b.id === 1)!;
      const angle = Math.atan2(apexRed.y - cue.y, apexRed.x - cue.x);

      session.strike({
        angleRad: angle,
        power: 0.85,
        tipOffset: { x: 0.35, y: -0.25 },
      });

      let frames = 0;
      while (session.getSnapshot().phase === "SIMULATING" && frames < 4000) {
        session.step(1 / 60, timeScale);
        frames += 1;
      }

      return { frames, end: session.getSnapshot() };
    };

    const normal = runAtScale(1);
    const fast = runAtScale(3);

    expect(normal.end.phase).toBe("AIMING");
    expect(fast.end.phase).toBe("AIMING");
    // 3x fast-forward finishes in roughly one-third the display frames
    expect(fast.frames).toBeLessThan(Math.ceil(normal.frames / 2.5));
    // Yet produces 100% identical final ball states and full shotEvents
    expect(fast.end.balls).toEqual(normal.end.balls);
    expect(fast.end.shotEvents).toEqual(normal.end.shotEvents);
  });
});
