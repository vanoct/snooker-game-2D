import type {
  ColorBallKind,
  CueTipOffset,
  MatchBestOf,
  MatchFoulDecisionAction,
  MatchOpeningChoice,
  MatchSnapshot,
  PlayerSeat,
  StrikeInput,
} from "../core/types";

export type OnlineGuidelineLevel = "practice" | "standard" | "hardcore";

export interface RoomSettings {
  readonly bestOf: MatchBestOf;
  readonly openingChoice: MatchOpeningChoice;
  readonly guidelineLevel: OnlineGuidelineLevel;
}

export interface RoomSeatSummary {
  readonly seat: PlayerSeat;
  readonly name: string;
  readonly connected: boolean;
  readonly leftRoom?: boolean;
  readonly readyForNext: boolean;
}

export interface RoomStatePayload {
  readonly roomCode: string;
  readonly status: "waiting" | "playing";
  readonly settings: RoomSettings;
  readonly seats: readonly [RoomSeatSummary | null, RoomSeatSummary | null];
  readonly snapshot: MatchSnapshot | null;
  readonly shotSeq: number;
}

export type ClientToServerMessage =
  | {
      readonly type: "create_room";
      readonly playerName: string;
      readonly settings: RoomSettings;
    }
  | {
      readonly type: "join_room";
      readonly roomCode: string;
      readonly playerName: string;
    }
  | {
      readonly type: "reconnect";
      readonly roomCode: string;
      readonly reconnectToken: string;
    }
  | {
      readonly type: "aim_sync";
      readonly angleRad: number;
      readonly power: number;
      readonly isLocked: boolean;
      readonly tipOffset: CueTipOffset;
    }
  | {
      readonly type: "placement_sync";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "place_cue_ball";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "nominate_color";
      readonly color: ColorBallKind;
    }
  | {
      readonly type: "nominate_free_ball";
      readonly ballId: number;
    }
  | {
      readonly type: "strike";
      readonly shot: StrikeInput;
    }
  | {
      readonly type: "foul_decision";
      readonly action: MatchFoulDecisionAction;
    }
  | {
      readonly type: "concede_frame";
    }
  | {
      readonly type: "ready_next_frame";
    }
  | {
      readonly type: "request_rematch";
    }
  | {
      readonly type: "leave_room";
    }
  | {
      readonly type: "ping";
      readonly t: number;
    };

export type ServerToClientMessage =
  | {
      readonly type: "room_joined";
      readonly roomCode: string;
      readonly seat: PlayerSeat;
      readonly reconnectToken: string;
      readonly room: RoomStatePayload;
      readonly lanInviteHosts?: readonly string[];
    }
  | {
      readonly type: "room_updated";
      readonly room: RoomStatePayload;
    }
  | {
      readonly type: "opponent_aim";
      readonly seat: PlayerSeat;
      readonly angleRad: number;
      readonly power: number;
      readonly isLocked: boolean;
      readonly tipOffset: CueTipOffset;
    }
  | {
      readonly type: "opponent_placement";
      readonly seat: PlayerSeat;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "shot_started";
      readonly shotSeq: number;
      readonly strikerSeat: PlayerSeat;
      readonly shot: StrikeInput;
      readonly preShotSnapshot: MatchSnapshot;
    }
  | {
      readonly type: "shot_settled";
      readonly shotSeq: number;
      readonly room: RoomStatePayload;
    }
  | {
      readonly type: "opponent_connection";
      readonly seat: PlayerSeat;
      readonly connected: boolean;
      readonly leftRoom?: boolean;
    }
  | {
      readonly type: "error";
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly type: "pong";
      readonly t: number;
    };

export type OpponentPreviewMessage = Extract<
  ServerToClientMessage,
  { type: "opponent_aim" | "opponent_placement" }
>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}
