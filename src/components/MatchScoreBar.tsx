import type { MatchPhase, MatchState } from "../core/types";

interface MatchScoreBarProps {
  readonly phase: MatchPhase;
  readonly match: MatchState;
  readonly ballOnLabel: string;
  readonly ballOnDotClass: string;
  readonly effectiveMuted: boolean;
  readonly volume: number;
  readonly isToolbarOpen: boolean;
  readonly activeGuidelineLabel: string;
  readonly onToggleMute: () => void;
  readonly onVolumeChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  readonly onToggleToolbar: () => void;
  readonly onRequestConcede: () => void;
  readonly onRequestExitToPractice: () => void;
}

export function MatchScoreBar({
  phase,
  match,
  ballOnLabel,
  ballOnDotClass,
  effectiveMuted,
  volume,
  isToolbarOpen,
  activeGuidelineLabel,
  onToggleMute,
  onVolumeChange,
  onToggleToolbar,
  onRequestConcede,
  onRequestExitToPractice,
}: MatchScoreBarProps) {
  const [p0, p1] = match.players;
  const activeIndicatorSeat =
    phase === "FOUL_DECISION" && match.pendingFoulDecision
      ? match.pendingFoulDecision.decisionSeat
      : match.activeSeat;
  const canConcede =
    phase !== "SIMULATING" && phase !== "FRAME_OVER" && phase !== "MATCH_OVER";

  return (
    <header className="top-bar match-top-bar">
      <div className="match-scoreboard" aria-label="双人对局计分板">
        <div
          className={`player-score-card seat-0 ${activeIndicatorSeat === 0 && phase !== "FRAME_OVER" && phase !== "MATCH_OVER" ? "is-active" : ""}`}
        >
          <span className="player-turn-dot" />
          <span className="player-name" title={p0.name}>
            {p0.name}
          </span>
          {p0.currentBreak > 0 && (
            <span className="player-break-chip">单杆 {p0.currentBreak}</span>
          )}
          <strong className="player-frame-score">{p0.frameScore}</strong>
        </div>

        <div className="match-center-meta">
          <span className="frames-score-pill" title={`第 ${match.frameNumber} 局 · BO${match.bestOf}`}>
            ({p0.framesWon}) · {match.bestOf === 1 ? "单局" : `BO${match.bestOf}`} · ({p1.framesWon})
          </span>
          <span
            className={`ball-on-pill ${match.isRespottedBlack ? "is-respotted" : ""} ${match.isFreeBallActive ? "is-free-ball" : ""}`}
          >
            <span className={`ball-dot ${ballOnDotClass}`} />
            {ballOnLabel}
          </span>
          <span className="metric-chip">
            剩 <strong>{match.remainingPoints}</strong>
          </span>
          {match.snookers.isRequired && (
            <span
              className="snookers-pill"
              title={`落后 ${match.snookers.pointsBehind} 分，至少需要 ${match.snookers.snookersRequired} 杆斯诺克追平`}
            >
              超分 · 需 {match.snookers.snookersRequired} 杆
            </span>
          )}
        </div>

        <div
          className={`player-score-card seat-1 is-right ${activeIndicatorSeat === 1 && phase !== "FRAME_OVER" && phase !== "MATCH_OVER" ? "is-active" : ""}`}
        >
          <strong className="player-frame-score">{p1.frameScore}</strong>
          {p1.currentBreak > 0 && (
            <span className="player-break-chip">单杆 {p1.currentBreak}</span>
          )}
          <span className="player-name" title={p1.name}>
            {p1.name}
          </span>
          <span className="player-turn-dot" />
        </div>
      </div>

      <div className="status-group match-bar-actions">
        <button
          type="button"
          className="concede-btn"
          disabled={!canConcede}
          onClick={(event) => {
            event.currentTarget.blur();
            onRequestConcede();
          }}
          title="当前球手主动认输本局（Concede Frame）"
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
          返回练球
        </button>
      </div>
    </header>
  );
}
