import { randomBytes } from "node:crypto";
import { createMatchSession } from "../src/core/matchSession";
import type {
  ColorBallKind,
  MatchBestOf,
  MatchFoulDecisionAction,
  MatchOpeningChoice,
  MatchSession,
  PlayerSeat,
  StrikeInput,
} from "../src/core/types";
import {
  type ClientToServerMessage,
  isRecord,
  normalizeRoomCode,
  type OnlineGuidelineLevel,
  type RoomSeatSummary,
  type RoomSettings,
  type RoomStatePayload,
  type ServerToClientMessage,
} from "../src/shared/protocol";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH = 4;
const DEFAULT_MAX_ROOMS = 64;
const DEFAULT_DISCONNECT_GRACE_MS = 120_000;
const DEFAULT_WAITING_IDLE_MS = 30 * 60_000;
const DEFAULT_PLAYING_IDLE_MS = 2 * 60 * 60_000;

export interface ClientConnection {
  readonly id: string;
  send(message: ServerToClientMessage): void;
}

interface SeatRecord {
  readonly seat: PlayerSeat;
  readonly name: string;
  readonly reconnectToken: string;
  connection: ClientConnection | null;
  connected: boolean;
  disconnectedAtMs: number | null;
  leftRoom: boolean;
  readyForNext: boolean;
}

interface RoomRecord {
  readonly code: string;
  readonly settings: RoomSettings;
  readonly createdAtMs: number;
  lastActivityAtMs: number;
  status: "waiting" | "playing";
  seats: [SeatRecord | null, SeatRecord | null];
  session: MatchSession | null;
  shotSeq: number;
}

export interface RoomManagerOptions {
  readonly maxRooms?: number;
  readonly disconnectGraceMs?: number;
  readonly waitingIdleMs?: number;
  readonly playingIdleMs?: number;
  readonly now?: () => number;
  readonly generateSeed?: () => number;
}

function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 16) : fallback;
}

function sanitizeSettings(raw: unknown): RoomSettings {
  const obj = isRecord(raw) ? raw : {};
  const bestOf: MatchBestOf = obj.bestOf === 3 || obj.bestOf === 5 ? obj.bestOf : 1;
  const openingChoice: MatchOpeningChoice =
    obj.openingChoice === 0 || obj.openingChoice === 1 || obj.openingChoice === "random"
      ? obj.openingChoice
      : "random";
  const guidelineLevel: OnlineGuidelineLevel =
    obj.guidelineLevel === "practice" ||
    obj.guidelineLevel === "standard" ||
    obj.guidelineLevel === "hardcore"
      ? obj.guidelineLevel
      : "standard";
  return { bestOf, openingChoice, guidelineLevel };
}

function isValidColorKind(val: unknown): val is ColorBallKind {
  return (
    val === "yellow" ||
    val === "green" ||
    val === "brown" ||
    val === "blue" ||
    val === "pink" ||
    val === "black"
  );
}

function isValidFoulDecision(val: unknown): val is MatchFoulDecisionAction {
  return val === "take-turn" || val === "play-again" || val === "miss" || val === "free-ball";
}

function generateRandomSeed(): number {
  return randomBytes(4).readUInt32BE(0) || 20260101;
}

function generateReconnectToken(): string {
  return randomBytes(16).toString("hex");
}

function generateRoomCode(existing: ReadonlyMap<string, RoomRecord>): string {
  for (let attempt = 0; attempt < 256; attempt++) {
    const bytes = randomBytes(ROOM_CODE_LENGTH);
    let code = "";
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    if (!existing.has(code)) {
      return code;
    }
  }
  throw new Error("Unable to allocate a unique 4-character room code");
}

function toSeatSummary(seat: SeatRecord | null): RoomSeatSummary | null {
  if (!seat) return null;
  return {
    seat: seat.seat,
    name: seat.name,
    connected: seat.connected,
    leftRoom: seat.leftRoom,
    readyForNext: seat.readyForNext,
  };
}

function buildRoomPayload(room: RoomRecord): RoomStatePayload {
  return {
    roomCode: room.code,
    status: room.status,
    settings: room.settings,
    seats: [toSeatSummary(room.seats[0]), toSeatSummary(room.seats[1])],
    snapshot: room.session ? room.session.getSnapshot() : null,
    shotSeq: room.shotSeq,
  };
}

