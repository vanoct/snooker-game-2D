import { describe, expect, it } from "vitest";
import { createMatchSession } from "../src/core/matchSession";
import { buildOnlineInviteUrl, resolveOnlineWsUrlFrom } from "../src/net/onlineClient";
import { createOnlineShotReplayer } from "../src/net/onlineReplay";
import type { RoomStatePayload } from "../src/shared/protocol";

function buildMockRoomPayload(
  snapshot: NonNullable<RoomStatePayload["snapshot"]>,
  shotSeq: number,
): RoomStatePayload {
  return {
    roomCode: "TEST",
    status: "playing",
    settings: { bestOf: 1, openingChoice: 0, guidelineLevel: "standard" },
    seats: [
      { seat: 0, name: "甲", connected: true, readyForNext: false },
      { seat: 1, name: "乙", connected: true, readyForNext: false },
    ],
    shotSeq,
    snapshot,
  };
}

describe("onlineReplay (60fps local replay + authoritative reconciliation)", () => {
  it("replays shot physics with events and delivers cached authoritative room on settle", () => {
    const serverSession = createMatchSession({
      seed: 20260415,
      playerNames: ["甲", "乙"],
      bestOf: 1,
      openingChoice: 0,
    });
    expect(serverSession.placeCueBall(0.62, 0.89)).toBe(true);
    const preShot = serverSession.getSnapshot();
    const shot = { angleRad: 0, power: 0.38, tipOffset: { x: 0, y: 0 } };

    // Server settles synchronously
    serverSession.strike(shot);
    const settledSnap = serverSession.runUntilSettled();
    const settledRoom = buildMockRoomPayload(settledSnap, 1);

    // Client starts local 60fps replay on shot_started and receives shot_settled right away
    const replayer = createOnlineShotReplayer();
    const initialStrikeEvent = replayer.start(1, preShot, shot);
    expect(initialStrikeEvent?.kind).toBe("cue_strike");
    expect(replayer.isActive()).toBe(true);
    expect(replayer.getShotSeq()).toBe(1);

    replayer.setSettledRoom(1, settledRoom);

    let totalEvents = 0;
    let finalSettled: RoomStatePayload | null = null;
    let frames = 0;
    while (replayer.isActive() && frames < 1200) {
      const res = replayer.step(1 / 60, 1);
      expect(res).not.toBeNull();
      if (!res) break;
      totalEvents += res.events.length;
      if (res.finished) {
        finalSettled = res.settledRoom;
      }
      frames += 1;
    }

    expect(frames).toBeGreaterThan(5);
    expect(replayer.isActive()).toBe(false);
    expect(totalEvents).toBeGreaterThanOrEqual(1);
    expect(finalSettled).toBe(settledRoom);
  });

  it("ignores mismatched shotSeq settled payloads and resets cleanly on clear()", () => {
    const serverSession = createMatchSession({
      seed: 20260416,
      playerNames: ["甲", "乙"],
      bestOf: 1,
      openingChoice: 0,
    });
    expect(serverSession.placeCueBall(0.62, 0.89)).toBe(true);
    const preShot = serverSession.getSnapshot();

    const replayer = createOnlineShotReplayer();
    replayer.start(2, preShot, { angleRad: 0, power: 0.2, tipOffset: { x: 0, y: 0 } });
    // Stale shotSeq 1 should not overwrite seq 2
    replayer.setSettledRoom(1, buildMockRoomPayload(preShot, 1));

    const firstStep = replayer.step(1 / 60, 1);
    expect(firstStep).not.toBeNull();
    expect(firstStep?.snapshot.phase).toBe("SIMULATING");
    expect(firstStep?.events.some((e) => e.kind === "cue_strike")).toBe(true);

    replayer.clear();
    expect(replayer.isActive()).toBe(false);
    expect(replayer.getShotSeq()).toBe(0);
    expect(replayer.step(1 / 60, 1)).toBeNull();
  });

  it("defers same-shotSeq post-shot room_updated without rollback and aborts on concede/newer shot", () => {
    const serverSession = createMatchSession({
      seed: 20260417,
      playerNames: ["甲", "乙"],
      bestOf: 1,
      openingChoice: 0,
    });
    expect(serverSession.placeCueBall(0.62, 0.89)).toBe(true);
    const preShot = serverSession.getSnapshot();
    const shot = { angleRad: Math.PI, power: 0.25, tipOffset: { x: 0, y: 0 } };

    // Strike causes a foul (misses all reds) -> FOUL_DECISION
    serverSession.strike(shot);
    const settledAfterShot = serverSession.runUntilSettled();
    const shotSettledRoom = buildMockRoomPayload(settledAfterShot, 1);

    // Opponent fast-forwards and resolves foul decision while local client is still replaying shot 1
    expect(settledAfterShot.phase).toBe("FOUL_DECISION");
    expect(serverSession.resolveFoulDecision("take-turn")).toBe(true);
    const postDecisionRoom = buildMockRoomPayload(serverSession.getSnapshot(), 1);

    const replayer = createOnlineShotReplayer();
    expect(replayer.start(1, preShot, shot)).not.toBeNull();
    replayer.setSettledRoom(1, shotSettledRoom);

    // Same-shotSeq room_updated should defer and supersede shotSettledRoom
    expect(replayer.reconcileRoomUpdate(postDecisionRoom)).toBe("deferred");
    const preview = {
      type: "opponent_aim" as const,
      seat: 1 as const,
      angleRad: 0.12,
      power: 0.35,
      isLocked: true,
      tipOffset: { x: 0, y: 0 },
    };
    expect(replayer.deferOpponentPreview({ ...preview, angleRad: 0.1 })).toBe(true);
    expect(replayer.deferOpponentPreview(preview)).toBe(true);
    // Late or duplicate shot_settled must NOT overwrite the newer postDecisionRoom
    replayer.setSettledRoom(1, shotSettledRoom);
    // Stale shotSeq 0 must be ignored
    expect(replayer.reconcileRoomUpdate(buildMockRoomPayload(preShot, 0))).toBe("ignore-stale");

    let finalSettled: RoomStatePayload | null = null;
    for (let i = 0; i < 1200 && replayer.isActive(); i++) {
      const res = replayer.step(1 / 60, 2);
      if (res?.finished) {
        finalSettled = res.settledRoom;
        expect(res.opponentPreview).toEqual(preview);
      }
    }
    expect(finalSettled).toBe(postDecisionRoom);
    expect(replayer.deferOpponentPreview(preview)).toBe(false);

    // Concede during active replay must abort immediately
    expect(replayer.start(2, preShot, shot)).not.toBeNull();
    expect(serverSession.concedeFrame()).toBe(true);
    const concededRoom = buildMockRoomPayload(serverSession.getSnapshot(), 2);
    expect(replayer.reconcileRoomUpdate(concededRoom)).toBe("abort-and-apply");
    expect(replayer.isActive()).toBe(false);
  });

  it("resolves WebSocket URL from same-origin protocol/host or VITE_WS_URL override", () => {
    expect(resolveOnlineWsUrlFrom(undefined, "http:", "192.0.2.25:3000")).toBe(
      "ws://192.0.2.25:3000/ws",
    );
    expect(resolveOnlineWsUrlFrom("", "https:", "snooker.example.com")).toBe(
      "wss://snooker.example.com/ws",
    );
    expect(resolveOnlineWsUrlFrom("  wss://custom.example.org/ws  ", "http:", "localhost:5173")).toBe(
      "wss://custom.example.org/ws",
    );
  });

  it("shares a LAN address from loopback and preserves externally reachable page addresses", () => {
    expect(buildOnlineInviteUrl("http://localhost:3000/", "8K4P", "192.0.2.25")).toBe(
      "http://192.0.2.25:3000/?room=8K4P",
    );
    expect(buildOnlineInviteUrl("http://127.0.0.1:3000/", "8K4P")).toBeNull();
    expect(buildOnlineInviteUrl("http://[::1]:3000/", "8K4P")).toBeNull();
    expect(buildOnlineInviteUrl("https://snooker.example.com/game/", "8K4P", "192.0.2.25")).toBe(
      "https://snooker.example.com/game/?room=8K4P",
    );
  });
});
