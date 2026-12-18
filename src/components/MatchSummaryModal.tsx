import type { FrameResultSummary, MatchPhase, MatchState } from "../core/types";

export interface OnlineSummaryReadyState {
  readonly myReady: boolean;
  readonly opponentReady: boolean;
  readonly opponentConnected: boolean;
  readonly opponentLeftRoom: boolean;
  readonly isConnected: boolean;
}

interface MatchSummaryModalProps {
  readonly phase: MatchPhase;
  readonly match: MatchState;
  readonly onlineReady?: OnlineSummaryReadyState;
  readonly onStartNextFrame: () => void;
  readonly onRematch: () => void;
  readonly onOpenNewSetup: () => void;
  readonly onExitToPractice: () => void;
}

const REASON_LABELS: Record<FrameResultSummary["reason"], string> = {
  cleared: "清台决胜",
  "respotted-black": "平分争黑决胜",
  conceded: "对手认输本局",
};

export function MatchSummaryModal({
  phase,
  match,
  onlineReady,
  onStartNextFrame,
  onRematch,
  onOpenNewSetup,
  onExitToPractice,
}: MatchSummaryModalProps) {
  if (phase !== "FRAME_OVER" && phase !== "MATCH_OVER") {
    return null;
  }
  const summary = match.lastFrameSummary;
  if (!summary) {
    return null;
  }

  const [p0, p1] = match.players;
  const isMatchOver = phase === "MATCH_OVER";
  const frameWinner = match.players[summary.winnerSeat];
  const matchWinner =
    match.matchWinnerSeat !== null ? match.players[match.matchWinnerSeat] : frameWinner;
  const nextBreaker = match.players[match.breakerSeat === 0 ? 1 : 0];

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="match-modal summary-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isMatchOver ? "整场对局战报" : "单局战报"}
      >
        <div className="match-modal-header">
          <h2>
            {isMatchOver
              ? `对局结束 · ${matchWinner.name} 获胜！`
              : `第 ${summary.frameNumber} 局结束 · ${frameWinner.name} 赢下本局`}
          </h2>
          <span className="summary-reason-pill">{REASON_LABELS[summary.reason]}</span>
        </div>

        <div className="summary-headline-score">
          <div className="summary-side">
            <span className="summary-side-name">{p0.name}</span>
            <strong className="summary-side-frames">{p0.framesWon}</strong>
          </div>
          <span className="summary-vs">
            {match.bestOf === 1 ? "单局赛" : `BO${match.bestOf}（先胜 ${match.framesToWin} 局）`}
          </span>
          <div className="summary-side is-right">
            <strong className="summary-side-frames">{p1.framesWon}</strong>
            <span className="summary-side-name">{p1.name}</span>
          </div>
        </div>

        <div className="summary-stats-table">
          <div className="summary-stat-row is-head">
            <span>{p0.name}</span>
            <span>统计项目</span>
            <span>{p1.name}</span>
          </div>
          <div className="summary-stat-row">
            <strong>{summary.scores[0]}</strong>
            <span>本局得分</span>
            <strong>{summary.scores[1]}</strong>
          </div>
          <div className="summary-stat-row">
            <strong>{summary.highestBreaks[0]}</strong>
            <span>本局最高单杆</span>
            <strong>{summary.highestBreaks[1]}</strong>
          </div>
          <div className="summary-stat-row">
            <strong>{p0.matchHighestBreak}</strong>
            <span>整场最高单杆</span>
            <strong>{p1.matchHighestBreak}</strong>
          </div>
          <div className="summary-stat-row">
            <strong>{p0.matchFoulPointsConceded}</strong>
            <span>累计犯规失分</span>
            <strong>{p1.matchFoulPointsConceded}</strong>
          </div>
        </div>

        {match.frameHistory.length > 1 && (
          <div className="summary-history-list">
            {match.frameHistory.map((item) => (
              <span key={item.frameNumber} className="summary-history-chip">
                第 {item.frameNumber} 局：{item.scores[0]} : {item.scores[1]}（
                {match.players[item.winnerSeat].name}胜）
              </span>
            ))}
          </div>
        )}

        <div className="match-modal-actions">
          {onlineReady ? (
            !isMatchOver ? (
              <button
                type="button"
                className="foul-btn free-ball"
                disabled={
                  !onlineReady.isConnected || onlineReady.myReady || !onlineReady.opponentConnected
                }
                onClick={onStartNextFrame}
              >
                {onlineReady.opponentLeftRoom
                  ? "对手已退出房间"
                  : !onlineReady.isConnected
                    ? "网络重连中，请稍候…"
                    : !onlineReady.opponentConnected
                      ? "对手离线，等待重连…"
                      : onlineReady.myReady
                        ? "已准备，等待对手确认…"
                        : onlineReady.opponentReady
                          ? `对手已准备 · 点击开始第 ${match.frameNumber + 1} 局`
                          : `准备开始第 ${match.frameNumber + 1} 局（${nextBreaker.name} 开球）`}
              </button>
            ) : (
              <button
                type="button"
                className="foul-btn free-ball"
                disabled={
                  !onlineReady.isConnected || onlineReady.myReady || !onlineReady.opponentConnected
                }
                onClick={onRematch}
              >
                {onlineReady.opponentLeftRoom
                  ? "对手已退出房间"
                  : !onlineReady.isConnected
                    ? "网络重连中，请稍候…"
                    : !onlineReady.opponentConnected
                      ? "对手离线，无法再来一场"
                      : onlineReady.myReady
                        ? "已请求再来一场，等待对手同意…"
                        : onlineReady.opponentReady
                          ? "对手邀请再来一场 · 点击同意开局"
                          : "请求再来一场（同配置）"}
              </button>
            )
          ) : !isMatchOver ? (
            <button type="button" className="foul-btn free-ball" onClick={onStartNextFrame}>
              开始第 {match.frameNumber + 1} 局（{nextBreaker.name} 开球）
            </button>
          ) : (
            <>
              <button type="button" className="foul-btn free-ball" onClick={onRematch}>
                再来一场（同配置）
              </button>
              <button type="button" className="foul-btn miss" onClick={onOpenNewSetup}>
                修改对局设置
              </button>
            </>
          )}
          <button type="button" className="foul-btn primary" onClick={onExitToPractice}>
            {onlineReady ? "退出房间" : "返回单人练球"}
          </button>
        </div>
      </section>
    </div>
  );
}
