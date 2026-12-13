import { describe, expect, it } from "vitest";
import { planSoundTriggers } from "../src/audio/soundPlanner";
import { STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { createPracticeSession } from "../src/core/practiceSession";
import type { PhysicsEvent } from "../src/core/types";
import { computeTableViewport } from "../src/renderer/tableLayout";

describe("Sound planner consuming PracticeSession impulse events", () => {
  it("scales ball-ball clack gain and brightness with collision impulse from real shots", () => {
    const setup = [
      { id: 0, kind: "cue" as const, points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red" as const, points: 1, x: 1.4, y: 0.889 },
    ];

    const softSession = createPracticeSession({ seed: 1, initialBalls: setup });
    softSession.strike({ angleRad: 0, power: 0.15 });
    const softEvents = softSession.runUntilSettled().shotEvents;

    const hardSession = createPracticeSession({ seed: 1, initialBalls: setup });
    hardSession.strike({ angleRad: 0, power: 0.9 });
    const hardEvents = hardSession.runUntilSettled().shotEvents;

    const softClack = planSoundTriggers(softEvents).find((t) => t.kind === "ball_ball");
    const hardClack = planSoundTriggers(hardEvents).find((t) => t.kind === "ball_ball");

    expect(softClack).toBeDefined();
    expect(hardClack).toBeDefined();
    expect(hardClack!.gain).toBeGreaterThan(softClack!.gain * 1.6);
    expect(hardClack!.brightness).toBeGreaterThan(softClack!.brightness);
  });

  it("caps polyphony and micro-staggers simultaneous break collisions to prevent clipping", () => {
    const burst: PhysicsEvent[] = Array.from({ length: 20 }, (_, i) => ({
      kind: "ball_ball",
      ballIdA: 0,
      ballIdB: i + 1,
      impulse: 0.1 + i * 0.03,
      x: 2.8,
      y: 0.889,
    }));

    const planned = planSoundTriggers(burst);
    const clacks = planned.filter((t) => t.kind === "ball_ball");

    expect(clacks.length).toBeLessThanOrEqual(6);
    // Keeps the loudest impacts first and staggers their start offsets slightly
    expect(clacks[0].gain).toBeGreaterThanOrEqual(clacks[clacks.length - 1].gain);
    expect(clacks[clacks.length - 1].delaySeconds).toBeGreaterThan(0);
    expect(clacks.every((t) => t.gain <= 1 && t.gain > 0)).toBe(true);
  });

  it("produces distinct triggers for cue strike, straight cushion, curved jaw, and pocket drop, and silences when muted", () => {
    const events: PhysicsEvent[] = [
      { kind: "cue_strike", speed: 3.2, tipOffset: { x: 0, y: 0 } },
      { kind: "cushion", ballId: 0, impulse: 0.35, isJaw: false, x: 1.2, y: 0, nx: 0, ny: 1 },
      { kind: "cushion", ballId: 1, impulse: 0.25, isJaw: true, x: 3.5, y: 0, nx: -0.7, ny: 0.7 },
      { kind: "pot", ballId: 1, pocketId: "top-right", speed: 1.4 },
    ];

    const triggers = planSoundTriggers(events, { muted: false });
    expect(triggers.some((t) => t.kind === "cue_strike")).toBe(true);
    expect(triggers.some((t) => t.kind === "cushion" && !t.isJaw)).toBe(true);
    expect(triggers.some((t) => t.kind === "cushion" && t.isJaw)).toBe(true);
    expect(triggers.some((t) => t.kind === "pot")).toBe(true);

    const mutedTriggers = planSoundTriggers(events, { muted: true });
    expect(mutedTriggers).toHaveLength(0);
  });
});

describe("Table viewport responsive sizing across desktop resolutions", () => {
  const TOP_BAR_H = 42;
  const COLLAPSIBLE_TOOLBAR_H = 38;
  const BOTTOM_DOCK_H = 66;

  const resolutions = [
    { name: "1280x720", windowW: 1280, windowH: 720 },
    { name: "1440x900", windowW: 1440, windowH: 900 },
    { name: "1920x1080", windowW: 1920, windowH: 1080 },
  ];

  for (const res of resolutions) {
    it(`occupies at least 80% of the stage, stays centered, and has zero HUD overlap at ${res.name}`, () => {
      const stageW = res.windowW;
      const stageH = res.windowH - TOP_BAR_H - BOTTOM_DOCK_H;
      const vp = computeTableViewport(stageW, stageH, 1, STANDARD_TABLE_DIMENSIONS);

      const outerPad = vp.cushionThickness + vp.railThickness;
      const frameLeft = vp.playLeft - outerPad;
      const frameTop = vp.playTop - outerPad;
      const frameW = vp.playWidth + outerPad * 2;
      const frameH = vp.playHeight + outerPad * 2;

      // Strictly inside stage -> zero overlap with top bar and bottom dock (power & cue-tip panels)
      expect(frameLeft).toBeGreaterThanOrEqual(0);
      expect(frameTop).toBeGreaterThanOrEqual(0);
      expect(frameLeft + frameW).toBeLessThanOrEqual(stageW + 0.5);
      expect(frameTop + frameH).toBeLessThanOrEqual(stageH + 0.5);

      // Symmetrically centered horizontally & vertically within 1px
      const rightMargin = stageW - (frameLeft + frameW);
      const bottomMargin = stageH - (frameTop + frameH);
      expect(Math.abs(frameLeft - rightMargin)).toBeLessThanOrEqual(1);
      expect(Math.abs(frameTop - bottomMargin)).toBeLessThanOrEqual(1);

      // Table occupies >= 80% of the playable viewport stage area
      const stageAreaRatio = (frameW * frameH) / (stageW * stageH);
      expect(stageAreaRatio).toBeGreaterThanOrEqual(0.8);

      // Expanding the collapsible toolbar still keeps the table unclipped with zero overlap
      const expandedStageH = stageH - COLLAPSIBLE_TOOLBAR_H;
      const expandedVp = computeTableViewport(stageW, expandedStageH, 1, STANDARD_TABLE_DIMENSIONS);
      const expOuter = expandedVp.cushionThickness + expandedVp.railThickness;
      expect(expandedVp.playTop - expOuter).toBeGreaterThanOrEqual(0);
      expect(expandedVp.playTop + expandedVp.playHeight + expOuter).toBeLessThanOrEqual(
        expandedStageH + 0.5,
      );
    });
  }
});
