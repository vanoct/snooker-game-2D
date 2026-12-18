import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createSnookerServer, listLocalLanIpv4Addresses, type SnookerServerInstance } from "../server/index";
import type { ClientToServerMessage, ServerToClientMessage } from "../src/shared/protocol";

interface TestClient {
  readonly ws: WebSocket;
  send(msg: ClientToServerMessage): void;
  nextMessage<T extends ServerToClientMessage["type"]>(
    type: T,
    timeoutMs?: number,
  ): Promise<Extract<ServerToClientMessage, { type: T }>>;
  close(): Promise<void>;
}

async function connectTestClient(port: number): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const queue: ServerToClientMessage[] = [];
  const waiters: Array<{
    type: ServerToClientMessage["type"];
    resolve: (msg: ServerToClientMessage) => void;
  }> = [];

  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString("utf-8")) as ServerToClientMessage;
    const idx = waiters.findIndex((w) => w.type === parsed.type);
    if (idx >= 0) {
      const [waiter] = waiters.splice(idx, 1);
      waiter.resolve(parsed);
    } else {
      queue.push(parsed);
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  return {
    ws,
    send(msg: ClientToServerMessage): void {
      ws.send(JSON.stringify(msg));
    },
    nextMessage<T extends ServerToClientMessage["type"]>(
      type: T,
      timeoutMs = 3000,
    ): Promise<Extract<ServerToClientMessage, { type: T }>> {
      const existingIdx = queue.findIndex((m) => m.type === type);
      if (existingIdx >= 0) {
        const [found] = queue.splice(existingIdx, 1);
        return Promise.resolve(found as Extract<ServerToClientMessage, { type: T }>);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for message type "${type}"`));
        }, timeoutMs);
        waiters.push({
          type,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m as Extract<ServerToClientMessage, { type: T }>);
          },
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once("close", () => resolve());
        ws.close();
      });
    },
  };
}

describe("N1 Authoritative LAN/Online WebSocket Server", () => {
  let server: SnookerServerInstance | null = null;
  const openClients: TestClient[] = [];

  afterEach(async () => {
    while (openClients.length > 0) {
      const c = openClients.pop();
      if (c) await c.close();
    }
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("does not advertise a benchmark-network adapter as a LAN invite address", () => {
    const ethernet = {
      address: "192.0.2.25",
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "192.0.2.25/24",
    } as const;
    expect(listLocalLanIpv4Addresses({
      Proxy: [{ ...ethernet, address: "198.19.0.9", netmask: "255.255.255.252", cidr: "198.19.0.9/30" }],
      Ethernet: [ethernet],
    })).toEqual(["192.0.2.25"]);
  });

  it("handles create_room, join_room, unauthorized rejection, live aim forwarding, authoritative strike reconciliation, foul decision, dual-ready next frame, and token reconnect", async () => {
    server = createSnookerServer({
      port: 0,
      host: "127.0.0.1",
      generateSeed: () => 20260301,
    });
    const port = await server.start();

    const p1 = await connectTestClient(port);
    const p2 = await connectTestClient(port);
    openClients.push(p1, p2);

    // 1. P1 creates a BO3 room with seat 0 opening
    p1.send({
      type: "create_room",
      playerName: "房主甲",
      settings: { bestOf: 3, openingChoice: 0, guidelineLevel: "standard" },
    });
    const p1Joined = await p1.nextMessage("room_joined");
    expect(p1Joined.seat).toBe(0);
    expect(p1Joined.roomCode).toHaveLength(4);
    expect(p1Joined.room.status).toBe("waiting");

    // 2. P2 joins by room code -> match starts in PLACING_CUE_BALL for P1 (seat 0)
    p2.send({
      type: "join_room",
      roomCode: p1Joined.roomCode,
      playerName: "挑战者乙",
    });
    const [p2Joined, p1Updated] = await Promise.all([
      p2.nextMessage("room_joined"),
      p1.nextMessage("room_updated"),
    ]);
    expect(p2Joined.seat).toBe(1);
    expect(p2Joined.room.status).toBe("playing");
    expect(p2Joined.room.snapshot?.phase).toBe("PLACING_CUE_BALL");
    expect(p2Joined.room.snapshot?.match.activeSeat).toBe(0);
    expect(p1Updated.room.seats[1]?.name).toBe("挑战者乙");

    // 3. Unauthorized P2 attempting to place cue ball MUST be rejected!
    const baulkX = p1Updated.room.snapshot!.table.baulkLineX;
    const centerY = p1Updated.room.snapshot!.table.height * 0.5;
    p2.send({ type: "place_cue_ball", x: baulkX - 0.1, y: centerY + 0.12 });
    const unauthErr = await p2.nextMessage("error");
    expect(unauthErr.code).toBe("NOT_YOUR_TURN");

    // 4. P1 places cue ball inside D-Zone -> both receive AIMING snapshot
    p1.send({ type: "place_cue_ball", x: baulkX - 0.1, y: centerY + 0.12 });
    const [p1Placed, p2Placed] = await Promise.all([
      p1.nextMessage("room_updated"),
      p2.nextMessage("room_updated"),
    ]);
    expect(p1Placed.room.snapshot?.phase).toBe("AIMING");
    expect(p2Placed.room.snapshot?.phase).toBe("AIMING");

    // 5. P1 sends live aim_sync -> P2 receives opponent_aim
    p1.send({
      type: "aim_sync",
      angleRad: Math.PI,
      power: 0.25,
      isLocked: true,
      tipOffset: { x: 0.1, y: -0.2 },
    });
    const oppAim = await p2.nextMessage("opponent_aim");
    expect(oppAim.seat).toBe(0);
    expect(oppAim.angleRad).toBeCloseTo(Math.PI, 6);
    expect(oppAim.isLocked).toBe(true);

    // 6. P1 strikes straight left (misses all balls -> foul!) -> both receive shot_started + shot_settled
    p1.send({
      type: "strike",
      shot: { angleRad: Math.PI, power: 0.08, tipOffset: { x: 0, y: 0 } },
    });
    const [p1Started, p2Started, p1Settled, p2Settled] = await Promise.all([
      p1.nextMessage("shot_started"),
      p2.nextMessage("shot_started"),
      p1.nextMessage("shot_settled"),
      p2.nextMessage("shot_settled"),
    ]);
    expect(p1Started.shotSeq).toBe(1);
    expect(p2Started.shotSeq).toBe(1);
    expect(p1Settled.room.snapshot?.phase).toBe("FOUL_DECISION");
    expect(p2Settled.room.snapshot?.match.pendingFoulDecision?.decisionSeat).toBe(1);
    expect(p2Settled.room.snapshot?.match.players[1].frameScore).toBe(4);

    // 7. Offender P1 attempting to resolve foul decision MUST be rejected!
    p1.send({ type: "foul_decision", action: "take-turn" });
    const foulErr = await p1.nextMessage("error");
    expect(foulErr.code).toBe("NOT_DECISION_SEAT");

    // 8. Opponent P2 chooses "take-turn" -> P2 becomes activeSeat!
    p2.send({ type: "foul_decision", action: "take-turn" });
    const [p1AfterDec, p2AfterDec] = await Promise.all([
      p1.nextMessage("room_updated"),
      p2.nextMessage("room_updated"),
    ]);
    expect(p1AfterDec.room.snapshot?.phase).toBe("AIMING");
    expect(p2AfterDec.room.snapshot?.match.activeSeat).toBe(1);

    // 9. P2 disconnects and reconnects with reconnectToken -> recovers seat 1 & live match state!
    await p2.close();
    const [p1SawDrop, p1DropRoom] = await Promise.all([
      p1.nextMessage("opponent_connection"),
      p1.nextMessage("room_updated"),
    ]);
    expect(p1SawDrop.seat).toBe(1);
    expect(p1SawDrop.connected).toBe(false);
    expect(p1SawDrop.leftRoom).toBe(false);
    expect(p1DropRoom.room.seats[1]?.connected).toBe(false);

    const p2Reconnected = await connectTestClient(port);
    openClients.push(p2Reconnected);
    p2Reconnected.send({
      type: "reconnect",
      roomCode: p1Joined.roomCode,
      reconnectToken: p2Joined.reconnectToken,
    });
    const [reJoined, p1SawBack, p1BackRoom] = await Promise.all([
      p2Reconnected.nextMessage("room_joined"),
      p1.nextMessage("opponent_connection"),
      p1.nextMessage("room_updated"),
    ]);
    expect(reJoined.seat).toBe(1);
    expect(reJoined.room.snapshot?.match.activeSeat).toBe(1);
    expect(reJoined.room.snapshot?.match.players[1].frameScore).toBe(4);
    expect(p1SawBack.connected).toBe(true);
    expect(p1BackRoom.room.seats[1]?.connected).toBe(true);

    // 10. Active P2 concedes Frame 1 -> FRAME_OVER -> both click ready_next_frame -> Frame 2 starts with P2 breaking!
    p2Reconnected.send({ type: "concede_frame" });
    const [p1F1Over, p2F1Over] = await Promise.all([
      p1.nextMessage("room_updated"),
      p2Reconnected.nextMessage("room_updated"),
    ]);
    expect(p1F1Over.room.snapshot?.phase).toBe("FRAME_OVER");
    expect(p2F1Over.room.snapshot?.match.players[0].framesWon).toBe(1);

    p1.send({ type: "ready_next_frame" });
    const [p1WaitReady, p2WaitReady] = await Promise.all([
      p1.nextMessage("room_updated"),
      p2Reconnected.nextMessage("room_updated"),
    ]);
    expect(p1WaitReady.room.seats[0]?.readyForNext).toBe(true);
    expect(p2WaitReady.room.seats[0]?.readyForNext).toBe(true);
    expect(p2WaitReady.room.snapshot?.phase).toBe("FRAME_OVER");

    p2Reconnected.send({ type: "ready_next_frame" });
    const [p1F2, p2F2] = await Promise.all([
      p1.nextMessage("room_updated"),
      p2Reconnected.nextMessage("room_updated"),
    ]);
    expect(p1F2.room.snapshot?.phase).toBe("PLACING_CUE_BALL");
    expect(p2F2.room.snapshot?.match.frameNumber).toBe(2);
    expect(p2F2.room.snapshot?.match.breakerSeat).toBe(1);
  });

  it("enforces maxRooms, leave_room token invalidation, disconnect grace expiry, placement_sync, and blocks path traversal", async () => {
    server = createSnookerServer({
      port: 0,
      host: "127.0.0.1",
      // Use tracked assets so the traversal test also runs before the build.
      staticDir: "public",
      maxRooms: 1,
      disconnectGraceMs: 40,
      generateSeed: () => 20260302,
    });
    const port = await server.start();

    // 1. Block Windows backslash & dot-dot path traversal to sibling dist-server/
    const traversalRes = await fetch(`http://127.0.0.1:${port}/..%5Cdist-server%5Cindex.mjs`);
    expect(traversalRes.status).toBe(403);

    const p1 = await connectTestClient(port);
    const p2 = await connectTestClient(port);
    const p3 = await connectTestClient(port);
    openClients.push(p1, p2, p3);

    // 2. maxRooms=1 rejects second room creation
    p1.send({
      type: "create_room",
      playerName: "A",
      settings: { bestOf: 1, openingChoice: 0, guidelineLevel: "standard" },
    });
    const r1 = await p1.nextMessage("room_joined");
    p3.send({
      type: "create_room",
      playerName: "C",
      settings: { bestOf: 1, openingChoice: 0, guidelineLevel: "standard" },
    });
    const fullErr = await p3.nextMessage("error");
    expect(fullErr.code).toBe("SERVER_FULL");

    // 3. Join & forward placement_sync during PLACING_CUE_BALL
    p2.send({ type: "join_room", roomCode: r1.roomCode, playerName: "B" });
    const [p2Joined] = await Promise.all([
      p2.nextMessage("room_joined"),
      p1.nextMessage("room_updated"),
    ]);
    p1.send({ type: "placement_sync", x: 0.62, y: 0.91 });
    const oppPlace = await p2.nextMessage("opponent_placement");
    expect(oppPlace.seat).toBe(0);
    expect(oppPlace.x).toBeCloseTo(0.62, 6);

    // 4. Explicit leave_room invalidates reconnectToken immediately
    p2.send({ type: "leave_room" });
    const [opponentLeft, roomAfterLeave] = await Promise.all([
      p1.nextMessage("opponent_connection"),
      p1.nextMessage("room_updated"),
    ]);
    expect(opponentLeft).toMatchObject({ seat: 1, connected: false, leftRoom: true });
    expect(roomAfterLeave.room.seats[1]?.leftRoom).toBe(true);
    const p2Retry = await connectTestClient(port);
    openClients.push(p2Retry);
    p2Retry.send({
      type: "reconnect",
      roomCode: r1.roomCode,
      reconnectToken: p2Joined.reconnectToken,
    });
    const leftErr = await p2Retry.nextMessage("error");
    expect(leftErr.code).toBe("INVALID_TOKEN");

    // 5. Disconnect beyond disconnectGraceMs (40ms) rejects late reconnect even if room exists
    await p1.close();
    await new Promise((r) => setTimeout(r, 70));
    const p1Late = await connectTestClient(port);
    openClients.push(p1Late);
    p1Late.send({
      type: "reconnect",
      roomCode: r1.roomCode,
      reconnectToken: r1.reconnectToken,
    });
    const expiredErr = await p1Late.nextMessage("error");
    expect(["ROOM_NOT_FOUND", "RECONNECT_EXPIRED"]).toContain(expiredErr.code);
  });
});
