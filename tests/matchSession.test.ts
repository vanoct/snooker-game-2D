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
      snookersCount: 2,
    });
  });

  it("handles concedeFrame and BO3 multi-frame progression with alternating breaker and rematch", () => {
    const session = createMatchSession({
      seed: 9004,
      bestOf: 3,
      openingChoice: 0,
      initialScores: [55, 12],
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: 1.0, y: 0.889 },
        { id: 21, kind: "black", points: 7, x: 3.245, y: 0.889 },
      ],
    });

    // P2 concedes Frame 1 -> P1 wins Frame 1, match enters FRAME_OVER (1:0 in BO3)
    expect(session.concedeFrame(1)).toBe(true);
    const afterF1 = session.getSnapshot();
    expect(afterF1.phase).toBe("FRAME_OVER");
    expect(afterF1.match.players[0].framesWon).toBe(1);
    expect(afterF1.match.players[1].framesWon).toBe(0);
    expect(afterF1.match.lastFrameSummary?.winnerSeat).toBe(0);
    expect(afterF1.match.lastFrameSummary?.reason).toBe("conceded");
    expect(afterF1.match.matchWinnerSeat).toBeNull();
    // Cannot concede again while FRAME_OVER
    expect(session.concedeFrame(1)).toBe(false);

    // Start Frame 2 -> breaker alternates from P1 (0) to P2 (1), full rack resets into PLACING_CUE_BALL
    expect(session.startNextFrame()).toBe(true);
    const frame2 = session.getSnapshot();
    expect(frame2.phase).toBe("PLACING_CUE_BALL");
    expect(frame2.match.frameNumber).toBe(2);
    expect(frame2.match.breakerSeat).toBe(1);
    expect(frame2.match.activeSeat).toBe(1);
    expect(frame2.match.players[0].frameScore).toBe(0);
    expect(frame2.match.players[1].frameScore).toBe(0);
    expect(frame2.match.players[0].framesWon).toBe(1);
    expect(frame2.match.frameHistory.length).toBe(1);

    // P2 concedes Frame 2 -> P1 reaches 2 frames (framesToWin=2) -> MATCH_OVER!
    expect(session.concedeFrame(1)).toBe(true);
    const afterF2 = session.getSnapshot();
    expect(afterF2.phase).toBe("MATCH_OVER");
    expect(afterF2.match.players[0].framesWon).toBe(2);
    expect(afterF2.match.matchWinnerSeat).toBe(0);
    expect(afterF2.match.frameHistory.length).toBe(2);
    expect(session.startNextFrame()).toBe(false);

    // Rematch resets framesWon and history cleanly
    const rematchSnap = session.rematch(9005);
    expect(rematchSnap.phase).toBe("PLACING_CUE_BALL");
    expect(rematchSnap.match.frameNumber).toBe(1);
    expect(rematchSnap.match.players[0].framesWon).toBe(0);
    expect(rematchSnap.match.players[1].framesWon).toBe(0);
    expect(rematchSnap.match.frameHistory.length).toBe(0);
    expect(rematchSnap.match.matchWinnerSeat).toBeNull();
  });

  it("triggers deterministic coin-toss Re-spotted Black on tied final black and resolves frame on pot", () => {
    const spots = getTableSpots(STANDARD_TABLE_DIMENSIONS);
    const topRightX = STANDARD_TABLE_DIMENSIONS.width;
    const bX = topRightX - 0.24;
    const bY = 0.24;
    const dx = topRightX - bX;
    const dy = 0 - bY;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;

    // P1 trails 50 : 57 with only black (7) left -> potting black ties score at 57 : 57!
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

    // Toss winner places cue ball in D-Zone and deliberately misses black (foul on Re-spotted Black) -> opponent immediately wins!
    const tossWinner = tied.match.respottedBlackTossWinner!;
    const expectedWinner = tossWinner === 0 ? 1 : 0;
    const baulkX = tied.table.baulkLineX;
    const centerY = tied.table.height * 0.5;
    expect(session.placeCueBall(baulkX - 0.1, centerY)).toBe(true);
    session.strike({ angleRad: Math.PI, power: 0.1 });
    const ended = session.runUntilSettled();
    expect(ended.phase).toBe("MATCH_OVER");
    expect(ended.match.matchWinnerSeat).toBe(expectedWinner);
    expect(ended.match.lastFrameSummary?.reason).toBe("respotted-black");
    expect(ended.match.lastFrameSummary?.winnerSeat).toBe(expectedWinner);
  });
});
