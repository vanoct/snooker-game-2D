import type { MatchPhase, MatchState, PlayerSeat } from "../core/types";
import type { OnlineConnectionState } from "../net/onlineClient";

export interface OnlineMatchBarMeta {
  readonly roomCode: string;
  readonly mySeat: PlayerSeat;
  readonly connectionState: OnlineConnectionState;
  readonly opponentConnected: boolean;
  readonly opponentLeftRoom: boolean;
}

interface MatchScoreBarProps {
  readonly phase: MatchPhase;
  readonly match: MatchState;
  readonly effectiveMuted: boolean;
  readonly volume: number;
  readonly isToolbarOpen: boolean;
  readonly activeGuidelineLabel: string;
  readonly onlineMeta?: OnlineMatchBarMeta;
  readonly onToggleMute: () => void;
  readonly onVolumeChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  readonly onToggleToolbar: () => void;
  readonly onRequestConcede: () => void;
  readonly onRequestExitToPractice: () => void;
}

export function MatchScoreBar({
  phase,
  match,
  effectiveMuted,
  volume,
  isToolbarOpen,
  activeGuidelineLabel,
  onlineMeta,
  onToggleMute,
  onVolumeChange,
  onToggleToolbar,
  onRequestConcede,
  onRequestExitToPractice,
}: MatchScoreBarProps) {
  const activeIndicatorSeat =
    phase === "FOUL_DECISION" && match.pendingFoulDecision
      ? match.pendingFoulDecision.decisionSeat
      : match.activeSeat;
  const baseCanConcede =
    phase !== "SIMULATING" && phase !== "FRAME_OVER" && phase !== "MATCH_OVER";
  const canConcede = onlineMeta
    ? baseCanConcede &&
      onlineMeta.connectionState === "connected" &&
      onlineMeta.mySeat === activeIndicatorSeat
    : baseCanConcede;

  return (
    <header className="top-bar match-top-bar">
      <div className="status-group match-bar-actions">
        {onlineMeta && (
          <span
            className={`online-room-chip ${onlineMeta.connectionState !== "connected" ? "is-warn" : ""}`}
            title={`联机房间号 ${onlineMeta.roomCode}`}
          >
            {onlineMeta.connectionState === "reconnecting"
              ? "重连中…"
              : onlineMeta.connectionState === "connecting"
                ? "连接中…"
                : onlineMeta.connectionState === "disconnected"
                  ? "已断线"
                  : `房号 ${onlineMeta.roomCode}`}
          </span>
        )}

        <button
          type="button"
          className="concede-btn"
          disabled={!canConcede}
          onClick={(event) => {
            event.currentTarget.blur();
            onRequestConcede();
          }}
          title={
            onlineMeta && onlineMeta.mySeat !== activeIndicatorSeat
              ? "仅轮到你击球或决策时可主动认输本局"
              : "当前球手主动认输本局（Concede Frame）"
          }
        >
          认输本局
        </button>

        <div className="audio-control" aria-label="音效控制">
          <button
            type="button"
            className={`mute-btn ${effectiveMuted ? "is-muted" : ""}`}
            onClick={onToggleMute}
            title={effectiveMuted ? "取消静音" : "静音"}
            aria-label={effectiveMuted ? "取消静音" : "静音"}
            aria-pressed={effectiveMuted}
          >
            {effectiveMuted ? "静音" : "音效"}
          </button>
          <input
            type="range"
            className="volume-slider"
            min={0}
            max={100}
            step={5}
            value={effectiveMuted ? 0 : Math.round(volume * 100)}
            onChange={onVolumeChange}
            onPointerUp={(event) => event.currentTarget.blur()}
            aria-label="主音量"
          />
        </div>

        <button
          type="button"
          className={`toolbar-toggle-btn ${isToolbarOpen ? "is-open" : ""}`}
          onClick={(event) => {
            event.currentTarget.blur();
            onToggleToolbar();
          }}
          aria-expanded={isToolbarOpen}
          aria-controls="collapsible-practice-toolbar"
        >
          工具栏 · {activeGuidelineLabel} {isToolbarOpen ? "▴" : "▾"}
        </button>

        <button
          type="button"
          className="reset-btn"
          onClick={(event) => {
            event.currentTarget.blur();
            onRequestExitToPractice();
          }}
        >
          {onlineMeta ? "退出房间" : "返回练球"}
        </button>
      </div>
    </header>
  );
}
