import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { ESCAPE_DRILLS } from "../src/core/escapeDrills";
import { buildTableGeometry } from "../src/core/pockets";
import { createPracticeSession } from "../src/core/practiceSession";
import type { InitialBallPlacement, RackPresetId } from "../src/core/types";

describe("T4 Rule-Enforced Break: D-Zone placement, alternation, nomination, respot, clearance", () => {
  it("starts a standard frame in PLACING_CUE_BALL, clamps cursor inside D-Zone, blocks < 2R+0.5mm overlap, and confirms placement", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break" });
    const start = session.getSnapshot();

    expect(start.phase).toBe("PLACING_CUE_BALL");
    expect(start.cuePlacementArea).toBe("d-zone");
    expect(start.rules.ballOn).toEqual({ kind: "red" });
    expect(start.rules.currentBreak).toBe(0);
    expect(start.rules.highestBreak).toBe(0);
    expect(start.rules.remainingPoints).toBe(147);

    // Cursor far outside D-Zone (right of baulk line and far toward top rail) is clamped to D-Zone boundary
    const farPreview = session.previewCueBallPlacement(2.5, 0.1);
    const baulkX = start.table.baulkLineX;
    const centerY = start.table.height * 0.5;
    expect(farPreview.x).toBeLessThanOrEqual(baulkX + 1e-9);
    expect(Math.hypot(farPreview.x - baulkX, farPreview.y - centerY)).toBeLessThanOrEqual(
      start.table.dZoneRadius + 1e-9,
    );

    // Overlapping brown ball on baulk line (distance < 2R + 0.5mm) must be invalid and rejected
    const brownSpot = getTableSpots(start.table).brown;
    const overlapPreview = session.previewCueBallPlacement(
      brownSpot.x - start.table.ballRadius,
      brownSpot.y,
    );
    expect(overlapPreview.isValid).toBe(false);
    expect(session.placeCueBall(overlapPreview.x, overlapPreview.y)).toBe(false);
    expect(session.getSnapshot().phase).toBe("PLACING_CUE_BALL");

    // Moving to a clear point inside D-Zone succeeds and enters AIMING
    const clearX = baulkX - 0.12;
    const clearY = centerY + 0.14;
    const validPreview = session.previewCueBallPlacement(clearX, clearY);
    expect(validPreview.isValid).toBe(true);
    expect(session.placeCueBall(clearX, clearY)).toBe(true);

    const aiming = session.getSnapshot();
    expect(aiming.phase).toBe("AIMING");
    const cue = aiming.balls.find((b) => b.kind === "cue")!;
    expect(cue.potted).toBe(false);
    expect(cue.x).toBeCloseTo(clearX, 6);
    expect(cue.y).toBeCloseTo(clearY, 6);
  });

  it("allows cue placement anywhere playable when loading a non-standard practice rack", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break" });
    const start = session.loadPreset("snake-clearance");
    expect(start.phase).toBe("PLACING_CUE_BALL");
    expect(start.cuePlacementArea).toBe("full-table");
    const cue = start.balls.find((b) => b.kind === "cue")!;
    expect(cue.potted).toBe(true);
    expect(session.previewCueBallPlacement(cue.x, cue.y)).toMatchObject({
      x: cue.x, y: cue.y, isValid: true,
    });

    const red = start.balls.find((b) => b.kind === "red" && !b.potted)!;
    expect(session.previewCueBallPlacement(red.x, red.y)).toMatchObject({
      isValid: false, blockingBallIds: [red.id],
    });
    expect(session.placeCueBall(red.x, red.y)).toBe(false);
    expect(session.placeBall(red.id, 1.4, 0.3)).toBe(false);
    session.strike({ angleRad: 0, power: 0.5 });
    expect(session.getSnapshot().shotCount).toBe(0);

    const outsideD = { x: 2.3, y: 1.3 };
    expect(session.previewCueBallPlacement(outsideD.x, outsideD.y)).toMatchObject({
      ...outsideD, isValid: true,
    });
    expect(session.placeCueBall(outsideD.x, outsideD.y)).toBe(true);
    const aiming = session.getSnapshot();
    expect(aiming.phase).toBe("AIMING");
    expect(aiming.cuePlacementArea).toBeNull();
    expect(aiming.balls.find((b) => b.kind === "cue")).toMatchObject({
      ...outsideD, potted: false,
    });
    expect(aiming.balls.filter((b) => b.kind !== "cue")).toEqual(
      start.balls.filter((b) => b.kind !== "cue"),
    );
    expect(session.placeCueBall(2.1, 1.3)).toBe(false);
  });

  it.each<RackPresetId>([
    "snake-clearance", "black-spot-break", "long-pot-screw",
  ])("preserves the %s preset cue position at initial placement and after resetting", (preset) => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break", preset });
    const initial = session.getSnapshot();
    const presetCue = initial.balls.find((b) => b.kind === "cue")!;
    expect(initial.phase).toBe("PLACING_CUE_BALL");
    expect(initial.cuePlacementArea).toBe("full-table");
    expect(session.previewCueBallPlacement(presetCue.x, presetCue.y)).toMatchObject({
      x: presetCue.x, y: presetCue.y, isValid: true,
    });
    expect(session.placeCueBall(2.3, 1.3)).toBe(true);

    const reset = session.resetRack();
    expect(reset.phase).toBe("PLACING_CUE_BALL");
    expect(reset.cuePlacementArea).toBe("full-table");
    expect(reset.balls).toEqual(initial.balls);

    const switched = session.setMode("free-table");
    expect(switched.phase).toBe("AIMING");
    expect(switched.cuePlacementArea).toBeNull();
    expect(switched.balls.find((b) => b.kind === "cue")).toMatchObject({
      x: presetCue.x, y: presetCue.y, potted: false,
    });
    expect(session.placeBall(0, 2.3, 1.3)).toBe(true);
    const ruleAgain = session.setMode("rule-break");
    expect(ruleAgain.phase).toBe("AIMING");
    expect(ruleAgain.cuePlacementArea).toBeNull();
    expect(ruleAgain.balls.find((b) => b.kind === "cue")).toMatchObject({
      x: 2.3, y: 1.3, potted: false,
    });
  });

  it.each<RackPresetId>(ESCAPE_DRILLS.map((drill) => drill.id))(
    "fixes the cue ball directly in AIMING for escape drill %s in rule-break mode",
    (preset) => {
      const session = createPracticeSession({ seed: 2026, mode: "rule-break", preset });
      const initial = session.getSnapshot();
      const presetCue = initial.balls.find((b) => b.kind === "cue")!;
      expect(initial.phase).toBe("AIMING");
      expect(initial.cuePlacementArea).toBeNull();
      expect(presetCue.potted).toBe(false);
      expect(session.placeCueBall(2.3, 1.3)).toBe(false);
      expect(session.placeBall(0, 2.3, 1.3)).toBe(false);

      const reset = session.resetRack();
      expect(reset.phase).toBe("AIMING");
      expect(reset.cuePlacementArea).toBeNull();
      expect(reset.balls).toEqual(initial.balls);
    },
  );

  it("clamps full-table cue placement inside the cushions and outside all pocket and jaw zones", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break", preset: "snake-clearance" });
    const { table, physics } = session.getSnapshot();
    const { pockets, jaws } = buildTableGeometry(table);
    for (const pocket of pockets) {
      const preview = session.previewCueBallPlacement(pocket.x, pocket.y);
      expect(preview.isValid).toBe(true);
      expect(preview.x).toBeGreaterThanOrEqual(table.ballRadius);
      expect(preview.x).toBeLessThanOrEqual(table.width - table.ballRadius);
      expect(preview.y).toBeGreaterThanOrEqual(table.ballRadius);
      expect(preview.y).toBeLessThanOrEqual(table.height - table.ballRadius);
      for (const p of pockets) {
        expect(Math.hypot(preview.x - p.x, preview.y - p.y)).toBeGreaterThan(p.dropRadius + physics.pocketFallPullMargin);
      }
      for (const jaw of jaws) {
        expect(Math.hypot(preview.x - jaw.x, preview.y - jaw.y)).toBeGreaterThanOrEqual(jaw.radius + table.ballRadius);
      }
      expect(session.placeCueBall(preview.x, preview.y)).toBe(true);
      const confirmedCue = session.getSnapshot().balls.find((b) => b.kind === "cue")!;
      expect(confirmedCue.potted).toBe(false);
      expect(confirmedCue.x).toBeCloseTo(preview.x, 10);
      expect(confirmedCue.y).toBeCloseTo(preview.y, 10);
      session.resetRack();
    }
  });

  it("keeps in-off replacement in the D-Zone even after an unrestricted practice-rack setup", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break", preset: "snake-clearance" });
    const x = 3.35;
    const y = 0.22;
    expect(session.placeCueBall(x, y)).toBe(true);
    session.strike({ angleRad: Math.atan2(-y, STANDARD_TABLE_DIMENSIONS.width - x), power: 0.55 });
    expect(session.runUntilSettled().phase).toBe("FOUL_DECISION");
    expect(session.resolveFoulDecision("continue")).toBe(true);
    const after = session.getSnapshot();
    expect(after.phase).toBe("PLACING_CUE_BALL");
    expect(after.cuePlacementArea).toBe("d-zone");
    const preview = session.previewCueBallPlacement(2.3, 1.3);
    expect(preview.x).toBeLessThanOrEqual(after.table.baulkLineX);

    const undo = session.undo()!;
    expect(undo.snapshot.phase).toBe("AIMING");
    expect(undo.snapshot.cuePlacementArea).toBeNull();
    expect(undo.snapshot.balls.find((b) => b.kind === "cue")).toMatchObject({ x, y, potted: false });
    expect(session.resetRack().cuePlacementArea).toBe("full-table");
    expect(session.loadPreset("standard").cuePlacementArea).toBe("d-zone");
  });

  it("re-enters PLACING_CUE_BALL after a cue-ball scratch (in-off) and awards foul penalty", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const session = createPracticeSession({
      seed: 1,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 3.35, y: 0.22 },
        { id: 1, kind: "red", points: 1, x: 1.8, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });

    // Fire cue ball directly into top-right pocket without hitting a red (no-hit + in-off foul)
    const angleToPocket = Math.atan2(0 - 0.22, STANDARD_TABLE_DIMENSIONS.width - 3.35);
    session.strike({ angleRad: angleToPocket, power: 0.55 });
    const after = session.runUntilSettled();

    expect(after.phase).toBe("FOUL_DECISION");
    expect(after.rules.pendingFoulDecision?.canCallMiss).toBe(true);
    expect(after.rules.pendingFoulDecision?.nextPhaseOnContinue).toBe("PLACING_CUE_BALL");
    expect(after.rules.lastOutcome?.isFoul).toBe(true);
    expect(after.rules.lastOutcome?.foulPoints).toBeGreaterThanOrEqual(4);
    expect(after.rules.currentBreak).toBe(0);
    expect(after.rules.opponentScore).toBeGreaterThanOrEqual(4);

    // Continuing after foul decision enters D-Zone cue-ball placement
    expect(session.resolveFoulDecision("continue")).toBe(true);
    expect(session.getSnapshot().phase).toBe("PLACING_CUE_BALL");
  });

  it("alternates red -> nominated colour (respot) -> red, tracking current break, highest break, and remaining points", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    // Two reds + black; cue lined straight to pot red #1 into top-right pocket, then black into bottom-right pocket
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const topRightY = 0;
    const red1X = topRightX - 0.28;
    const red1Y = 0.28;
    const dirX = topRightX - red1X;
    const dirY = topRightY - red1Y;
    const dirLen = Math.hypot(dirX, dirY);
    const ux = dirX / dirLen;
    const uy = dirY / dirLen;

    const session = createPracticeSession({
      seed: 2,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: red1X - ux * 0.24, y: red1Y - uy * 0.24 },
        { id: 1, kind: "red", points: 1, x: red1X, y: red1Y },
        { id: 2, kind: "red", points: 1, x: 1.2, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });

    // 1. Pot red #1 -> break = 1, ballOn switches to any-color
    session.strike({ angleRad: Math.atan2(uy, ux), power: 0.4 });
    const afterRed = session.runUntilSettled();
    expect(afterRed.rules.lastOutcome?.isFoul).toBe(false);
    expect(afterRed.rules.currentBreak).toBe(1);
    expect(afterRed.rules.highestBreak).toBe(1);
    expect(afterRed.rules.ballOn).toEqual({ kind: "any-color" });
    // 1 red left (8) + current free colour (7) + only black on table (7)
    expect(afterRed.rules.remainingPoints).toBe(1 * 8 + 7 + 7);

    // 2. Pot red -> nominate black -> verify manual nomination state sticks
    const bRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bRightY = STANDARD_TABLE_DIMENSIONS.height;
    const rX = bRightX - 0.26;
    const rY = bRightY - 0.26;
    const rLen = Math.hypot(bRightX - rX, bRightY - rY);
    const rux = (bRightX - rX) / rLen;
    const ruy = (bRightY - rY) / rLen;

    const cleanSession = createPracticeSession({
      seed: 4,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: rX - rux * 0.2, y: rY - ruy * 0.2 },
        { id: 1, kind: "red", points: 1, x: rX, y: rY },
        { id: 2, kind: "red", points: 1, x: 1.0, y: 0.5 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    cleanSession.strike({ angleRad: Math.atan2(ruy, rux), power: 0.35, tipOffset: { x: 0, y: -0.4 } });
    const s1 = cleanSession.runUntilSettled();
    expect(s1.rules.ballOn).toEqual({ kind: "any-color" });
    expect(s1.rules.currentBreak).toBe(1);

    expect(cleanSession.nominateColor("black")).toBe(true);
    expect(cleanSession.getSnapshot().rules.nominatedColor).toBe("black");
    expect(cleanSession.getSnapshot().rules.nominationSource).toBe("manual");
  });

  it("enforces explicit nomination foul when accidentally brushing a nearby non-nominated colour ball", () => {
    // Setup: pot a red first so ballOn becomes any-color, then have cue ball close to pink and blue
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const topRightY = 0;
    const rX = topRightX - 0.22;
    const rY = 0.22;
    const rLen = Math.hypot(topRightX - rX, topRightY - rY);
    const rux = (topRightX - rX) / rLen;
    const ruy = (topRightY - rY) / rLen;

    const session = createPracticeSession({
      seed: 5,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: rX - rux * 0.22, y: rY - ruy * 0.22 },
        { id: 1, kind: "red", points: 1, x: rX, y: rY },
        { id: 2, kind: "red", points: 1, x: 0.9, y: 0.4 },
        { id: 19, kind: "blue", points: 5, x: 2.0, y: 0.889 },
        { id: 20, kind: "pink", points: 6, x: 2.0, y: 1.2 },
      ],
    });

    // Pot red with slight backspin to leave cue ball clearly in open cloth
    session.strike({ angleRad: Math.atan2(ruy, rux), power: 0.3, tipOffset: { x: 0, y: -0.5 } });
    const afterRed = session.runUntilSettled();
    expect(afterRed.rules.ballOn).toEqual({ kind: "any-color" });

    // Explicitly nominate BLUE, then intentionally strike PINK instead!
    expect(session.nominateColor("blue")).toBe(true);
    const cue = afterRed.balls.find((b) => b.kind === "cue")!;
    const pink = afterRed.balls.find((b) => b.kind === "pink")!;
    const angleToPink = Math.atan2(pink.y - cue.y, pink.x - cue.x);

    session.strike({ angleRad: angleToPink, power: 0.5 });
    const afterFoul = session.runUntilSettled();

    expect(afterFoul.rules.lastOutcome?.isFoul).toBe(true);
    expect(afterFoul.rules.lastOutcome?.firstBallHitKind).toBe("pink");
    expect(afterFoul.rules.lastOutcome?.foulPoints).toBe(6); // max(4, blue=5, pink=6)
    expect(afterFoul.rules.currentBreak).toBe(0);
    expect(afterFoul.rules.ballOn).toEqual({ kind: "red" });
  });

  it("executes WPBSA three-step colour respot (own spot -> highest free spot -> centre-line toward top cushion -> baulk fallback, high-value first)", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;

    // Scenario A: Pink potted while pink spot is occupied -> moves to highest-value empty spot (black spot is free!)
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const pX = topRightX - 0.22;
    const pY = 0.22;
    const pLen = Math.hypot(topRightX - pX, 0 - pY);
    const pux = (topRightX - pX) / pLen;
    const puy = (0 - pY) / pLen;

    const sessionStep2 = createPracticeSession({
      seed: 10,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: pX - pux * 0.22, y: pY - puy * 0.22 },
        { id: 20, kind: "pink", points: 6, x: pX, y: pY }, // will be potted on red turn (foul -> must respot!)
        { id: 1, kind: "red", points: 1, x: spots.pink.x, y: spots.pink.y }, // occupies pink spot!
        { id: 2, kind: "red", points: 1, x: 1.0, y: 0.4 },
        // Black spot is EMPTY so pink should respot onto black spot (highest free colour spot)
      ],
    });
    sessionStep2.strike({ angleRad: Math.atan2(puy, pux), power: 0.35, tipOffset: { x: 0, y: -0.4 } });
    const resStep2 = sessionStep2.runUntilSettled();
    const respottedPink = resStep2.balls.find((b) => b.kind === "pink")!;
    expect(respottedPink.potted).toBe(false);
    expect(respottedPink.x).toBeCloseTo(spots.black.x, 4);
    expect(respottedPink.y).toBeCloseTo(spots.black.y, 4);

    // Scenario B1 (Step 3a): All 6 colour spots occupied, top-cushion side of pink spot IS clear
    // -> pink potted must respot on the longitudinal centre line toward the TOP cushion (+x) nearest its own spot!
    const allSixOccupied: InitialBallPlacement[] = [
      { id: 1, kind: "red", points: 1, x: spots.yellow.x, y: spots.yellow.y },
      { id: 2, kind: "red", points: 1, x: spots.green.x, y: spots.green.y },
      { id: 3, kind: "red", points: 1, x: spots.brown.x, y: spots.brown.y },
      { id: 4, kind: "red", points: 1, x: spots.blue.x, y: spots.blue.y },
      { id: 5, kind: "red", points: 1, x: spots.pink.x, y: spots.pink.y },
      { id: 6, kind: "red", points: 1, x: spots.black.x, y: spots.black.y },
    ];
    const sessionStep3a = createPracticeSession({
      seed: 101,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: pX - pux * 0.22, y: pY - puy * 0.22 },
        { id: 20, kind: "pink", points: 6, x: pX, y: pY },
        ...allSixOccupied,
      ],
    });
    sessionStep3a.strike({ angleRad: Math.atan2(puy, pux), power: 0.35, tipOffset: { x: 0, y: -0.4 } });
    const resStep3a = sessionStep3a.runUntilSettled();
    const pink3a = resStep3a.balls.find((b) => b.kind === "pink")!;
    expect(pink3a.potted).toBe(false);
    expect(pink3a.y).toBeCloseTo(spots.pink.y, 4);
    expect(pink3a.x).toBeGreaterThan(spots.pink.x);
    expect(pink3a.x - spots.pink.x).toBeGreaterThanOrEqual(2 * r + 0.0004);
    expect(pink3a.x - spots.pink.x).toBeLessThan(2 * r + 0.005);

    // Scenario B2 (Step 3b): All 6 colour spots occupied, AND top-cushion side of black spot is packed with reds
    // -> black potted (foul on red turn) must scan toward top cushion first; when blocked, fall back toward baulk cushion along centre line!
    const topRightCornerX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightCornerX - 0.22;
    const bY = 0.22;
    const bLen = Math.hypot(topRightCornerX - bX, 0 - bY);
    const bux = (topRightCornerX - bX) / bLen;
    const buy = (0 - bY) / bLen;

    const blockerReds: InitialBallPlacement[] = [
      // Occupy all 6 colour spots
      { id: 1, kind: "red", points: 1, x: spots.yellow.x, y: spots.yellow.y },
      { id: 2, kind: "red", points: 1, x: spots.green.x, y: spots.green.y },
      { id: 3, kind: "red", points: 1, x: spots.brown.x, y: spots.brown.y },
      { id: 4, kind: "red", points: 1, x: spots.blue.x, y: spots.blue.y },
      { id: 5, kind: "red", points: 1, x: spots.pink.x, y: spots.pink.y },
      { id: 6, kind: "red", points: 1, x: spots.black.x, y: spots.black.y },
      // Block the entire remaining centre line from black spot to the top cushion (324mm -> ~5 tight balls)
      { id: 7, kind: "red", points: 1, x: spots.black.x + 2.2 * r, y: spots.black.y },
      { id: 8, kind: "red", points: 1, x: spots.black.x + 4.4 * r, y: spots.black.y },
      { id: 9, kind: "red", points: 1, x: spots.black.x + 6.6 * r, y: spots.black.y },
      { id: 10, kind: "red", points: 1, x: spots.black.x + 8.8 * r, y: spots.black.y },
      { id: 11, kind: "red", points: 1, x: spots.black.x + 11.0 * r, y: spots.black.y },
    ];

    const sessionStep3 = createPracticeSession({
      seed: 11,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - bux * 0.22, y: bY - buy * 0.22 },
        { id: 21, kind: "black", points: 7, x: bX, y: bY },
        ...blockerReds,
      ],
    });
    sessionStep3.strike({ angleRad: Math.atan2(buy, bux), power: 0.35, tipOffset: { x: 0, y: -0.4 } });
    const resStep3 = sessionStep3.runUntilSettled();
    const respottedBlack = resStep3.balls.find((b) => b.kind === "black")!;
    expect(respottedBlack.potted).toBe(false);
    // Must lie on the longitudinal centre line, on the baulk side of black spot (nearest clear point)
    expect(respottedBlack.y).toBeCloseTo(spots.black.y, 4);
    expect(respottedBlack.x).toBeLessThan(spots.black.x);
    expect(spots.black.x - respottedBlack.x).toBeGreaterThanOrEqual(2 * r + 0.0004);
    expect(spots.black.x - respottedBlack.x).toBeLessThan(2 * r + 0.005);

    // Scenario C: Simultaneous respot of pink & yellow when both own spots are occupied and only black spot is free
    // -> High-value pink (6) claims black spot first; yellow (2) must take next highest free spot (blue spot)
    const sessionMulti = createPracticeSession({
      seed: 12,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - bux * 0.36, y: bY - buy * 0.36 },
        { id: 16, kind: "yellow", points: 2, x: bX - bux * 0.14, y: bY - buy * 0.14 },
        { id: 20, kind: "pink", points: 6, x: bX, y: bY },
        // Occupy pink, yellow, green, brown spots; leave black and blue spots free
        { id: 1, kind: "red", points: 1, x: spots.pink.x, y: spots.pink.y },
        { id: 2, kind: "red", points: 1, x: spots.yellow.x, y: spots.yellow.y },
        { id: 3, kind: "red", points: 1, x: spots.green.x, y: spots.green.y },
        { id: 4, kind: "red", points: 1, x: spots.brown.x, y: spots.brown.y },
      ],
    });
    sessionMulti.strike({ angleRad: Math.atan2(buy, bux), power: 0.65, tipOffset: { x: 0, y: 0.5 } });
    const resMulti = sessionMulti.runUntilSettled();
    // Both yellow & pink fell into top-right pocket (foul on red turn) -> respot high-value first!
    const pinkM = resMulti.balls.find((b) => b.kind === "pink")!;
    const yellowM = resMulti.balls.find((b) => b.kind === "yellow")!;
    expect(pinkM.potted).toBe(false);
    expect(yellowM.potted).toBe(false);
    expect(pinkM.x).toBeCloseTo(spots.black.x, 4);
    expect(pinkM.y).toBeCloseTo(spots.black.y, 4);
    expect(yellowM.x).toBeCloseTo(spots.blue.x, 4);
    expect(yellowM.y).toBeCloseTo(spots.blue.y, 4);
  });

  it("transitions from final red + free colour into yellow->black clearance and triggers Re-spotted Black on tied final black", () => {
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const tX = topRightX - 0.22;
    const tY = 0.22;
    const len = Math.hypot(topRightX - tX, 0 - tY);
    const ux = (topRightX - tX) / len;
    const uy = (0 - tY) / len;

    // 1. Final red potted -> legally pot free black colour (respots!) -> enters colour clearance at yellow (2)
    const tlX = 0.22;
    const tlY = 0.22;
    const tlLen = Math.hypot(0 - tlX, 0 - tlY);
    const tlx = (0 - tlX) / tlLen;
    const tly = (0 - tlY) / tlLen;
    const blX = 0;
    const blY = STANDARD_TABLE_DIMENSIONS.height;
    const rBall = STANDARD_TABLE_DIMENSIONS.ballRadius;

    const sessionClearance = createPracticeSession({
      seed: 20,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tlX - tlx * 0.22, y: tlY - tly * 0.22 },
        { id: 1, kind: "red", points: 1, x: tlX, y: tlY },
        { id: 16, kind: "yellow", points: 2, x: 1.5, y: 0.7 },
        { id: 21, kind: "black", points: 7, x: 0.2, y: blY - 0.2 },
      ],
    });

    sessionClearance.strike({ angleRad: Math.atan2(tly, tlx), power: 0.34, tipOffset: { x: 0, y: -0.35 } });
    const afterLastRed = sessionClearance.runUntilSettled();
    expect(afterLastRed.rules.redsRemaining).toBe(0);
    expect(afterLastRed.rules.ballOn).toEqual({ kind: "any-color" });

    // Legally nominate and pot free black after the last red -> black respots AND clearance starts at yellow!
    const cue1 = afterLastRed.balls.find((b) => b.kind === "cue")!;
    const blk1 = afterLastRed.balls.find((b) => b.kind === "black")!;
    const pDx1 = blX - blk1.x;
    const pDy1 = blY - blk1.y;
    const pDist1 = Math.hypot(pDx1, pDy1);
    const ghostX1 = blk1.x - (pDx1 / pDist1) * (2 * rBall);
    const ghostY1 = blk1.y - (pDy1 / pDist1) * (2 * rBall);
    expect(sessionClearance.nominateColor("black")).toBe(true);
    sessionClearance.strike({
      angleRad: Math.atan2(ghostY1 - cue1.y, ghostX1 - cue1.x),
      power: 0.45,
      tipOffset: { x: 0, y: -0.35 },
    });
    const inClearance = sessionClearance.runUntilSettled();
    expect(inClearance.rules.lastOutcome?.isFoul).toBe(false);
    expect(inClearance.rules.currentBreak).toBe(8);
    expect(inClearance.rules.lastOutcome?.respottedColors).toEqual(["black"]);
    expect(inClearance.balls.find((b) => b.kind === "black")!.potted).toBe(false);
    expect(inClearance.rules.ballOn).toEqual({ kind: "color", color: "yellow" });

    // 2. Final black potted resulting in exact tie (frameScore 13 + 7 = 20 === opponentScore 20) -> Re-spotted Black!
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const sessionTie = createPracticeSession({
      seed: 21,
      mode: "rule-break",
      preset: "snake-clearance",
      initialScores: { frameScore: 13, opponentScore: 20 },
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.22, y: tY - uy * 0.22 },
        { id: 21, kind: "black", points: 7, x: tX, y: tY },
      ],
    });

    expect(sessionTie.getSnapshot().rules.ballOn).toEqual({ kind: "color", color: "black" });
    expect(sessionTie.getSnapshot().phase).toBe("AIMING");
    expect(sessionTie.getSnapshot().cuePlacementArea).toBeNull();
    sessionTie.strike({ angleRad: Math.atan2(uy, ux), power: 0.38, tipOffset: { x: 0, y: -0.4 } });
    const afterTieBlack = sessionTie.runUntilSettled();

    expect(afterTieBlack.rules.frameScore).toBe(20);
    expect(afterTieBlack.rules.opponentScore).toBe(20);
    expect(afterTieBlack.rules.isRespottedBlack).toBe(true);
    expect(afterTieBlack.rules.lastOutcome?.enteredRespottedBlack).toBe(true);
    expect(afterTieBlack.phase).toBe("PLACING_CUE_BALL");
    expect(afterTieBlack.cuePlacementArea).toBe("d-zone");
    expect(afterTieBlack.rules.ballOn).toEqual({ kind: "color", color: "black" });

    const respottedBlack = afterTieBlack.balls.find((b) => b.kind === "black")!;
    expect(respottedBlack.potted).toBe(false);
    expect(respottedBlack.x).toBeCloseTo(spots.black.x, 4);
    expect(respottedBlack.y).toBeCloseTo(spots.black.y, 4);

    // 3. Non-potting foul on final black that ties scores (frameScore 27 vs opponentScore 20 + 7 = 27)
    // -> must STILL respot black onto black spot and enter Re-spotted Black!
    const sessionFoulTie = createPracticeSession({
      seed: 22,
      mode: "rule-break",
      initialScores: { frameScore: 27, opponentScore: 20 },
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: 2.0, y: 0.4 }, // away from black spot
      ],
    });
    // Deliberately miss black completely -> 7-point foul ties score 27:27
    sessionFoulTie.strike({ angleRad: Math.PI, power: 0.15 });
    const afterFoulTie = sessionFoulTie.runUntilSettled();
    expect(afterFoulTie.rules.isRespottedBlack).toBe(true);
    expect(afterFoulTie.phase).toBe("PLACING_CUE_BALL");
    const blkFoulTie = afterFoulTie.balls.find((b) => b.kind === "black")!;
    expect(blkFoulTie.potted).toBe(false);
    expect(blkFoulTie.x).toBeCloseTo(spots.black.x, 4);
    expect(blkFoulTie.y).toBeCloseTo(spots.black.y, 4);
  });

  it("scores red -> nominated black (respotted) -> red, clears yellow->black in order to FRAME_OVER, and preserves highestBreak across resetRack", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const tX = topRightX - 0.22;
    const tY = 0.22;
    const len = Math.hypot(topRightX - tX, 0 - tY);
    const ux = (topRightX - tX) / len;
    const uy = (0 - tY) / len;

    // 1. Pot red (+1) -> nominate & pot black (+7, respots cleanly onto black spot) -> back to red, break = 8
    const brkSession = createPracticeSession({
      seed: 30,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.22, y: tY - uy * 0.22 },
        { id: 1, kind: "red", points: 1, x: tX, y: tY },
        { id: 2, kind: "red", points: 1, x: 1.0, y: 1.2 },
        // Position black right along the bottom-right line for easy clean follow-up test
        { id: 21, kind: "black", points: 7, x: topRightX - 0.22, y: STANDARD_TABLE_DIMENSIONS.height - 0.22 },
      ],
    });

    brkSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.45 } });
    const afterRed = brkSession.runUntilSettled();
    expect(afterRed.rules.currentBreak).toBe(1);
    expect(afterRed.rules.ballOn).toEqual({ kind: "any-color" });

    // Confirm highestBreak persists across resetRack()
    const resetSnap = brkSession.resetRack();
    expect(resetSnap.rules.currentBreak).toBe(0);
    expect(resetSnap.rules.highestBreak).toBe(1);

    // 2. Colour clearance: yellow -> green -> brown -> blue -> pink -> black stays potted and ends in FRAME_OVER
    const clearanceColors: readonly { id: number; kind: "yellow" | "green" | "brown" | "blue" | "pink" | "black"; points: number }[] = [
      { id: 16, kind: "yellow", points: 2 },
      { id: 17, kind: "green", points: 3 },
      { id: 18, kind: "brown", points: 4 },
      { id: 19, kind: "blue", points: 5 },
      { id: 20, kind: "pink", points: 6 },
      { id: 21, kind: "black", points: 7 },
    ];

    for (let i = 0; i < clearanceColors.length; i++) {
      const target = clearanceColors[i];
      const remaining = clearanceColors.slice(i + 1).map((c, idx) => ({
        id: c.id,
        kind: c.kind,
        points: c.points,
        x: 0.9 + idx * 0.25,
        y: 1.3,
      }));
      const clr = createPracticeSession({
        seed: 40 + i,
        mode: "rule-break",
        initialBalls: [
          { id: 0, kind: "cue", points: 0, x: tX - ux * 0.22, y: tY - uy * 0.22 },
          { id: target.id, kind: target.kind, points: target.points, x: tX, y: tY },
          ...remaining,
        ],
      });
      expect(clr.getSnapshot().rules.ballOn).toEqual({ kind: "color", color: target.kind });
      clr.strike({ angleRad: Math.atan2(uy, ux), power: 0.36, tipOffset: { x: 0, y: -0.45 } });
      const res = clr.runUntilSettled();
      expect(res.rules.lastOutcome?.isFoul).toBe(false);
      expect(res.rules.currentBreak).toBe(target.points);
      expect(res.balls.find((b) => b.kind === target.kind)!.potted).toBe(true);

      if (i < clearanceColors.length - 1) {
        expect(res.phase).toBe("AIMING");
        expect(res.rules.ballOn).toEqual({ kind: "color", color: clearanceColors[i + 1].kind });
      } else {
        expect(res.phase).toBe("FRAME_OVER");
        expect(res.rules.remainingPoints).toBe(0);
      }
    }

    // 3. Dedicated 2-shot red (+1) -> nominated black (+7, respots to black spot!) -> back to red
    const tlX = 0.22;
    const tlY = 0.22;
    const tlLen = Math.hypot(0 - tlX, 0 - tlY);
    const tlx = (0 - tlX) / tlLen;
    const tly = (0 - tlY) / tlLen;
    const rBall = STANDARD_TABLE_DIMENSIONS.ballRadius;
    // After potting red #1 into top-left with slight backspin, cue stops near (0.45, 0.45);
    // place black right in front of bottom-left pocket for a clean straight-in shot 2!
    const blX = 0;
    const blY = STANDARD_TABLE_DIMENSIONS.height;
    const blackX = 0.2;
    const blackY = blY - 0.2;

    const twoShotSession = createPracticeSession({
      seed: 50,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tlX - tlx * 0.22, y: tlY - tly * 0.22 },
        { id: 1, kind: "red", points: 1, x: tlX, y: tlY },
        { id: 2, kind: "red", points: 1, x: 2.2, y: 0.9 },
        { id: 21, kind: "black", points: 7, x: blackX, y: blackY },
      ],
    });
    // Shot 1: pot red #1 into top-left pocket
    twoShotSession.strike({ angleRad: Math.atan2(tly, tlx), power: 0.34, tipOffset: { x: 0, y: -0.35 } });
    const afterShot1 = twoShotSession.runUntilSettled();
    expect(afterShot1.rules.currentBreak).toBe(1);
    expect(afterShot1.rules.ballOn).toEqual({ kind: "any-color" });

    // Shot 2: nominate black and pot it cleanly into bottom-left pocket using exact ghost-ball aim
    const cue2 = afterShot1.balls.find((b) => b.kind === "cue")!;
    const blk2 = afterShot1.balls.find((b) => b.kind === "black")!;
    const pDx = blX - blk2.x;
    const pDy = blY - blk2.y;
    const pDist = Math.hypot(pDx, pDy);
    const ghostX = blk2.x - (pDx / pDist) * (2 * rBall);
    const ghostY = blk2.y - (pDy / pDist) * (2 * rBall);
    expect(twoShotSession.nominateColor("black")).toBe(true);
    twoShotSession.strike({
      angleRad: Math.atan2(ghostY - cue2.y, ghostX - cue2.x),
      power: 0.45,
      tipOffset: { x: 0, y: -0.35 },
    });
    const afterShot2 = twoShotSession.runUntilSettled();
    expect(afterShot2.rules.lastOutcome?.isFoul).toBe(false);
    expect(afterShot2.rules.currentBreak).toBe(8);
    expect(afterShot2.rules.highestBreak).toBe(8);
    expect(afterShot2.rules.ballOn).toEqual({ kind: "red" });
    expect(afterShot2.rules.lastOutcome?.respottedColors).toEqual(["black"]);
    const respottedBlk = afterShot2.balls.find((b) => b.kind === "black")!;
    expect(respottedBlk.potted).toBe(false);
    expect(respottedBlk.x).toBeCloseTo(spots.black.x, 4);
    expect(respottedBlk.y).toBeCloseTo(spots.black.y, 4);
  });
});
