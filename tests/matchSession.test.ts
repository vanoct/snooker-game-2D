import { describe, expect, it } from "vitest";
import { getTableSpots, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { createMatchSession } from "../src/core/matchSession";

describe("L1 MatchSession: 2-player turns, scoring, snookers required, concede, Re-spotted Black, and BO1/3/5", () => {
  it("initializes standard BO3 match with deterministic random opener, D-Zone placement, and custom names", () => {
    const a = createMatchSession({
      seed: 9001,
      playerNames: ["奥沙利文", "丁俊晖"],
      bestOf: 3,
      openingChoice: "random",
    });
    const b = createMatchSession({
      seed: 9001,
      playerNames: ["奥沙利文", "丁俊晖"],
      bestOf: 3,
      openingChoice: "random",
    });

    const snapA = a.getSnapshot();
    const snapB = b.getSnapshot();
    expect(snapA.phase).toBe("PLACING_CUE_BALL");
    expect(snapA.match.bestOf).toBe(3);
    expect(snapA.match.framesToWin).toBe(2);
    expect(snapA.match.frameNumber).toBe(1);
    expect(snapA.match.players[0].name).toBe("奥沙利文");
    expect(snapA.match.players[1].name).toBe("丁俊晖");
    expect(snapA.match.breakerSeat).toBe(snapB.match.breakerSeat);
    expect(snapA.match.activeSeat).toBe(snapA.match.breakerSeat);
    expect(snapA.match.remainingPoints).toBe(147);
    expect(snapA.match.snookers.isRequired).toBe(false);

    // Place cue ball inside D-Zone -> transitions to AIMING for the breaker
    const baulkX = snapA.table.baulkLineX;
    const centerY = snapA.table.height * 0.5;
    expect(a.placeCueBall(baulkX - 0.12, centerY + 0.12)).toBe(true);
    expect(a.getSnapshot().phase).toBe("AIMING");
    expect(a.getSnapshot().match.activeSeat).toBe(snapA.match.breakerSeat);
  });

  it("keeps turn on legal pot while accumulating break, and switches turn on legal non-pot", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const redX = topRightX - 0.28;
    const redY = 0.28;
    const dx = topRightX - redX;
    const dy = 0 - redY;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;

    const session = createMatchSession({
      seed: 9002,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: redX - ux * 0.24, y: redY - uy * 0.24 },
        { id: 1, kind: "red", points: 1, x: redX, y: redY },
        { id: 2, kind: "red", points: 1, x: 1.2, y: 0.889 },
        { id: 19, kind: "blue", points: 5, x: spots.blue.x, y: spots.blue.y },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });

    // P1 legally pots red #1 -> stays P1's turn on any-color, break=1, frameScore=1
    session.strike({ angleRad: Math.atan2(uy, ux), power: 0.38, tipOffset: { x: 0, y: -0.35 } });
    const afterPot = session.runUntilSettled();
    expect(afterPot.phase).toBe("AIMING");
    expect(afterPot.match.activeSeat).toBe(0);
    expect(afterPot.match.ballOn).toEqual({ kind: "any-color" });
    expect(afterPot.match.players[0].frameScore).toBe(1);
    expect(afterPot.match.players[0].currentBreak).toBe(1);
    expect(afterPot.match.players[0].frameHighestBreak).toBe(1);
    expect(afterPot.match.players[0].matchHighestBreak).toBe(1);
    expect(afterPot.match.players[1].frameScore).toBe(0);

    // P1 nominates black and plays a legal safety touch onto black without potting -> switches cleanly to P2!
    expect(session.nominateColor("black")).toBe(true);
    const cue = afterPot.balls.find((b) => b.kind === "cue")!;
    const blk = afterPot.balls.find((b) => b.kind === "black")!;
    session.strike({
      angleRad: Math.atan2(blk.y - cue.y, blk.x - cue.x),
      power: 0.14,
    });
    const afterSafety = session.runUntilSettled();
    expect(afterSafety.phase).toBe("AIMING");
    expect(afterSafety.match.lastOutcome?.isFoul).toBe(false);
    expect(afterSafety.match.activeSeat).toBe(1);
    expect(afterSafety.match.ballOn).toEqual({ kind: "red" });
    expect(afterSafety.match.players[0].currentBreak).toBe(0);
    expect(afterSafety.match.players[0].frameHighestBreak).toBe(1);
    expect(afterSafety.match.players[1].currentBreak).toBe(0);
  });

  it("computes Snookers Required accurately without forcing early frame end", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    // Only pink (6) + black (7) on table => remainingPoints = 13.
    // P1 leads 40 : 20 => diff = 20 > 13 => deficit = 7 => ceil(7 / 4) = 2 snookers required by P2!
    const session = createMatchSession({
      seed: 9003,
      openingChoice: 1,
      initialScores: [40, 20],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 20, kind: "pink", points: 6, x: spots.pink.x, y: spots.pink.y },
        { id: 21, kind: "black", points: 7, x: spots.black.x, y: spots.black.y },
      ],
    });

    const snap = session.getSnapshot();
    expect(snap.phase).toBe("AIMING");
    expect(snap.match.remainingPoints).toBe(13);
    expect(snap.match.snookers).toEqual({
      isRequired: true,
      trailingSeat: 1,
      pointsBehind: 20,
      snookersRequired: 2,
    });
  });

  it("enforces active-seat-only concede, blocks concede during simulation, and handles BO3/BO5 multi-frame progression & rematch", () => {
    const session = createMatchSession({
      seed: 9004,
      bestOf: 3,
      openingChoice: 1,
      initialScores: [55, 12],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: 3.245, y: 0.889 },
      ],
    });

    // Non-active player (P1, seat 0) CANNOT concede while it is P2's turn (seat 1)
    expect(session.concedeFrame(0)).toBe(false);

    // Cannot concede while balls are SIMULATING
    session.strike({ angleRad: Math.PI, power: 0.12 });
    session.step(0.02);
    expect(session.getSnapshot().phase).toBe("SIMULATING");
    expect(session.concedeFrame(1)).toBe(false);
    // Settle the foul -> opponent (P1) resolves take-turn so we can test concede cleanly
    const settledFoul = session.runUntilSettled();
    expect(settledFoul.match.players[1].frameFoulPointsConceded).toBe(7);
    expect(settledFoul.match.players[1].matchFoulPointsConceded).toBe(7);

    // On FOUL_DECISION, decisionSeat (P1) can concede or take-turn; let's use a fresh clean BO3 session for Frame 1 -> Frame 2 -> Match Over
    const bo3 = createMatchSession({
      seed: 9010,
      bestOf: 3,
      openingChoice: 1,
      initialScores: [55, 12],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: 3.245, y: 0.889 },
      ],
    });

    // P2 (activeSeat=1) concedes Frame 1 -> P1 wins Frame 1, match enters FRAME_OVER (1:0 in BO3)
    expect(bo3.concedeFrame(1)).toBe(true);
    const afterF1 = bo3.getSnapshot();
    expect(afterF1.phase).toBe("FRAME_OVER");
    expect(afterF1.match.players[0].framesWon).toBe(1);
    expect(afterF1.match.players[1].framesWon).toBe(0);
    expect(afterF1.match.lastFrameSummary?.winnerSeat).toBe(0);
    expect(afterF1.match.lastFrameSummary?.reason).toBe("conceded");
    expect(afterF1.match.matchWinnerSeat).toBeNull();
    // Cannot concede again while FRAME_OVER
    expect(bo3.concedeFrame(1)).toBe(false);

    // Start Frame 2 -> breaker alternates from P2 (1) to P1 (0), full rack resets into PLACING_CUE_BALL
    expect(bo3.startNextFrame()).toBe(true);
    const frame2 = bo3.getSnapshot();
    expect(frame2.phase).toBe("PLACING_CUE_BALL");
    expect(frame2.match.frameNumber).toBe(2);
    expect(frame2.match.breakerSeat).toBe(0);
    expect(frame2.match.activeSeat).toBe(0);
    expect(frame2.match.players[0].frameScore).toBe(0);
    expect(frame2.match.players[1].frameScore).toBe(0);
    expect(frame2.match.players[0].framesWon).toBe(1);
    expect(frame2.match.frameHistory.length).toBe(1);

    // Active P1 concedes Frame 2 -> tied 1:1 in BO3, still FRAME_OVER
    expect(bo3.concedeFrame(0)).toBe(true);
    expect(bo3.getSnapshot().phase).toBe("FRAME_OVER");
    expect(bo3.getSnapshot().match.players[1].framesWon).toBe(1);

    // Start Frame 3 -> breaker alternates back to P2 (1); P2 concedes -> P1 reaches 2 wins -> MATCH_OVER!
    expect(bo3.startNextFrame()).toBe(true);
    expect(bo3.getSnapshot().match.breakerSeat).toBe(1);
    expect(bo3.concedeFrame(1)).toBe(true);
    const afterF3 = bo3.getSnapshot();
    expect(afterF3.phase).toBe("MATCH_OVER");
    expect(afterF3.match.players[0].framesWon).toBe(2);
    expect(afterF3.match.matchWinnerSeat).toBe(0);
    expect(afterF3.match.frameHistory.length).toBe(3);
    expect(bo3.startNextFrame()).toBe(false);

    // Rematch resets framesWon and history cleanly
    const rematchSnap = bo3.rematch(9011);
    expect(rematchSnap.phase).toBe("PLACING_CUE_BALL");
    expect(rematchSnap.match.frameNumber).toBe(1);
    expect(rematchSnap.match.players[0].framesWon).toBe(0);
    expect(rematchSnap.match.players[1].framesWon).toBe(0);
    expect(rematchSnap.match.frameHistory.length).toBe(0);
    expect(rematchSnap.match.matchWinnerSeat).toBeNull();

    // Verify BO5 requires 3 frames to win
    const bo5 = createMatchSession({ seed: 9012, bestOf: 5, openingChoice: 0 });
    expect(bo5.getSnapshot().match.bestOf).toBe(5);
    expect(bo5.getSnapshot().match.framesToWin).toBe(3);
  });

  it("accumulates multi-ball red->colour break, preserves matchHighestBreak across frames, and resolves normal clearance & Re-spotted Black pot/foul", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightX - 0.24;
    const bY = 0.24;
    const dx = topRightX - bX;
    const dy = 0 - bY;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;

    // 1. Multi-ball break (red 1 + black 7 = 8) followed by normal clearance win preserving matchHighestBreak
    const clearSession = createMatchSession({
      seed: 9020,
      bestOf: 3,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.22, y: bY - uy * 0.22 },
        { id: 1, kind: "red", points: 1, x: bX, y: bY },
        { id: 21, kind: "black", points: 7, x: topRightX - 0.24, y: STANDARD_TABLE_DIMENSIONS.height - 0.24 },
      ],
    });
    // Pot last red (1) -> any-color (break = 1)
    clearSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.45 } });
    const afterRed = clearSession.runUntilSettled();
    expect(afterRed.match.players[0].currentBreak).toBe(1);
    expect(afterRed.match.ballOn).toEqual({ kind: "any-color" });

    // Pot black on any-color (7 -> break = 8, black respots, advances to clearance colour black)
    const cue1 = afterRed.balls.find((b) => b.kind === "cue")!;
    const blk1 = afterRed.balls.find((b) => b.kind === "black")!;
    const brDx = topRightX - blk1.x;
    const brDy = STANDARD_TABLE_DIMENSIONS.height - blk1.y;
    const brLen = Math.hypot(brDx, brDy);
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const ghostX = blk1.x - (brDx / brLen) * (2 * r);
    const ghostY = blk1.y - (brDy / brLen) * (2 * r);
    clearSession.strike({
      angleRad: Math.atan2(ghostY - cue1.y, ghostX - cue1.x),
      power: 0.55,
      nominatedColor: "black",
    });
    const afterBlackAny = clearSession.runUntilSettled();
    expect(afterBlackAny.match.players[0].currentBreak).toBe(8);
    expect(afterBlackAny.match.players[0].frameHighestBreak).toBe(8);
    expect(afterBlackAny.match.players[0].matchHighestBreak).toBe(8);

    // Concede on Frame 1? Even better: test normal clearance win directly on final black!
    const finalClear = createMatchSession({
      seed: 9021,
      bestOf: 3,
      openingChoice: 0,
      initialScores: [60, 40],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.22, y: bY - uy * 0.22 },
        { id: 21, kind: "black", points: 7, x: bX, y: bY },
      ],
    });
    finalClear.strike({ angleRad: Math.atan2(uy, ux), power: 0.4, tipOffset: { x: 0, y: -0.35 } });
    const cleared = finalClear.runUntilSettled();
    expect(cleared.phase).toBe("FRAME_OVER");
    expect(cleared.match.lastFrameSummary?.reason).toBe("cleared");
    expect(cleared.match.lastFrameSummary?.winnerSeat).toBe(0);
    expect(cleared.match.players[0].matchHighestBreak).toBe(7);
    expect(finalClear.startNextFrame()).toBe(true);
    // matchHighestBreak persists into Frame 2 while frameHighestBreak resets to 0
    expect(finalClear.getSnapshot().match.players[0].frameHighestBreak).toBe(0);
    expect(finalClear.getSnapshot().match.players[0].matchHighestBreak).toBe(7);

    // 2. Tied final black -> deterministic coin-toss Re-spotted Black -> resolved by potting black OR fouling
    const session = createMatchSession({
      seed: 9006,
      bestOf: 1,
      openingChoice: 0,
      initialScores: [50, 57],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.22, y: bY - uy * 0.22 },
        { id: 21, kind: "black", points: 7, x: bX, y: bY },
      ],
    });

    session.strike({ angleRad: Math.atan2(uy, ux), power: 0.4, tipOffset: { x: 0, y: -0.35 } });
    const tied = session.runUntilSettled();
    expect(tied.phase).toBe("PLACING_CUE_BALL");
    expect(tied.match.isRespottedBlack).toBe(true);
    expect(tied.match.players[0].frameScore).toBe(57);
    expect(tied.match.players[1].frameScore).toBe(57);
    expect(tied.match.respottedBlackTossWinner).not.toBeNull();
    expect(tied.match.activeSeat).toBe(tied.match.respottedBlackTossWinner);

    const black = tied.balls.find((b) => b.kind === "black")!;
    expect(black.potted).toBe(false);
    expect(black.x).toBeCloseTo(spots.black.x, 4);
    expect(black.y).toBeCloseTo(spots.black.y, 4);

    // Verify Re-spotted Black resolved by fouling -> opponent wins immediately
    const tossWinner = tied.match.respottedBlackTossWinner!;
    const expectedFoulWinner = tossWinner === 0 ? 1 : 0;
    const baulkX = tied.table.baulkLineX;
    const centerY = tied.table.height * 0.5;
    expect(session.placeCueBall(baulkX - 0.1, centerY)).toBe(true);
    session.strike({ angleRad: Math.PI, power: 0.1 });
    const endedByFoul = session.runUntilSettled();
    expect(endedByFoul.phase).toBe("MATCH_OVER");
    expect(endedByFoul.match.matchWinnerSeat).toBe(expectedFoulWinner);
    expect(endedByFoul.match.lastFrameSummary?.reason).toBe("respotted-black");

    // Verify Re-spotted Black turn switch + legal pot win:
    // Shot 1: toss winner plays a gentle legal cut moving black toward top-right pocket (no pot -> turn switches)
    // Shot 2: opponent pots the respotted black into top-right pocket -> MATCH_OVER with reason "respotted-black"!
    const potSession = createMatchSession({
      seed: 9006,
      bestOf: 1,
      openingChoice: 0,
      initialScores: [50, 57],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.22, y: bY - uy * 0.22 },
        { id: 21, kind: "black", points: 7, x: bX, y: bY },
      ],
    });
    potSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.4, tipOffset: { x: 0, y: -0.35 } });
    const potTied = potSession.runUntilSettled();
    const firstShooter = potTied.match.respottedBlackTossWinner!;
    const secondShooter = firstShooter === 0 ? 1 : 0;
    const blkSpot = potTied.balls.find((b) => b.kind === "black")!;
    const pDx = topRightX - blkSpot.x;
    const pDy = 0 - blkSpot.y;
    const pLen = Math.hypot(pDx, pDy);
    const gX = blkSpot.x - (pDx / pLen) * (2 * r);
    const gY = blkSpot.y - (pDy / pLen) * (2 * r);
    expect(potSession.placeCueBall(baulkX - 0.05, centerY + 0.24)).toBe(true);
    const placedCue = potSession.getSnapshot().balls.find((b) => b.kind === "cue")!;
    potSession.strike({
      angleRad: Math.atan2(gY - placedCue.y, gX - placedCue.x),
      power: 0.52,
    });
    const afterSafeBlack = potSession.runUntilSettled();
    expect(afterSafeBlack.phase).toBe("AIMING");
    expect(afterSafeBlack.match.isRespottedBlack).toBe(true);
    expect(afterSafeBlack.match.activeSeat).toBe(secondShooter);

    // Shot 2: second shooter pots black into the closest corner pocket cleanly
    const curCue = afterSafeBlack.balls.find((b) => b.kind === "cue")!;
    const curBlk = afterSafeBlack.balls.find((b) => b.kind === "black")!;
    const corners = [
      { x: topRightX, y: 0 },
      { x: topRightX, y: STANDARD_TABLE_DIMENSIONS.height },
      { x: 0, y: 0 },
      { x: 0, y: STANDARD_TABLE_DIMENSIONS.height },
    ];
    const targetPocket = corners.reduce((best, p) =>
      Math.hypot(p.x - curBlk.x, p.y - curBlk.y) < Math.hypot(best.x - curBlk.x, best.y - curBlk.y)
        ? p
        : best,
    );
    const kDx = targetPocket.x - curBlk.x;
    const kDy = targetPocket.y - curBlk.y;
    const kLen = Math.hypot(kDx, kDy);
    const kgX = curBlk.x - (kDx / kLen) * (2 * r);
    const kgY = curBlk.y - (kDy / kLen) * (2 * r);
    potSession.strike({
      angleRad: Math.atan2(kgY - curCue.y, kgX - curCue.x),
      power: 0.45,
    });
    const endedByPot = potSession.runUntilSettled();
    expect(endedByPot.phase).toBe("MATCH_OVER");
    expect(endedByPot.match.matchWinnerSeat).toBe(secondShooter);
    expect(endedByPot.match.lastFrameSummary?.reason).toBe("respotted-black");
  });

  it("tracks per-player legal potted ball kinds per frame, ignores foul pots, and resets on the next frame", () => {
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightX - 0.28;
    const bY = 0.28;
    const dx = topRightX - bX;
    const dy = 0 - bY;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const r = STANDARD_TABLE_DIMENSIONS.ballRadius;
    const zeros = { red: 0, yellow: 0, green: 0, brown: 0, blue: 0, pink: 0, black: 0 };

    // P1 legally pots red, then black on any-color -> red x1, black x1
    const session = createMatchSession({
      seed: 9030,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.24, y: bY - uy * 0.24 },
        { id: 1, kind: "red", points: 1, x: bX, y: bY },
        { id: 21, kind: "black", points: 7, x: topRightX - 0.24, y: STANDARD_TABLE_DIMENSIONS.height - 0.24 },
      ],
    });
    expect(session.getSnapshot().match.players[0].pottedBallCounts).toEqual(zeros);
    session.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.45 } });
    const afterRed = session.runUntilSettled();
    expect(afterRed.match.players[0].pottedBallCounts).toEqual({ ...zeros, red: 1 });
    expect(afterRed.match.players[1].pottedBallCounts).toEqual(zeros);

    const cue1 = afterRed.balls.find((b) => b.kind === "cue")!;
    const blk1 = afterRed.balls.find((b) => b.kind === "black")!;
    const brDx = topRightX - blk1.x;
    const brDy = STANDARD_TABLE_DIMENSIONS.height - blk1.y;
    const brLen = Math.hypot(brDx, brDy);
    const ghostX = blk1.x - (brDx / brLen) * (2 * r);
    const ghostY = blk1.y - (brDy / brLen) * (2 * r);
    session.strike({
      angleRad: Math.atan2(ghostY - cue1.y, ghostX - cue1.x),
      power: 0.55,
      nominatedColor: "black",
    });
    const afterBlack = session.runUntilSettled();
    expect(afterBlack.match.players[0].pottedBallCounts).toEqual({ ...zeros, red: 1, black: 1 });
    expect(afterBlack.match.players[0].currentBreak).toBe(8);

    // P2 legally pots pink on a pink-only table -> pink x1, and next frame resets both players' counts
    const pinkSession = createMatchSession({
      seed: 9031,
      bestOf: 3,
      openingChoice: 1,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.24, y: bY - uy * 0.24 },
        { id: 20, kind: "pink", points: 6, x: bX, y: bY },
      ],
    });
    pinkSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.45 } });
    const afterPink = pinkSession.runUntilSettled();
    expect(afterPink.match.lastOutcome?.isFoul).toBe(false);
    expect(afterPink.match.players[0].pottedBallCounts).toEqual(zeros);
    expect(afterPink.match.players[1].pottedBallCounts).toEqual({ ...zeros, pink: 1 });
    expect(afterPink.phase).toBe("FRAME_OVER");
    expect(pinkSession.startNextFrame()).toBe(true);
    const nextFrame = pinkSession.getSnapshot();
    expect(nextFrame.match.players[0].pottedBallCounts).toEqual(zeros);
    expect(nextFrame.match.players[1].pottedBallCounts).toEqual(zeros);

    // Foul pot (pink potted while red is ball on) must not count
    const foulSession = createMatchSession({
      seed: 9032,
      openingChoice: 0,
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: bX - ux * 0.24, y: bY - uy * 0.24 },
        { id: 20, kind: "pink", points: 6, x: bX, y: bY },
        { id: 1, kind: "red", points: 1, x: 1.0, y: 0.889 },
      ],
    });
    foulSession.strike({ angleRad: Math.atan2(uy, ux), power: 0.35, tipOffset: { x: 0, y: -0.45 } });
    const afterFoul = foulSession.runUntilSettled();
    expect(afterFoul.match.lastOutcome?.isFoul).toBe(true);
    expect(afterFoul.match.lastOutcome?.pottedKinds).toContain("pink");
    expect(afterFoul.match.players[0].pottedBallCounts).toEqual(zeros);
  });
});
