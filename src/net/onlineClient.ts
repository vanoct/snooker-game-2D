import type { PlayerSeat } from "../core/types";
import {
  type ClientToServerMessage,
  isLoopbackHost,
  isRecord,
  type RoomSettings,
  type ServerToClientMessage,
} from "../shared/protocol";

export type OnlineConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export interface SavedOnlineSession {
  readonly roomCode: string;
  readonly reconnectToken: string;
  readonly seat: PlayerSeat;
}

const STORAGE_KEY = "snooker_online_session_v1";
const HEARTBEAT_INTERVAL_MS = 20_000;
const RECONNECT_DELAYS_MS = [1000, 2000, 3500, 5000, 6000];
const MAX_RECONNECT_ATTEMPTS = 24;

const FATAL_SESSION_ERROR_CODES = new Set([
  "ROOM_NOT_FOUND",
  "INVALID_TOKEN",
  "RECONNECT_EXPIRED",
]);

export function resolveOnlineWsUrlFrom(
  envUrl: string | undefined,
  protocol: string,
  host: string,
): string {
  if (envUrl && envUrl.trim().length > 0) {
    return envUrl.trim();
  }
  const wsProtocol = protocol === "https:" ? "wss:" : "ws:";
  return `${wsProtocol}//${host}/ws`;
}

export function resolveOnlineWsUrl(): string {
  const envUrl = import.meta.env.VITE_WS_URL as string | undefined;
  return resolveOnlineWsUrlFrom(envUrl, window.location.protocol, window.location.host);
}

export function buildOnlineInviteUrl(pageUrl: string, roomCode: string, lanHost?: string): string | null {
  const url = new URL(pageUrl);
  if (isLoopbackHost(url.hostname)) {
    if (!lanHost) return null;
    url.hostname = lanHost;
  }
  url.search = new URLSearchParams({ room: roomCode }).toString();
  url.hash = "";
  return url.href;
}

export function loadSavedOnlineSession(): SavedOnlineSession | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.roomCode === "string" &&
      typeof parsed.reconnectToken === "string" &&
      (parsed.seat === 0 || parsed.seat === 1)
    ) {
      return {
        roomCode: parsed.roomCode,
        reconnectToken: parsed.reconnectToken,
        seat: parsed.seat,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveOnlineSession(data: SavedOnlineSession): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors in private browsing modes
  }
}

