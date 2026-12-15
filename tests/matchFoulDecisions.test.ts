import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { createMatchSession } from "../src/core/matchSession";

describe("L2 MatchSession: WPBSA opponent foul decisions (take-turn, play-again, Miss with snookers guard, Free Ball)", () => {
  it("transfers decision to opponent on foul, supports take-turn and play-again (including in-off D-Zone placement)", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const rX = topRightX - 0.24;
    const rY = 0.24;
    const dx = topRightX - rX;
    const dy = 0 - rY;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;

    // Scenario A: P1 hits red legally then goes in-off (scratch).
    // Even though canCallMiss=false and canTakeFreeBall=false, opponent (P2) gets FOUL_DECISION: take-turn vs play-again!
    const scratchSession = createMatchSession({
      seed: 9101,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: rX - ux * 0.22, y: rY - uy * 0.22 },
        { id: 1, kind: "red", points: 1, x: rX, y: rY },
        { id: 2, kind: "red", points: 1, x: 1.5, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    scratchSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.65, tipOffset: { x: 0, y: 0.8 } });
    const afterScratch = scratchSession.runUntilSettled();
    expect(afterScratch.phase).toBe("FOUL_DECISION");
    expect(afterScratch.match.players[1].frameScore).toBe(4);
    expect(afterScratch.match.players[0].frameFoulPointsConceded).toBe(4);
    expect(afterScratch.match.pendingFoulDecision?.offenderSeat).toBe(0);
    expect(afterScratch.match.pendingFoulDecision?.decisionSeat).toBe(1);
    expect(afterScratch.match.pendingFoulDecision?.canCallMiss).toBe(false);
    expect(afterScratch.match.pendingFoulDecision?.canTakeFreeBall).toBe(false);
    expect(afterScratch.match.pendingFoulDecision?.nextPhaseOnContinue).toBe("PLACING_CUE_BALL");

    // P2 chooses "play-again" -> offender (P1, seat 0) MUST place cue ball in D-Zone and shoot again!
    expect(scratchSession.resolveFoulDecision("play-again")).toBe(true);
    const playAgainSnap = scratchSession.getSnapshot();
    expect(playAgainSnap.phase).toBe("PLACING_CUE_BALL");
    expect(playAgainSnap.match.activeSeat).toBe(0);
    expect(playAgainSnap.match.isFreeBallActive).toBe(false);

    // Scenario A2: Scratch + "take-turn" -> opponent (P2, seat 1) enters PLACING_CUE_BALL in D-Zone!
    const scratchTakeSession = createMatchSession({
      seed: 9101,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: rX - ux * 0.22, y: rY - uy * 0.22 },
        { id: 1, kind: "red", points: 1, x: rX, y: rY },
        { id: 2, kind: "red", points: 1, x: 1.5, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    scratchTakeSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.65, tipOffset: { x: 0, y: 0.8 } });
    scratchTakeSession.runUntilSettled();
    expect(scratchTakeSession.resolveFoulDecision("take-turn")).toBe(true);
    expect(scratchTakeSession.getSnapshot().phase).toBe("PLACING_CUE_BALL");
    expect(scratchTakeSession.getSnapshot().match.activeSeat).toBe(1);

    // Scenario B: P1 hits wrong ball (blue=5) -> P2 chooses "take-turn" -> P2 takes over in AIMING
    const takeSession = createMatchSession({
      seed: 9102,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.8, y: 0.4 },
        { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.889 },
      ],
    });
    takeSession.strike({ angleRad: 0.03, power: 0.4 });
    const afterWrongHit = takeSession.runUntilSettled();
    expect(afterWrongHit.phase).toBe("FOUL_DECISION");
    expect(afterWrongHit.match.players[1].frameScore).toBe(5);
    expect(afterWrongHit.match.pendingFoulDecision?.decisionSeat).toBe(1);
    expect(takeSession.resolveFoulDecision("take-turn")).toBe(true);
    expect(takeSession.getSnapshot().phase).toBe("AIMING");
    expect(takeSession.getSnapshot().match.activeSeat).toBe(1);
  });

  it("supports consecutive Miss rollbacks back to offender while accumulating penalties, and disables Miss once snookers are required", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    // 1. Consecutive Miss when NOT snookers required
    const session = createMatchSession({
      seed: 9103,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 1, kind: "red", points: 1, x: 2.8, y: 0.4 },
        { id: 19, kind: "blue", points: 5, x: 1.5, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    const before = session.getSnapshot();

    // First miss: P1 hits blue (5 pts to P2) -> P2 calls Miss -> rolls back to P1
    session.strike({ angleRad: 0.03, power: 0.42 });
    const foul1 = session.runUntilSettled();
    expect(foul1.phase).toBe("FOUL_DECISION");
    expect(foul1.match.pendingFoulDecision?.canCallMiss).toBe(true);
    expect(foul1.match.players[1].frameScore).toBe(5);
    expect(session.resolveFoulDecision("miss")).toBe(true);

    const afterMiss1 = session.getSnapshot();
    expect(afterMiss1.phase).toBe("AIMING");
    expect(afterMiss1.match.activeSeat).toBe(0); // offender P1 must retry!
    expect(afterMiss1.match.players[1].frameScore).toBe(5);
    for (const pre of before.balls) {
      const cur = afterMiss1.balls.find((b) => b.id === pre.id)!;
      expect(cur.x).toBeCloseTo(pre.x, 8);
      expect(cur.y).toBeCloseTo(pre.y, 8);
      expect(cur.potted).toBe(pre.potted);
    }

    // Second consecutive miss: P1 hits blue again (+5 -> P2 now has 10) -> P2 calls Miss again!
    session.strike({ angleRad: 0.03, power: 0.42 });
    const foul2 = session.runUntilSettled();
    expect(foul2.phase).toBe("FOUL_DECISION");
    expect(foul2.match.players[1].frameScore).toBe(10);
    expect(foul2.match.pendingFoulDecision?.canCallMiss).toBe(true);
    expect(session.resolveFoulDecision("miss")).toBe(true);
    const afterMiss2 = session.getSnapshot();
    expect(afterMiss2.match.activeSeat).toBe(0);
    expect(afterMiss2.match.players[1].frameScore).toBe(10);
    for (const pre of before.balls) {
      const cur = afterMiss2.balls.find((b) => b.id === pre.id)!;
      expect(cur.x).toBeCloseTo(pre.x, 8);
      expect(cur.y).toBeCloseTo(pre.y, 8);
      expect(cur.potted).toBe(pre.potted);
    }

    // 2. Foul penalty pushing score across Snookers Required threshold (not snookered before -> snookered after) MUST disable Miss!
    // Pink (6) + Black (7) => remaining = 13. Scores 22 : 10 => diff = 12 <= 13 (NOT snookers required before shot).
    // P2 misses pink (+6 to P1 => 28 : 10 => diff = 18 > 13 => snookers required AFTER foul -> canCallMiss MUST be false!).
    const crossingSnookersSession = createMatchSession({
      seed: 9108,
      openingChoice: 1,
      initialScores: [22, 10],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 20, kind: "pink", points: 6, x: spots.pink.x, y: spots.pink.y },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    expect(crossingSnookersSession.getSnapshot().match.snookers.isRequired).toBe(false);
    crossingSnookersSession.strike({ angleRad: Math.PI, power: 0.1 });
    const afterCross = crossingSnookersSession.runUntilSettled();
    expect(afterCross.match.snookers.isRequired).toBe(true);
    expect(afterCross.match.pendingFoulDecision?.canCallMiss).toBe(false);
    expect(crossingSnookersSession.resolveFoulDecision("miss")).toBe(false);

    // 3. When already in Snookers Required (diff > remainingPoints), Miss MUST be disabled (canCallMiss === false)!
    // Pink (6) + Black (7) => remaining = 13. Scores 40 : 20 => diff = 20 > 13 => snookers required!
    const snookeredScoreSession = createMatchSession({
      seed: 9104,
      openingChoice: 1,
      initialScores: [40, 20],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 20, kind: "pink", points: 6, x: spots.pink.x, y: spots.pink.y },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });
    // P2 completely misses pink (no ball hit) -> normally a Miss, but snookers are already required!
    snookeredScoreSession.strike({ angleRad: Math.PI, power: 0.1 });
    const foulSnookers = snookeredScoreSession.runUntilSettled();
    expect(foulSnookers.phase).toBe("FOUL_DECISION");
    expect(foulSnookers.match.snookers.isRequired).toBe(true);
    expect(foulSnookers.match.pendingFoulDecision?.canCallMiss).toBe(false);
    expect(snookeredScoreSession.resolveFoulDecision("miss")).toBe(false);
    // Opponent can still choose play-again or take-turn
    expect(snookeredScoreSession.resolveFoulDecision("play-again")).toBe(true);
    expect(snookeredScoreSession.getSnapshot().phase).toBe("AIMING");
    expect(snookeredScoreSession.getSnapshot().match.activeSeat).toBe(1);
  });

  it("grants Free Ball exclusively to opponent, locks striking until explicit nomination, scores Ball On value & respots it, and denies Free Ball on play-again", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightX - 0.24;
    const bY = 0.24;
    const bLen = Math.hypot(topRightX - bX, 0 - bY);
    const bux = (topRightX - bX) / bLen;
    const buy = (0 - bY) / bLen;

    const cueStartX = bX - bux * 0.28;
    const cueStartY = bY - buy * 0.28;
    const redX = 1.0;
    const redY = 1.25;
    const midBlueX = (cueStartX - 0.04 + redX) * 0.5;
    const midBlueY = (cueStartY + redY) * 0.5;

    const makeSnookerMatch = (seed: number) =>
      createMatchSession({
        seed,
        openingChoice: 0,
        initialBalls: [
          { id: 0, kind: "cue", points: 0, x: cueStartX + 0.04, y: cueStartY },
          { id: 21, kind: "black", points: 7, x: bX, y: bY },
          { id: 19, kind: "blue", points: 5, x: midBlueX, y: midBlueY },
          { id: 1, kind: "red", points: 1, x: redX, y: redY },
        ],
      });

    // Case 1: P1 fouls leaving snooker -> P2 chooses "play-again" -> P1 gets NO Free Ball!
    const paSession = makeSnookerMatch(9105);
    paSession.strike({ angleRad: Math.PI, power: 0.01 });
    const paFoul = paSession.runUntilSettled();
    expect(paFoul.match.pendingFoulDecision?.canTakeFreeBall).toBe(true);
    expect(paSession.resolveFoulDecision("play-again")).toBe(true);
    expect(paSession.getSnapshot().phase).toBe("AIMING");
    expect(paSession.getSnapshot().match.activeSeat).toBe(0);
    expect(paSession.getSnapshot().match.isFreeBallActive).toBe(false);

    // Case 2: P1 fouls leaving snooker -> P2 chooses "free-ball" -> P2 takes turn with mandatory nomination lock
    const fbSession = makeSnookerMatch(9106);
    fbSession.strike({ angleRad: Math.PI, power: 0.01 });
    const fbFoul = fbSession.runUntilSettled();
    expect(fbFoul.match.players[1].frameScore).toBe(4);
    expect(fbFoul.match.pendingFoulDecision?.decisionSeat).toBe(1);
    expect(fbFoul.match.pendingFoulDecision?.canTakeFreeBall).toBe(true);

    expect(fbSession.resolveFoulDecision("free-ball")).toBe(true);
    const fbReady = fbSession.getSnapshot();
    expect(fbReady.phase).toBe("AIMING");
    expect(fbReady.match.activeSeat).toBe(1); // opponent P2!
    expect(fbReady.match.isFreeBallActive).toBe(true);
    expect(fbReady.match.freeBallBallId).toBeNull();

    // Strike before nominating Free Ball MUST be rejected
    const shotsBefore = fbReady.shotCount;
    fbSession.strike({ angleRad: 0, power: 0.3 });
    expect(fbSession.getSnapshot().shotCount).toBe(shotsBefore);
    expect(fbSession.getSnapshot().phase).toBe("AIMING");

    // Nominating legal target red (#1) as Free Ball MUST fail; nominating black (#21) succeeds!
    expect(fbSession.nominateFreeBall(1)).toBe(false);
    expect(fbSession.nominateFreeBall(21)).toBe(true);
    expect(fbSession.getSnapshot().match.freeBallBallId).toBe(21);

    // P2 pots nominated Free Ball (black #21) -> scores +1 (red value, total 4 + 1 = 5), respots black, stays P2 on any-color!
    const curCue = fbSession.getSnapshot().balls.find((b) => b.kind === "cue")!;
    const curBlk = fbSession.getSnapshot().balls.find((b) => b.kind === "black")!;
    const pDx = topRightX - curBlk.x;
    const pDy = 0 - curBlk.y;
    const pDist = Math.hypot(pDx, pDy);
    const gX = curBlk.x - (pDx / pDist) * (2 * r);
    const gY = curBlk.y - (pDy / pDist) * (2 * r);
    fbSession.strike({
      angleRad: Math.atan2(gY - curCue.y, gX - curCue.x),
      power: 0.4,
      tipOffset: { x: 0, y: -0.35 },
    });
    const afterFbPot = fbSession.runUntilSettled();
    expect(afterFbPot.match.lastOutcome?.isFoul).toBe(false);
    expect(afterFbPot.match.lastOutcome?.pointsScored).toBe(1);
    expect(afterFbPot.match.activeSeat).toBe(1);
    expect(afterFbPot.match.players[1].frameScore).toBe(5);
    expect(afterFbPot.match.players[1].currentBreak).toBe(1);
    expect(afterFbPot.match.ballOn).toEqual({ kind: "any-color" });
    expect(afterFbPot.match.isFreeBallActive).toBe(false);

    const respottedBlack = afterFbPot.balls.find((b) => b.kind === "black")!;
    expect(respottedBlack.potted).toBe(false);
    expect(respottedBlack.x).toBeCloseTo(spots.black.x, 4);
    expect(respottedBlack.y).toBeCloseTo(spots.black.y, 4);
  });
});