export interface RoomManager {
  handleMessage(conn: ClientConnection, raw: unknown): void;
  handleDisconnect(connId: string): void;
  pruneExpiredRooms(): number;
  getRoomCount(): number;
}

export function createRoomManager(options: RoomManagerOptions = {}): RoomManager {
  const maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
  const disconnectGraceMs = options.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS;
  const waitingIdleMs = options.waitingIdleMs ?? DEFAULT_WAITING_IDLE_MS;
  const playingIdleMs = options.playingIdleMs ?? DEFAULT_PLAYING_IDLE_MS;
  const now = options.now ?? (() => Date.now());
  const nextSeed = options.generateSeed ?? generateRandomSeed;

  const rooms = new Map<string, RoomRecord>();
  const connIndex = new Map<string, { readonly roomCode: string; readonly seat: PlayerSeat }>();

  const sendError = (conn: ClientConnection, code: string, message: string): void => {
    conn.send({ type: "error", code, message });
  };

  const broadcast = (room: RoomRecord, msg: ServerToClientMessage, excludeSeat?: PlayerSeat): void => {
    for (const s of room.seats) {
      if (!s || !s.connected || !s.connection) continue;
      if (excludeSeat !== undefined && s.seat === excludeSeat) continue;
      s.connection.send(msg);
    }
  };

  const detachConnection = (connId: string, voluntaryLeave: boolean): void => {
    const binding = connIndex.get(connId);
    if (!binding) return;
    connIndex.delete(connId);

    const room = rooms.get(binding.roomCode);
    if (!room) return;
    const seatRec = room.seats[binding.seat];
    if (!seatRec || seatRec.connection?.id !== connId) return;

    seatRec.connection = null;
    seatRec.connected = false;
    seatRec.disconnectedAtMs = now();
    seatRec.readyForNext = false;
    if (voluntaryLeave) {
      seatRec.leftRoom = true;
    }

    const activeSeats = room.seats.filter((s): s is SeatRecord => s !== null);
    const allVoluntarilyLeft = activeSeats.length > 0 && activeSeats.every((s) => s.leftRoom);
    if (allVoluntarilyLeft || (voluntaryLeave && room.status === "waiting" && binding.seat === 0)) {
      rooms.delete(room.code);
      return;
    }

    broadcast(room, {
      type: "opponent_connection",
      seat: binding.seat,
      connected: false,
      leftRoom: seatRec.leftRoom,
    }, binding.seat);
    broadcast(room, { type: "room_updated", room: buildRoomPayload(room) }, binding.seat);
  };

  const getBoundRoom = (
    conn: ClientConnection,
  ): { readonly room: RoomRecord; readonly seat: PlayerSeat } | null => {
    const binding = connIndex.get(conn.id);
    if (!binding) {
      sendError(conn, "NOT_IN_ROOM", "当前尚未加入任何对局房间");
      return null;
    }
    const room = rooms.get(binding.roomCode);
    if (!room) {
      connIndex.delete(conn.id);
      sendError(conn, "ROOM_NOT_FOUND", "房间已过期或不存在");
      return null;
    }
    return { room, seat: binding.seat };
  };

  const pruneExpiredRooms = (): number => {
    const t = now();
    let removed = 0;
    for (const [code, room] of rooms) {
      const anyConnected = room.seats.some((s) => s !== null && s.connected);
      const idleLimit = room.status === "waiting" ? waitingIdleMs : playingIdleMs;
      if (anyConnected) {
        if (t - room.lastActivityAtMs > idleLimit) {
          for (const s of room.seats) {
            if (s?.connection) connIndex.delete(s.connection.id);
          }
          rooms.delete(code);
          removed += 1;
        }
        continue;
      }

      const lastDisconnect = Math.max(
        room.seats[0]?.disconnectedAtMs ?? 0,
        room.seats[1]?.disconnectedAtMs ?? 0,
        room.createdAtMs,
      );
      if (t - lastDisconnect >= disconnectGraceMs) {
        rooms.delete(code);
        removed += 1;
      }
    }
    return removed;
  };

  const handleMessage = (conn: ClientConnection, raw: unknown): void => {
    if (!isRecord(raw) || typeof raw.type !== "string") {
      sendError(conn, "INVALID_MESSAGE", "消息格式无效");
      return;
    }

    const msg = raw as unknown as ClientToServerMessage;

    if (msg.type === "ping") {
      const t = typeof msg.t === "number" && Number.isFinite(msg.t) ? msg.t : now();
      conn.send({ type: "pong", t });
      return;
    }

    if (msg.type === "create_room") {
      pruneExpiredRooms();
      detachConnection(conn.id, true);
      if (rooms.size >= maxRooms) {
        sendError(conn, "SERVER_FULL", "当前服务器房间数已满，请稍后再试");
        return;
      }

      const code = generateRoomCode(rooms);
      const settings = sanitizeSettings(msg.settings);
      const hostName = sanitizeName(msg.playerName, "玩家 1");
      const token = generateReconnectToken();
      const t = now();

      const hostSeat: SeatRecord = {
        seat: 0,
        name: hostName,
        reconnectToken: token,
        connection: conn,
        connected: true,
        disconnectedAtMs: null,
        leftRoom: false,
        readyForNext: false,
      };
      const room: RoomRecord = {
        code,
        settings,
        createdAtMs: t,
        lastActivityAtMs: t,
        status: "waiting",
        seats: [hostSeat, null],
        session: null,
        shotSeq: 0,
      };
      rooms.set(code, room);
      connIndex.set(conn.id, { roomCode: code, seat: 0 });

      conn.send({
        type: "room_joined",
        roomCode: code,
        seat: 0,
        reconnectToken: token,
        room: buildRoomPayload(room),
      });
      return;
    }

    if (msg.type === "join_room") {
      pruneExpiredRooms();
      const code = normalizeRoomCode(typeof msg.roomCode === "string" ? msg.roomCode : "");
      const room = rooms.get(code);
      if (!room) {
        sendError(conn, "ROOM_NOT_FOUND", `未找到房号 ${code || "(空)"}，请确认房主已建房`);
        return;
      }
      if (room.seats[1] !== null) {
        sendError(conn, "ROOM_FULL", `房间 ${code} 人数已满`);
        return;
      }
      if (!room.seats[0]?.connected) {
        sendError(conn, "HOST_OFFLINE", `房主当前已离线，暂时无法加入房间 ${code}`);
        return;
      }
      if (connIndex.get(conn.id)?.roomCode === code) {
        sendError(conn, "ALREADY_IN_ROOM", "你已在该房间中");
        return;
      }
      detachConnection(conn.id, true);

      const guestName = sanitizeName(msg.playerName, "玩家 2");
      const token = generateReconnectToken();
      const guestSeat: SeatRecord = {
        seat: 1,
        name: guestName,
        reconnectToken: token,
        connection: conn,
        connected: true,
        disconnectedAtMs: null,
        leftRoom: false,
        readyForNext: false,
      };
      room.seats[1] = guestSeat;
      room.status = "playing";
      room.lastActivityAtMs = now();
      room.session = createMatchSession({
        seed: nextSeed(),
        playerNames: [room.seats[0]?.name ?? "玩家 1", guestName],
        bestOf: room.settings.bestOf,
        openingChoice: room.settings.openingChoice,
      });
      connIndex.set(conn.id, { roomCode: code, seat: 1 });

      const payload = buildRoomPayload(room);
      conn.send({
        type: "room_joined",
        roomCode: code,
        seat: 1,
        reconnectToken: token,
        room: payload,
      });
      broadcast(room, { type: "room_updated", room: payload }, 1);
      return;
    }

    if (msg.type === "reconnect") {
      pruneExpiredRooms();
      const code = normalizeRoomCode(typeof msg.roomCode === "string" ? msg.roomCode : "");
      const token = typeof msg.reconnectToken === "string" ? msg.reconnectToken.trim() : "";
      const room = rooms.get(code);
      if (!room) {
        sendError(conn, "ROOM_NOT_FOUND", "房间已过期，无法重连");
        return;
      }
      const matchedSeat = room.seats.find((s) => s !== null && s.reconnectToken === token) ?? null;
      if (!matchedSeat || matchedSeat.leftRoom) {
        sendError(conn, "INVALID_TOKEN", "重连凭据无效或已退出房间，请重新加入");
        return;
      }
      if (
        !matchedSeat.connected &&
        matchedSeat.disconnectedAtMs !== null &&
        now() - matchedSeat.disconnectedAtMs >= disconnectGraceMs
      ) {
        sendError(conn, "RECONNECT_EXPIRED", "断线已超过重连宽限期，请重新开房");
        return;
      }

      if (matchedSeat.connection && matchedSeat.connection.id !== conn.id) {
        connIndex.delete(matchedSeat.connection.id);
      }
      detachConnection(conn.id, false);
      matchedSeat.connection = conn;
      matchedSeat.connected = true;
      matchedSeat.disconnectedAtMs = null;
      room.lastActivityAtMs = now();
      connIndex.set(conn.id, { roomCode: code, seat: matchedSeat.seat });

      const payload = buildRoomPayload(room);
      conn.send({
        type: "room_joined",
        roomCode: code,
        seat: matchedSeat.seat,
        reconnectToken: matchedSeat.reconnectToken,
        room: payload,
      });
      broadcast(
        room,
        { type: "opponent_connection", seat: matchedSeat.seat, connected: true },
        matchedSeat.seat,
      );
      broadcast(room, { type: "room_updated", room: payload }, matchedSeat.seat);
      return;
    }

    if (msg.type === "leave_room") {
      detachConnection(conn.id, true);
      return;
    }

    const bound = getBoundRoom(conn);
    if (!bound) return;
    const { room, seat } = bound;
    room.lastActivityAtMs = now();

    const session = room.session;
    if (!session || room.status !== "playing") {
      sendError(conn, "MATCH_NOT_STARTED", "对手尚未加入，对局未开始");
      return;
    }

    const snap = session.getSnapshot();

    if (msg.type === "aim_sync") {
      if (snap.phase !== "AIMING" || snap.match.activeSeat !== seat) {
        return;
      }
      if (
        !Number.isFinite(msg.angleRad) ||
        !Number.isFinite(msg.power) ||
        !isRecord(msg.tipOffset) ||
        !Number.isFinite(msg.tipOffset.x) ||
        !Number.isFinite(msg.tipOffset.y)
      ) {
        return;
      }
      broadcast(
        room,
        {
          type: "opponent_aim",
          seat,
          angleRad: msg.angleRad,
          power: Math.min(1, Math.max(0, msg.power)),
          isLocked: Boolean(msg.isLocked),
          tipOffset: {
            x: Math.min(1, Math.max(-1, msg.tipOffset.x)),
            y: Math.min(1, Math.max(-1, msg.tipOffset.y)),
          },
        },
        seat,
      );
      return;
    }

    if (msg.type === "placement_sync") {
      if (snap.phase !== "PLACING_CUE_BALL" || snap.match.activeSeat !== seat) {
        return;
      }
      if (!Number.isFinite(msg.x) || !Number.isFinite(msg.y)) {
        return;
      }
      broadcast(
        room,
        {
          type: "opponent_placement",
          seat,
          x: msg.x,
          y: msg.y,
        },
        seat,
      );
      return;
    }

    if (msg.type === "place_cue_ball") {
      if (snap.phase !== "PLACING_CUE_BALL" || snap.match.activeSeat !== seat) {
        sendError(conn, "NOT_YOUR_TURN", "当前不是你的开球区摆球回合");
        return;
      }
      if (!Number.isFinite(msg.x) || !Number.isFinite(msg.y) || !session.placeCueBall(msg.x, msg.y)) {
        sendError(conn, "INVALID_PLACEMENT", "母球摆放位置无效或与其他球重叠");
        return;
      }
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    if (msg.type === "nominate_color") {
      if (snap.phase !== "AIMING" || snap.match.activeSeat !== seat) {
        sendError(conn, "NOT_YOUR_TURN", "当前不是你的击球回合");
        return;
      }
      if (!isValidColorKind(msg.color) || !session.nominateColor(msg.color)) {
        sendError(conn, "INVALID_NOMINATION", "当前无法指定该彩球");
        return;
      }
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    if (msg.type === "nominate_free_ball") {
      if (snap.phase !== "AIMING" || snap.match.activeSeat !== seat) {
        sendError(conn, "NOT_YOUR_TURN", "当前不是你的自由球指球回合");
        return;
      }
      if (typeof msg.ballId !== "number" || !session.nominateFreeBall(msg.ballId)) {
        sendError(conn, "INVALID_FREE_BALL", "所选球不能作为自由球");
        return;
      }
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    if (msg.type === "strike") {
      if (snap.phase !== "AIMING" || snap.match.activeSeat !== seat) {
        sendError(conn, "NOT_YOUR_TURN", "当前不是你的出杆回合");
        return;
      }
      if (snap.match.isFreeBallActive && snap.match.freeBallBallId === null) {
        sendError(conn, "FREE_BALL_NOT_NOMINATED", "启用自由球后须先完成指球再出杆");
        return;
      }
      if (
        !isRecord(msg.shot) ||
        typeof msg.shot.angleRad !== "number" ||
        typeof msg.shot.power !== "number" ||
        !Number.isFinite(msg.shot.angleRad) ||
        !Number.isFinite(msg.shot.power) ||
        msg.shot.power <= 0
      ) {
        sendError(conn, "INVALID_STRIKE", "出杆参数无效");
        return;
      }

      const rawTip = isRecord(msg.shot.tipOffset) ? msg.shot.tipOffset : null;
      const cleanShot: StrikeInput = {
        angleRad: msg.shot.angleRad,
        power: Math.min(1, Math.max(0.01, msg.shot.power)),
        tipOffset:
          rawTip &&
          typeof rawTip.x === "number" &&
          typeof rawTip.y === "number" &&
          Number.isFinite(rawTip.x) &&
          Number.isFinite(rawTip.y)
            ? {
                x: Math.min(1, Math.max(-1, rawTip.x)),
                y: Math.min(1, Math.max(-1, rawTip.y)),
              }
            : { x: 0, y: 0 },
        nominatedColor: isValidColorKind(msg.shot.nominatedColor)
          ? msg.shot.nominatedColor
          : undefined,
      };

      const preShotSnapshot = session.getSnapshot();
      session.strike(cleanShot);
      if (session.getSnapshot().phase !== "SIMULATING") {
        sendError(conn, "STRIKE_REJECTED", "当前状态无法执行出杆");
        return;
      }
      session.runUntilSettled();
      room.shotSeq += 1;

      broadcast(room, {
        type: "shot_started",
        shotSeq: room.shotSeq,
        strikerSeat: seat,
        shot: cleanShot,
        preShotSnapshot,
      });
      broadcast(room, {
        type: "shot_settled",
        shotSeq: room.shotSeq,
        room: buildRoomPayload(room),
      });
      return;
    }

    if (msg.type === "foul_decision") {
      if (
        snap.phase !== "FOUL_DECISION" ||
        !snap.match.pendingFoulDecision ||
        snap.match.pendingFoulDecision.decisionSeat !== seat
      ) {
        sendError(conn, "NOT_DECISION_SEAT", "当前应由对手进行犯规决策");
        return;
      }
      if (!isValidFoulDecision(msg.action) || !session.resolveFoulDecision(msg.action)) {
        sendError(conn, "INVALID_FOUL_DECISION", "当前局面不允许该犯规决策");
        return;
      }
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    if (msg.type === "concede_frame") {
      if (!session.concedeFrame(seat)) {
        sendError(conn, "CANNOT_CONCEDE", "当前仅限行动方在非滚动阶段认输本局");
        return;
      }
      if (room.seats[0]) room.seats[0].readyForNext = false;
      if (room.seats[1]) room.seats[1].readyForNext = false;
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    if (msg.type === "ready_next_frame" || msg.type === "request_rematch") {
      const expectedPhase = msg.type === "ready_next_frame" ? "FRAME_OVER" : "MATCH_OVER";
      if (snap.phase !== expectedPhase) {
        sendError(
          conn,
          "INVALID_PHASE",
          msg.type === "ready_next_frame" ? "当前未处于局间等待阶段" : "当前对局尚未结束",
        );
        return;
      }
      const mySeatRec = room.seats[seat];
      if (mySeatRec) {
        mySeatRec.readyForNext = true;
      }
      if (
        room.seats[0]?.connected &&
        room.seats[1]?.connected &&
        room.seats[0].readyForNext &&
        room.seats[1].readyForNext
      ) {
        room.seats[0].readyForNext = false;
        room.seats[1].readyForNext = false;
        if (msg.type === "ready_next_frame") {
          session.startNextFrame();
        } else {
          session.rematch(nextSeed());
        }
      }
      broadcast(room, { type: "room_updated", room: buildRoomPayload(room) });
      return;
    }

    sendError(conn, "UNKNOWN_MESSAGE", "未知的消息类型");
  };

  return {
    handleMessage,
    handleDisconnect(connId: string): void {
      detachConnection(connId, false);
    },
    pruneExpiredRooms,
    getRoomCount(): number {
      return rooms.size;
    },
  };
}
