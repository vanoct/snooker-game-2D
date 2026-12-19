import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { buildTableGeometry } from "../src/core/pockets";
import { createPracticeSession } from "../src/core/practiceSession";
import { isSnookeredOnBallOn, PLACEMENT_CLEARANCE_GAP_METERS } from "../src/core/rules";
import type { BallState, RackPresetId } from "../src/core/types";

const ALL_PRESETS: readonly RackPresetId[] = [
  "standard",
  "snake-clearance",
  "black-spot-break",
  "long-pot-screw",
  "snooker-escape",
];

describe("T6 Free Table mode, 5 Rack Presets, Multi-step Undo, and Shot Trail", () => {
  it("switches cleanly between rule-break and free-table modes and disables foul interruption in free-table", () => {
    const session = createPracticeSession({
      seed: 601,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.4, y: 0.4 },
        { id: 21, kind: "black", points: 7, x: 1.5, y: 0.889 },
      ],
    });

    expect(session.getSnapshot().rules.mode).toBe("rule-break");
    const afterSwitch = session.setMode("free-table");
    expect(afterSwitch.rules.mode).toBe("free-table");
    expect(afterSwitch.phase).toBe("AIMING");

    // In free-table mode, striking black on a red-looking table MUST NOT trigger FOUL_DECISION
    session.strike({ angleRad: 0, power: 0.35 });
    const settled = session.runUntilSettled();
    expect(settled.phase).toBe("AIMING");
    expect(settled.rules.pendingFoulDecision).toBeNull();
    expect(settled.rules.lastOutcome).toBeNull();

    // Switching back to rule-break preserves balls and restores rule tracking
    const backToRule = session.setMode("rule-break");
    expect(backToRule.rules.mode).toBe("rule-break");
    expect(backToRule.phase).toBe("AIMING");
    expect(backToRule.rules.ballOn).toEqual({ kind: "red" });
  });

  it("clamps free-table ball dragging inside playable bounds, rejects < 2R+0.5mm overlaps, and restores potted balls", () => {
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const minDist = 2 * r + PLACEMENT_CLEARANCE_GAP_METERS;
    const session = createPracticeSession({
      seed: 602,
      mode: "free-table",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.0, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: STANDARD_TABLE_DIMENSIONS.width - 0.18, y: 0.18 },
      ],
    });

    // Dragging outside cushions clamps strictly inside valid playable area & outside corner pocket drop
    const clamped = session.previewBallPlacement(1, -0.5, -0.5);
    expect(clamped.x).toBeGreaterThanOrEqual(r);
    expect(clamped.y).toBeGreaterThanOrEqual(r);
    expect(clamped.x).toBeLessThanOrEqual(STANDARD_TABLE_DIMENSIONS.width - r);
    expect(clamped.y).toBeLessThanOrEqual(STANDARD_TABLE_DIMENSIONS.height - r);
    expect(clamped.isValid).toBe(true);

    // Dragging red #1 too close to cue ball (< 2R + 0.5mm) MUST be rejected with blockingBallIds
    const overlap = session.previewBallPlacement(1, 1.0 + minDist * 0.8, 0.889);
    expect(overlap.isValid).toBe(false);
    expect(overlap.blockingBallIds).toContain(0);
    expect(session.placeBall(1, overlap.x, overlap.y)).toBe(false);
    expect(session.getSnapshot().balls.find((b) => b.id === 1)!.x).toBeCloseTo(2.0, 6);

    // Valid placement moves red #1 cleanly
    expect(session.placeBall(1, 1.6, 0.65)).toBe(true);
    const movedRed = session.getSnapshot().balls.find((b) => b.id === 1)!;
    expect(movedRed.x).toBeCloseTo(1.6, 6);
    expect(movedRed.y).toBeCloseTo(0.65, 6);

    // Pot black #21, then drag it back from pocket tray onto the table in free-table mode
    const blk = session.getSnapshot().balls.find((b) => b.id === 21)!;
    const pDx = STANDARD_TABLE_DIMENSIONS.width - blk.x;
    const pDy = 0 - blk.y;
    const pLen = Math.hypot(pDx, pDy);
    const ghostX = blk.x - (pDx / pLen) * (2 * r);
    const ghostY = blk.y - (pDy / pLen) * (2 * r);
    expect(session.placeBall(0, ghostX - (pDx / pLen) * 0.2, ghostY - (pDy / pLen) * 0.2)).toBe(true);
    const cue = session.getSnapshot().balls.find((b) => b.id === 0)!;
    session.strike({ angleRad: Math.atan2(ghostY - cue.y, ghostX - cue.x), power: 0.45 });
    const afterPot = session.runUntilSettled();
    expect(afterPot.balls.find((b) => b.id === 21)!.potted).toBe(true);

    // Drag potted black back to centre of table
    expect(session.placeBall(21, 1.78, 0.889)).toBe(true);
    const restoredBlack = session.getSnapshot().balls.find((b) => b.id === 21)!;
    expect(restoredBlack.potted).toBe(false);
    expect(restoredBlack.x).toBeCloseTo(1.78, 6);
    expect(restoredBlack.y).toBeCloseTo(0.889, 6);

    // In rule-break mode, arbitrary placeBall is forbidden
    session.setMode("rule-break");
    expect(session.placeBall(1, 1.2, 0.5)).toBe(false);
  });

  it("initializes standard rack and all 4 practice presets cleanly with zero overlaps and zero out-of-bounds balls", () => {
    const session = createPracticeSession({ seed: 603, mode: "free-table" });
    const table = STANDARD_TABLE_DIMENSIONS;
    const geom = buildTableGeometry(table);
    const minPairDist = 2 * table.ballRadius;

    for (const preset of ALL_PRESETS) {
      const snap = session.loadPreset(preset, 603);
      expect(snap.activePreset).toBe(preset);
      expect(snap.balls.length).toBe(22);

      const onTable = snap.balls.filter((b) => !b.potted);
      expect(onTable.length).toBeGreaterThanOrEqual(4);
      expect(onTable.some((b) => b.kind === "cue")).toBe(true);

      for (const b of onTable) {
        expect(b.x).toBeGreaterThanOrEqual(table.ballRadius);
        expect(b.x).toBeLessThanOrEqual(table.width - table.ballRadius);
        expect(b.y).toBeGreaterThanOrEqual(table.ballRadius);
        expect(b.y).toBeLessThanOrEqual(table.height - table.ballRadius);
        for (const p of geom.pockets) {
          expect(Math.hypot(b.x - p.x, b.y - p.y)).toBeGreaterThan(p.dropRadius);
        }
      }

      for (let i = 0; i < onTable.length; i++) {
        for (let j = i + 1; j < onTable.length; j++) {
          const d = Math.hypot(onTable[i].x - onTable[j].x, onTable[i].y - onTable[j].y);
          expect(d).toBeGreaterThanOrEqual(minPairDist - 1e-6);
        }
      }

      if (preset === "snooker-escape") {
        expect(isSnookeredOnBallOn(snap.balls as BallState[], { kind: "red" }, table)).toBe(true);
      }
    }
  });

  it("loads snake clearance in rule-break mode with 7/5/3 reds evenly spaced on the centerline, 6 colors on spots, and 147 remaining", () => {
    const session = createPracticeSession({ seed: 604, mode: "rule-break" });
    const snap = session.loadPreset("snake-clearance", 604);
    expect(snap.activePreset).toBe("snake-clearance");
    expect(snap.phase).toBe("PLACING_CUE_BALL");
    expect(snap.rules.ballOn).toEqual({ kind: "red" });
    expect(snap.rules.remainingPoints).toBe(147);

    const reds = snap.balls.filter((b) => b.kind === "red" && !b.potted);
    const colors = snap.balls.filter(
      (b) => b.kind !== "red" && b.kind !== "cue" && !b.potted,
    );
    expect(reds.length).toBe(15);
    expect(colors.length).toBe(6);

    // Line-up A: seven between brown and blue, five between blue and pink,
    // and three between pink and black, in metres on a standard 12ft table.
    const expectedRedXs = [
      0.8679375, 0.998875, 1.1298125, 1.26075, 1.3916875, 1.522625, 1.6535625,
      1.9332083, 2.0819167, 2.230625, 2.3793333, 2.5280417,
      2.8188125, 2.960875, 3.1029375,
    ];
    const sortedReds = [...reds].sort((a, b) => a.x - b.x);
    for (const [index, red] of sortedReds.entries()) {
      expect(red.x).toBeCloseTo(expectedRedXs[index], 6);
      expect(red.y).toBeCloseTo(0.889, 6);
    }

    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    for (const [kind, spot] of Object.entries(spots)) {
      const color = colors.find((ball) => ball.kind === kind)!;
      expect(color.x).toBeCloseTo(spot.x, 6);
      expect(color.y).toBeCloseTo(spot.y, 6);
    }
    const cue = snap.balls.find((ball) => ball.kind === "cue")!;
    expect(cue.potted).toBe(true);
    expect(cue.x).toBeCloseTo(0.737, 6);
    expect(cue.y).toBeCloseTo(1.05252, 6);
    expect(session.placeCueBall(cue.x, cue.y)).toBe(true);
    expect(session.getSnapshot().balls.find((ball) => ball.kind === "cue")!.potted).toBe(false);
  });

  it("supports multi-step undo across consecutive shots, restoring exact ball positions, rule state, aim angle, power, and cue tip offset", () => {
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const tX = topRightX - 0.24;
    const tY = 0.24;
    const len = Math.hypot(topRightX - tX, 0 - tY);
    const ux = (topRightX - tX) / len;
    const uy = (0 - tY) / len;

    const session = createPracticeSession({
      seed: 604,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.24, y: tY - uy * 0.24 },
        { id: 1, kind: "red", points: 1, x: tX, y: tY },
        { id: 2, kind: "red", points: 1, x: 1.4, y: 0.9 },
        { id: 19, kind: "blue", points: 5, x: 1.8, y: 0.889 },
      ],
    });

    const snap0 = session.getSnapshot();
    expect(snap0.canUndo).toBe(false);
    expect(snap0.undoDepth).toBe(0);

    // Shot 1: pot red #1 with specific tipOffset -> currentBreak becomes 1, ballOn becomes any-color
    const shot1 = {
      angleRad: Math.atan2(uy, ux),
      power: 0.38,
      tipOffset: { x: 0.15, y: -0.3 },
    };
    session.strike(shot1);
    const snap1 = session.runUntilSettled();
    expect(snap1.rules.currentBreak).toBe(1);
    expect(snap1.rules.ballOn).toEqual({ kind: "any-color" });
    expect(snap1.canUndo).toBe(true);
    expect(snap1.undoDepth).toBe(1);

    // Shot 2: intentionally miss / foul on any-color turn with distinct angle & tipOffset
    const shot2 = {
      angleRad: Math.PI,
      power: 0.25,
      tipOffset: { x: -0.4, y: 0.2 },
    };
    session.strike(shot2);
    const snap2 = session.runUntilSettled();
    expect(snap2.undoDepth).toBe(2);
    expect(snap2.rules.currentBreak).toBe(0);
    expect(snap2.rules.opponentScore).toBe(4);

    // Undo #1 -> restores exact state right before Shot 2 (including break=1, any-color, shot2 input!)
    const undo1 = session.undo();
    expect(undo1).not.toBeNull();
    expect(undo1!.restoredShot.angleRad).toBeCloseTo(shot2.angleRad, 8);
    expect(undo1!.restoredShot.power).toBeCloseTo(shot2.power, 8);
    expect(undo1!.restoredShot.tipOffset.x).toBeCloseTo(shot2.tipOffset.x, 8);
    expect(undo1!.restoredShot.tipOffset.y).toBeCloseTo(shot2.tipOffset.y, 8);
    expect(undo1!.snapshot.phase).toBe("AIMING");
    expect(undo1!.snapshot.rules.currentBreak).toBe(1);
    expect(undo1!.snapshot.rules.opponentScore).toBe(0);
    expect(undo1!.snapshot.rules.ballOn).toEqual({ kind: "any-color" });
    expect(undo1!.snapshot.undoDepth).toBe(1);
    for (const b1 of snap1.balls) {
      const r1 = undo1!.snapshot.balls.find((b) => b.id === b1.id)!;
      expect(r1.potted).toBe(b1.potted);
      expect(r1.x).toBeCloseTo(b1.x, 8);
      expect(r1.y).toBeCloseTo(b1.y, 8);
    }

    // Undo #2 -> restores exact initial state before Shot 1 (including red #1 un-potted and shot1 input!)
    const undo2 = session.undo();
    expect(undo2).not.toBeNull();
    expect(undo2!.restoredShot.angleRad).toBeCloseTo(shot1.angleRad, 8);
    expect(undo2!.restoredShot.power).toBeCloseTo(shot1.power, 8);
    expect(undo2!.restoredShot.tipOffset.x).toBeCloseTo(shot1.tipOffset.x, 8);
    expect(undo2!.restoredShot.tipOffset.y).toBeCloseTo(shot1.tipOffset.y, 8);
    expect(undo2!.snapshot.rules.currentBreak).toBe(0);
    expect(undo2!.snapshot.rules.ballOn).toEqual({ kind: "red" });
    expect(undo2!.snapshot.canUndo).toBe(false);
    expect(undo2!.snapshot.undoDepth).toBe(0);
    for (const b0 of snap0.balls) {
      const r0 = undo2!.snapshot.balls.find((b) => b.id === b0.id)!;
      expect(r0.potted).toBe(b0.potted);
      expect(r0.x).toBeCloseTo(b0.x, 8);
      expect(r0.y).toBeCloseTo(b0.y, 8);
    }

    // Undo when stack empty returns null
    expect(session.undo()).toBeNull();
  });

  it("records deterministic Shot Trail polylines for cue ball and struck object balls while omitting stationary balls", () => {
    const session = createPracticeSession({
      seed: 605,
      mode: "free-table",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 1.5, y: 0.889 },
        { id: 19, kind: "blue", points: 5, x: 2.5, y: 0.35 }, // untouched stationary ball
      ],
    });

    expect(session.getSnapshot().lastShotTrail).toEqual([]);

    session.strike({ angleRad: 0.02, power: 0.45 });
    const after = session.runUntilSettled();

    const cueTrail = after.lastShotTrail.find((t) => t.ballId === 0);
    const redTrail = after.lastShotTrail.find((t) => t.ballId === 1);
    const blueTrail = after.lastShotTrail.find((t) => t.ballId === 19);

    expect(cueTrail).toBeDefined();
    expect(redTrail).toBeDefined();
    expect(blueTrail).toBeUndefined();

    expect(cueTrail!.points.length).toBeGreaterThanOrEqual(2);
    expect(redTrail!.points.length).toBeGreaterThanOrEqual(2);

    // Start & end points match pre-shot and settled coordinates
    expect(cueTrail!.points[0].x).toBeCloseTo(1.0, 6);
    expect(cueTrail!.points[0].y).toBeCloseTo(0.889, 6);
    const settledCue = after.balls.find((b) => b.id === 0)!;
    const lastCuePt = cueTrail!.points[cueTrail!.points.length - 1];
    expect(lastCuePt.x).toBeCloseTo(settledCue.x, 4);
    expect(lastCuePt.y).toBeCloseTo(settledCue.y, 4);

    expect(redTrail!.points[0].x).toBeCloseTo(1.5, 6);
    expect(redTrail!.points[0].y).toBeCloseTo(0.889, 6);
  });

  it("isolates cross-mode undo and mid-simulation mode switches from leaking rule or Free Ball state", () => {
    // 1. Mid-simulation switch from free-table -> rule-break must NOT trigger a stale foul or broken Miss
    const midRollSession = createPracticeSession({
      seed: 606,
      mode: "free-table",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.8, y: 0.4 },
        { id: 21, kind: "black", points: 7, x: 1.4, y: 0.889 },
      ],
    });
    midRollSession.strike({ angleRad: 0, power: 0.4 });
    midRollSession.step(0.05);
    expect(midRollSession.getSnapshot().phase).toBe("SIMULATING");
    midRollSession.setMode("rule-break");
    const afterMidSwitch = midRollSession.runUntilSettled();
    expect(afterMidSwitch.rules.mode).toBe("rule-break");
    expect(afterMidSwitch.phase).toBe("AIMING");
    expect(afterMidSwitch.rules.pendingFoulDecision).toBeNull();
    expect(afterMidSwitch.rules.lastOutcome).toBeNull();

    // 2. Cross-mode undo from rule-break Free Ball into free-table must NOT leak isFreeBallActive
    const fbSession = createPracticeSession({
      seed: 607,
      mode: "rule-break",
      preset: "snooker-escape",
    });
    expect(fbSession.getSnapshot().phase).toBe("AIMING");
    expect(fbSession.getSnapshot().cuePlacementArea).toBeNull();
    // Trigger no-hit snooker foul -> enable Free Ball -> nominate yellow -> strike -> switch to free-table -> undo
    fbSession.strike({ angleRad: Math.PI, power: 0.01 });
    const foulSnap = fbSession.runUntilSettled();
    expect(foulSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(true);
    expect(fbSession.resolveFoulDecision("free-ball")).toBe(true);
    expect(fbSession.nominateFreeBall(16)).toBe(true);
    fbSession.strike({ angleRad: Math.PI / 2, power: 0.25 });
    fbSession.runUntilSettled();

    fbSession.setMode("free-table");
    const crossUndo = fbSession.undo();
    expect(crossUndo).not.toBeNull();
    expect(crossUndo!.snapshot.rules.mode).toBe("free-table");
    expect(crossUndo!.snapshot.rules.isFreeBallActive).toBe(false);
    expect(crossUndo!.snapshot.rules.freeBallBallId).toBeNull();
    expect(crossUndo!.snapshot.rules.pendingFoulDecision).toBeNull();
  });
});
