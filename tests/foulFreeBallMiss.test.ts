import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { createPracticeSession } from "../src/core/practiceSession";

describe("T5 Compound fouls, Free Ball swept-capsule detection, and Miss rollback", () => {
  it("reports compound foul reasons, scores max(4, target, all involved balls), resets break, respots colours, and never respots reds", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const tX = topRightX - 0.22;
    const tY = 0.22;
    const len = Math.hypot(topRightX - tX, 0 - tY);
    const ux = (topRightX - tX) / len;
    const uy = (0 - tY) / len;

    // First pot red #1 legally to build a non-zero break (currentBreak = 1), then on the unnominated
    // any-color turn strike red #2 first and plant black #21 into top-left pocket -> must report BOTH
    // reasons, award 7-point penalty, reset break from 1 -> 0, and respot black.
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const anyColorBreakSession = createPracticeSession({
      seed: 104,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.42, y: tY - uy * 0.42 },
        { id: 1, kind: "red", points: 1, x: tX - ux * 0.22, y: tY - uy * 0.22 },
        { id: 2, kind: "red", points: 1, x: 0.28, y: 0.28 },
        { id: 21, kind: "black", points: 7, x: 0.16, y: 0.16 },
      ],
    });
    anyColorBreakSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.35 } });
    const afterRedPot = anyColorBreakSession.runUntilSettled();
    expect(afterRedPot.rules.currentBreak).toBe(1);
    expect(afterRedPot.rules.ballOn).toEqual({ kind: "any-color" });

    const cueNow = afterRedPot.balls.find((b) => b.kind === "cue")!;
    const red2 = afterRedPot.balls.find((b) => b.id === 2)!;
    const blk21 = afterRedPot.balls.find((b) => b.id === 21)!;
    const plantDx = blk21.x - red2.x;
    const plantDy = blk21.y - red2.y;
    const plantDist = Math.hypot(plantDx, plantDy);
    const redGhostX = red2.x - (plantDx / plantDist) * (2 * r);
    const redGhostY = red2.y - (plantDy / plantDist) * (2 * r);
    anyColorBreakSession.strike({
      angleRad: Math.atan2(redGhostY - cueNow.y, redGhostX - cueNow.x),
      power: 0.65,
    });
    const afterAnyColorCompound = anyColorBreakSession.runUntilSettled();
    expect(afterAnyColorCompound.rules.lastOutcome?.isFoul).toBe(true);
    expect(afterAnyColorCompound.rules.lastOutcome?.foulPoints).toBe(7);
    expect(afterAnyColorCompound.rules.lastOutcome?.foulReasons.length).toBeGreaterThanOrEqual(2);
    expect(afterAnyColorCompound.rules.currentBreak).toBe(0);
    expect(afterAnyColorCompound.balls.find((b) => b.id === 21)!.potted).toBe(false);

    // On a red turn, cue ball strikes black first, pots black AND follows into top-right pocket (in-off)
    const session = createPracticeSession({
      seed: 101,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.24, y: tY - uy * 0.24 },
        { id: 21, kind: "black", points: 7, x: tX, y: tY },
        { id: 1, kind: "red", points: 1, x: 1.2, y: 0.9 },
      ],
    });

    session.strike({ angleRad: Math.atan2(uy, ux), power: 0.65, tipOffset: { x: 0, y: 0.8 } });
    const after = session.runUntilSettled();

    expect(after.rules.lastOutcome?.isFoul).toBe(true);
    expect(after.rules.lastOutcome?.foulPoints).toBe(7); // max(4, black=7)
    expect(after.rules.lastOutcome?.foulReasons.length).toBeGreaterThanOrEqual(2);
    expect(after.rules.currentBreak).toBe(0);
    expect(after.rules.opponentScore).toBe(7);
    // Black must be respotted onto black spot
    const blk = after.balls.find((b) => b.kind === "black")!;
    expect(blk.potted).toBe(false);
    expect(blk.x).toBeCloseTo(spots.black.x, 4);
    expect(blk.y).toBeCloseTo(spots.black.y, 4);

    // Confirm reds potted on a foul are NEVER respotted (e.g., red turn, cue pots red and goes in-off)
    const inOffRedSession = createPracticeSession({
      seed: 102,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: tX - ux * 0.24, y: tY - uy * 0.24 },
        { id: 1, kind: "red", points: 1, x: tX, y: tY },
        { id: 2, kind: "red", points: 1, x: 1.4, y: 0.9 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    inOffRedSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.65, tipOffset: { x: 0, y: 0.8 } });
    const afterInOffRed = inOffRedSession.runUntilSettled();
    expect(afterInOffRed.rules.lastOutcome?.isFoul).toBe(true);
    expect(afterInOffRed.rules.lastOutcome?.foulPoints).toBe(4);
    expect(afterInOffRed.balls.find((b) => b.id === 1)!.potted).toBe(true);
    expect(afterInOffRed.phase).toBe("PLACING_CUE_BALL"); // hit red legally first -> no Miss, no Free Ball (cue potted)
  });

  it("detects Free Ball via swept-capsule geometry: full view -> false, partial single-edge clip -> true, one clear among multiple targets -> false", () => {
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;

    // Helper: set up a foul (aim straight left into baulk cushion so cue rebounds gently back near start without hitting balls)
    // Wait: even cleaner — shoot cue ball gently straight left (0.015 power -> stops 3cm left) so we control exact final cue position!
    const triggerNoHitFoul = (
      balls: { id: number; kind: "cue" | "red" | "yellow" | "blue" | "pink" | "black"; points: number; x: number; y: number }[],
    ) => {
      const s = createPracticeSession({
        seed: 200,
        mode: "rule-break",
        initialBalls: balls,
      });
      // Tiny vertical nudge (1% power) misses all balls and settles ~5cm away, triggering a clean no-hit foul with cue on table
      s.strike({ angleRad: Math.PI, power: 0.01 });
      return s.runUntilSettled();
    };

    // Case 1: Single red fully visible on both extreme edges -> NOT snookered -> canTakeFreeBall === false
    const clearSnap = triggerNoHitFoul([
      { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red", points: 1, x: 2.0, y: 0.889 },
      { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.4 }, // far away from line of sight
    ]);
    expect(clearSnap.phase).toBe("FOUL_DECISION");
    expect(clearSnap.rules.pendingFoulDecision?.canCallMiss).toBe(true);
    expect(clearSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(false);

    // Case 2: Only ONE extreme thin edge of the single red is clipped by blue (centre line C->T is still open!)
    // Cue settles near x=0.95, y=0.889; red is at (2.0, 0.889).
    // Halfway at x=1.475, the upper extreme grazing ray passes at y ≈ 0.889 - R;
    // placing blue at y = 0.889 - 2.3*R leaves centre ray (dist 2.3R > 2R) open, while clipping the upper edge capsule (dist 1.3R < 2R)!
    const partialEdgeSnap = triggerNoHitFoul([
      { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red", points: 1, x: 2.0, y: 0.889 },
      { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.889 - 2.3 * r },
    ]);
    expect(partialEdgeSnap.phase).toBe("FOUL_DECISION");
    expect(partialEdgeSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(true);
    expect(partialEdgeSnap.rules.pendingFoulDecision?.eligibleFreeBallIds).toContain(19);

    // Case 3: Multiple target reds on table — red #1 is snookered, but red #2 is completely clear -> NOT snookered!
    const multiTargetSnap = triggerNoHitFoul([
      { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red", points: 1, x: 2.0, y: 0.889 },
      { id: 2, kind: "red", points: 1, x: 2.0, y: 1.4 }, // completely unobstructed!
      { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.889 - 2.3 * r },
    ]);
    expect(multiTargetSnap.phase).toBe("FOUL_DECISION");
    expect(multiTargetSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(false);

    // Case 4: Obstacle sits beside a very close target red (dist = 2.02R): clear of target (2.13R),
    // clear of straight Ghost Ball target - 2R*u (2.26R), and clear of both grazing edges (2.02R),
    // yet closer than 2R (1.95R) to the trailing [gCenter, target] segment -> MUST NOT be snookered!
    const cueFinalX = clearSnap.balls.find((b) => b.kind === "cue")!.x;
    const closeTargetX = cueFinalX - 2.02 * r;
    const closeSideSnap = triggerNoHitFoul([
      { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
      { id: 1, kind: "red", points: 1, x: closeTargetX, y: 0.889 },
      { id: 19, kind: "blue", points: 5, x: closeTargetX + 0.85 * r, y: 0.889 + 1.95 * r },
    ]);
    expect(closeSideSnap.phase).toBe("FOUL_DECISION");
    expect(closeSideSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(false);
  });

  it("locks striking after enabling Free Ball until explicit non-target nomination, scores potted Free Ball as Ball On value, respots it, and switches to any-color", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightX - 0.24;
    const bY = 0.24;
    const bLen = Math.hypot(topRightX - bX, 0 - bY);
    const bux = (topRightX - bX) / bLen;
    const buy = (0 - bY) / bLen;

    // Put cue right behind black (which is lined up for top-right pocket), while the only red is completely snookered behind blue!
    const cueStartX = bX - bux * 0.28;
    const cueStartY = bY - buy * 0.28;
    const redX = 1.0;
    const redY = 1.25;
    const midBlueX = (cueStartX - 0.04 + redX) * 0.5;
    const midBlueY = (cueStartY + redY) * 0.5;

    const fbSession = createPracticeSession({
      seed: 301,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: cueStartX + 0.04, y: cueStartY },
        { id: 21, kind: "black", points: 7, x: bX, y: bY },
        { id: 19, kind: "blue", points: 5, x: midBlueX, y: midBlueY },
        { id: 1, kind: "red", points: 1, x: redX, y: redY },
      ],
    });

    // Trigger no-hit foul by nudging slightly left -> cue stops near cueStartX, snookered from red by blue
    fbSession.strike({ angleRad: Math.PI, power: 0.01 });
    const foulSnap = fbSession.runUntilSettled();
    expect(foulSnap.phase).toBe("FOUL_DECISION");
    expect(foulSnap.rules.pendingFoulDecision?.canTakeFreeBall).toBe(true);

    // Enable Free Ball
    expect(fbSession.resolveFoulDecision("free-ball")).toBe(true);
    const fbReady = fbSession.getSnapshot();
    expect(fbReady.phase).toBe("AIMING");
    expect(fbReady.rules.isFreeBallActive).toBe(true);
    expect(fbReady.rules.freeBallBallId).toBeNull();

    // Striking BEFORE nominating a Free Ball MUST be rejected!
    const shotsBefore = fbReady.shotCount;
    fbSession.strike({ angleRad: 0, power: 0.3 });
    expect(fbSession.getSnapshot().phase).toBe("AIMING");
    expect(fbSession.getSnapshot().shotCount).toBe(shotsBefore);

    // Nominating a legal Ball On (red #1) as Free Ball MUST be rejected!
    expect(fbSession.nominateFreeBall(1)).toBe(false);

    // Nominate black (#21) as Free Ball -> succeeds and unlocks striking!
    expect(fbSession.nominateFreeBall(21)).toBe(true);
    expect(fbSession.getSnapshot().rules.freeBallBallId).toBe(21);

    // Pot black into top-right pocket using exact ghost-ball aim
    const curCue = fbSession.getSnapshot().balls.find((b) => b.kind === "cue")!;
    const curBlk = fbSession.getSnapshot().balls.find((b) => b.kind === "black")!;
    const pDx = topRightX - curBlk.x;
    const pDy = 0 - curBlk.y;
    const pDist = Math.hypot(pDx, pDy);
    const ghostX = curBlk.x - (pDx / pDist) * (2 * r);
    const ghostY = curBlk.y - (pDy / pDist) * (2 * r);

    fbSession.strike({
      angleRad: Math.atan2(ghostY - curCue.y, ghostX - curCue.x),
      power: 0.4,
      tipOffset: { x: 0, y: -0.35 },
    });
    const afterFbPot = fbSession.runUntilSettled();

    expect(afterFbPot.rules.lastOutcome?.isFoul).toBe(false);
    // Free Ball on a Red turn scores 1 point (NOT 7!), respots black, and advances to any-color!
    expect(afterFbPot.rules.lastOutcome?.pointsScored).toBe(1);
    expect(afterFbPot.rules.currentBreak).toBe(1);
    expect(afterFbPot.rules.frameScore).toBe(1);
    expect(afterFbPot.rules.isFreeBallActive).toBe(false);
    expect(afterFbPot.rules.ballOn).toEqual({ kind: "any-color" });

    const respottedBlack = afterFbPot.balls.find((b) => b.kind === "black")!;
    expect(respottedBlack.potted).toBe(false);
    expect(respottedBlack.x).toBeCloseTo(spots.black.x, 4);
    expect(respottedBlack.y).toBeCloseTo(spots.black.y, 4);
  });

  it("rolls back all ball positions and rule state accurately when calling Miss after failing to hit Ball On", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const session = createPracticeSession({
      seed: 400,
      mode: "rule-break",
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.8, y: 0.4 },
        { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });

    const before = session.getSnapshot();
    // Strike into blue at a slight angle (wrong ball on a red turn!), scattering cue and blue far across the table
    session.strike({ angleRad: 0.03, power: 0.45 });
    const afterFoul = session.runUntilSettled();

    expect(afterFoul.phase).toBe("FOUL_DECISION");
    expect(afterFoul.rules.pendingFoulDecision?.canCallMiss).toBe(true);
    expect(afterFoul.rules.opponentScore).toBe(5); // blue=5 foul penalty
    // Confirm balls actually moved far from their pre-shot coordinates
    const movedBlue = afterFoul.balls.find((b) => b.id === 19)!;
    expect(Math.hypot(movedBlue.x - 1.5, movedBlue.y - 0.889)).toBeGreaterThan(0.5);

    // Call Miss -> all balls snap back to exact pre-shot coordinates & AIMING phase (foul penalty stays on opponentScore)
    expect(session.resolveFoulDecision("miss")).toBe(true);
    const afterMiss = session.getSnapshot();

    expect(afterMiss.phase).toBe("AIMING");
    expect(afterMiss.rules.pendingFoulDecision).toBeNull();
    expect(afterMiss.rules.ballOn).toEqual(before.rules.ballOn);
    expect(afterMiss.rules.opponentScore).toBe(5);
    expect(afterMiss.rules.currentBreak).toBe(0);

    for (const preBall of before.balls) {
      const restored = afterMiss.balls.find((b) => b.id === preBall.id)!;
      expect(restored.potted).toBe(preBall.potted);
      expect(restored.x).toBeCloseTo(preBall.x, 8);
      expect(restored.y).toBeCloseTo(preBall.y, 8);
      expect(restored.vx).toBe(0);
      expect(restored.vy).toBe(0);
    }
  });
});
