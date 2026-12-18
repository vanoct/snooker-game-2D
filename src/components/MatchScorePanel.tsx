import { ballKindLabelZh } from "../core/rules";
import type {
  MatchPhase,
  MatchState,
  PottedBallCounts,
  PottedBallKind,
} from "../core/types";
import type { OnlineMatchBarMeta } from "./MatchScoreBar";

interface MatchScorePanelProps {
  readonly phase: MatchPhase;
  readonly match: MatchState;
  readonly ballOnLabel: string;
  readonly ballOnDotClass: string;
  readonly onlineMeta?: OnlineMatchBarMeta;
}

const POTTED_BALL_ORDER: readonly PottedBallKind[] = [
  "red",
  "yellow",
  "green",
  "brown",
  "blue",
  "pink",
  "black",
];

function PottedBallChips({ counts }: { readonly counts?: PottedBallCounts }) {
  if (!counts) {
    return null;
  }
  const pottedKinds = POTTED_BALL_ORDER.filter((kind) => counts[kind] > 0);
  if (pottedKinds.length === 0) {
    return null;
  }
  return (
    <div className="match-side-potted-row" aria-label="本局进球种类">
      {pottedKinds.map((kind) => (
        <span
          key={kind}
          className={`potted-ball-chip kind-${kind}`}
          title={`${ballKindLabelZh(kind)} ×${counts[kind]}`}
        >
          ×{counts[kind]}
        </span>
      ))}
    </div>
  );
}

export function MatchScorePanel({
  phase,
  match,
  ballOnLabel,
  ballOnDotClass,
  onlineMeta,
}: MatchScorePanelProps) {
  const [p0, p1] = match.players;
  const activeIndicatorSeat =
    phase === "FOUL_DECISION" && match.pendingFoulDecision
      ? match.pendingFoulDecision.decisionSeat
      : match.activeSeat;
  const isSeatHighlighted = (seat: number) =>
    activeIndicatorSeat === seat && phase !== "FRAME_OVER" && phase !== "MATCH_OVER";

  return (
    <aside className="match-score-rail" aria-label="双人对局计分板">
      <div className="match-score-panel">
        <div className="match-side-frames-row">
          <span className="frames-score-pill" title={`第 ${match.frameNumber} 局 · BO${match.bestOf}`}>
            ({p0.framesWon}) · {match.bestOf === 1 ? "单局" : `BO${match.bestOf}`} · ({p1.framesWon})
          </span>
        </div>

        <div className={`match-side-player seat-0 ${isSeatHighlighted(0) ? "is-active" : ""}`}>
          <div className="match-side-player-top">
            <div className="match-side-player-head">
              <span className="player-turn-dot" />
              <span className="player-name" title={p0.name}>
                {p0.name}
              </span>
              {onlineMeta?.mySeat === 0 && <em className="player-you-tag">你</em>}
              {onlineMeta && onlineMeta.mySeat === 1 && !onlineMeta.opponentConnected && (
                <span className="online-offline-tag">{onlineMeta.opponentLeftRoom ? "已退出" : "断线"}</span>
              )}
            </div>
            <PottedBallChips counts={p0.pottedBallCounts} />
          </div>
          <div className="match-side-player-score-row">
            <strong className="player-frame-score">{p0.frameScore}</strong>
          </div>
          <div className="match-side-player-stats">
            <div className="match-side-break-row" title={`整场最高单杆：${p0.matchHighestBreak}`}>
              <span className="match-side-break-label">单杆最高</span>
              <strong className="match-side-break-value">{p0.matchHighestBreak}</strong>
            </div>
            <div
              className={`match-side-break-row is-current ${p0.currentBreak > 0 ? "is-hot" : ""}`}
              title={`当前单杆得分：${p0.currentBreak}`}
            >
              <span className="match-side-break-label">当前单杆</span>
              <strong className="match-side-break-value">{p0.currentBreak}</strong>
            </div>
          </div>
        </div>

        <div
          className={`match-side-player seat-1 ${isSeatHighlighted(1) ? "is-active" : ""}`}
        >
          <div className="match-side-player-top">
            <div className="match-side-player-head">
              <span className="player-turn-dot" />
              <span className="player-name" title={p1.name}>
                {p1.name}
              </span>
              {onlineMeta?.mySeat === 1 && <em className="player-you-tag">你</em>}
              {onlineMeta && onlineMeta.mySeat === 0 && !onlineMeta.opponentConnected && (
                <span className="online-offline-tag">{onlineMeta.opponentLeftRoom ? "已退出" : "断线"}</span>
              )}
            </div>
            <PottedBallChips counts={p1.pottedBallCounts} />
          </div>
          <div className="match-side-player-score-row">
            <strong className="player-frame-score">{p1.frameScore}</strong>
          </div>
          <div className="match-side-player-stats">
            <div className="match-side-break-row" title={`整场最高单杆：${p1.matchHighestBreak}`}>
              <span className="match-side-break-label">单杆最高</span>
              <strong className="match-side-break-value">{p1.matchHighestBreak}</strong>
            </div>
            <div
              className={`match-side-break-row is-current ${p1.currentBreak > 0 ? "is-hot" : ""}`}
              title={`当前单杆得分：${p1.currentBreak}`}
            >
              <span className="match-side-break-label">当前单杆</span>
              <strong className="match-side-break-value">{p1.currentBreak}</strong>
            </div>
          </div>
        </div>

        <div className="match-side-meta">
          <span
            className={`ball-on-pill side-ball-on-pill ${match.isRespottedBlack ? "is-respotted" : ""} ${match.isFreeBallActive ? "is-free-ball" : ""}`}
          >
            <span className={`ball-dot ${ballOnDotClass}`} />
            {ballOnLabel}
          </span>
          <span className="metric-chip side-metric-chip">
            剩 <strong>{match.remainingPoints}</strong>
          </span>
          {match.snookers.isRequired && (
            <span
              className="snookers-pill side-snookers-pill"
              title={`落后 ${match.snookers.pointsBehind} 分，至少需要 ${match.snookers.snookersRequired} 杆斯诺克追平`}
            >
              超分 · 需 {match.snookers.snookersRequired} 杆
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