export function clearSavedOnlineSession(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface OnlineClientHandlers {
  readonly onConnectionChange: (state: OnlineConnectionState) => void;
  readonly onMessage: (msg: ServerToClientMessage) => void;
  readonly onConnectionError: (message: string) => void;
}

export interface OnlineClient {
  createRoom(playerName: string, settings: RoomSettings): void;
  joinRoom(roomCode: string, playerName: string): void;
  reconnectSaved(saved: SavedOnlineSession): void;
  send(msg: ClientToServerMessage): boolean;
  leaveAndDisconnect(): void;
  dispose(): void;
}

export function createOnlineClient(handlers: OnlineClientHandlers): OnlineClient {
  let ws: WebSocket | null = null;
  let state: OnlineConnectionState = "disconnected";
  let activeSession: SavedOnlineSession | null = null;
  let pendingInitialMessage: ClientToServerMessage | null = null;
  let manualClose = false;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let awaitingPong = false;

  const setState = (next: OnlineConnectionState) => {
    if (state !== next) {
      state = next;
      handlers.onConnectionChange(next);
    }
  };

  const stopTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    awaitingPong = false;
  };

  const closeSocket = () => {
    stopTimers();
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      ws = null;
    }
  };

  const openSocket = (isReconnect: boolean) => {
    closeSocket();
    manualClose = false;
    setState(isReconnect ? "reconnecting" : "connecting");

    const url = resolveOnlineWsUrl();
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      pendingInitialMessage = null;
      setState("disconnected");
      handlers.onConnectionError(
        "无法建立 WebSocket 连接：请在本机运行 npm run lan 启动局域网主机，并通过局域网地址访问。",
      );
      return;
    }

    ws = socket;
    let openedOnce = false;

    socket.onopen = () => {
      if (ws !== socket) return;
      openedOnce = true;
      awaitingPong = false;
      if (!isReconnect) setState("connected");

      if (pendingInitialMessage) {
        socket.send(JSON.stringify(pendingInitialMessage));
        pendingInitialMessage = null;
      } else if (activeSession) {
        socket.send(
          JSON.stringify({
            type: "reconnect",
            roomCode: activeSession.roomCode,
            reconnectToken: activeSession.reconnectToken,
          } satisfies ClientToServerMessage),
        );
      }

      heartbeatTimer = window.setInterval(() => {
        if (ws !== socket || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        if (awaitingPong) {
          // Half-open TCP drop detected: force close so onclose triggers clean reconnect
          socket.close();
          return;
        }
        awaitingPong = true;
        socket.send(JSON.stringify({ type: "ping", t: Date.now() } satisfies ClientToServerMessage));
      }, HEARTBEAT_INTERVAL_MS);
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      try {
        const raw: unknown = JSON.parse(String(event.data));
        if (!isRecord(raw) || typeof raw.type !== "string") {
          return;
        }
        const msg = raw as unknown as ServerToClientMessage;
        if (msg.type === "pong") {
          awaitingPong = false;
          handlers.onMessage(msg);
          return;
        }
        if (msg.type === "room_joined") {
          activeSession = {
            roomCode: msg.roomCode,
            reconnectToken: msg.reconnectToken,
            seat: msg.seat,
          };
          saveOnlineSession(activeSession);
          reconnectAttempt = 0;
          setState("connected");
        } else if (msg.type === "error" && FATAL_SESSION_ERROR_CODES.has(msg.code)) {
          activeSession = null;
          pendingInitialMessage = null;
          manualClose = true;
          clearSavedOnlineSession();
          closeSocket();
          setState("disconnected");
        }
        handlers.onMessage(msg);
      } catch {
        // Ignore malformed payloads
      }
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      if (!openedOnce && !activeSession) {
        handlers.onConnectionError(
          "无法连接到联机服务端：请确认已运行 npm run lan 启动局域网主机，并通过终端打印的局域网地址（如 http://192.168.x.x:3000）打开网页。",
        );
      }
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      stopTimers();
      ws = null;
      if (manualClose) {
        pendingInitialMessage = null;
        setState("disconnected");
        return;
      }

      if (activeSession) {
        if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
          activeSession = null;
          pendingInitialMessage = null;
          clearSavedOnlineSession();
          setState("disconnected");
          handlers.onConnectionError("重连已超时（服务端可能已关闭或超过保留时间），请返回后重新创建或加入房间。");
          return;
        }
        setState("reconnecting");
        const delay =
          RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(() => {
          openSocket(true);
        }, delay);
      } else {
        pendingInitialMessage = null;
        setState("disconnected");
      }
    };
  };

  return {
    createRoom(playerName: string, settings: RoomSettings): void {
      reconnectAttempt = 0;
      activeSession = null;
      clearSavedOnlineSession();
      pendingInitialMessage = { type: "create_room", playerName, settings };
      openSocket(false);
    },
    joinRoom(roomCode: string, playerName: string): void {
      reconnectAttempt = 0;
      activeSession = null;
      clearSavedOnlineSession();
      pendingInitialMessage = { type: "join_room", roomCode, playerName };
      openSocket(false);
    },
    reconnectSaved(saved: SavedOnlineSession): void {
      reconnectAttempt = 0;
      activeSession = saved;
      pendingInitialMessage = {
        type: "reconnect",
        roomCode: saved.roomCode,
        reconnectToken: saved.reconnectToken,
      };
      openSocket(true);
    },
    send(msg: ClientToServerMessage): boolean {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
        return true;
      }
      return false;
    },
    leaveAndDisconnect(): void {
      manualClose = true;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "leave_room" } satisfies ClientToServerMessage));
      }
      activeSession = null;
      pendingInitialMessage = null;
      reconnectAttempt = 0;
      clearSavedOnlineSession();
      closeSocket();
      setState("disconnected");
    },
    dispose(): void {
      manualClose = true;
      pendingInitialMessage = null;
      closeSocket();
    },
  };
}
