import { useEffect, useRef, useState } from "react";
import type { MatchBestOf, MatchOpeningChoice } from "../core/types";
import { buildOnlineInviteUrl, type OnlineConnectionState } from "../net/onlineClient";
import { normalizeRoomCode, type OnlineGuidelineLevel, type RoomSettings, type RoomStatePayload } from "../shared/protocol";

function copyTextWithFallback(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackExecCopy(text));
  }
  return Promise.resolve(fallbackExecCopy(text));
}

function fallbackExecCopy(text: string): boolean {
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface OnlineLobbyModalProps {
  readonly initialTab: "create" | "join";
  readonly initialRoomCode: string;
  readonly connectionState: OnlineConnectionState;
  readonly waitingRoom: RoomStatePayload | null;
  readonly lanInviteHosts: readonly string[];
  readonly errorText: string | null;
  readonly onCreateRoom: (playerName: string, settings: RoomSettings) => void;
  readonly onJoinRoom: (roomCode: string, playerName: string) => void;
  readonly onCancel: () => void;
}

const BEST_OF_OPTIONS: readonly { readonly value: MatchBestOf; readonly label: string }[] = [
  { value: 1, label: "单局 (BO1)" },
  { value: 3, label: "三局两胜 (BO3)" },
  { value: 5, label: "五局三胜 (BO5)" },
];

const GUIDELINE_OPTIONS: readonly { readonly value: OnlineGuidelineLevel; readonly label: string }[] = [
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准（推荐）" },
  { value: "hardcore", label: "硬核" },
];

export function OnlineLobbyModal({
  initialTab,
  initialRoomCode,
  connectionState,
  waitingRoom,
  lanInviteHosts,
  errorText,
  onCreateRoom,
  onJoinRoom,
  onCancel,
}: OnlineLobbyModalProps) {
  const [tab, setTab] = useState<"create" | "join">(initialTab);
  const [playerName, setPlayerName] = useState<string>(initialTab === "join" ? "挑战者" : "房主");
  const [roomCode, setRoomCode] = useState<string>(normalizeRoomCode(initialRoomCode));
  const [bestOf, setBestOf] = useState<MatchBestOf>(1);
  const [openingChoice, setOpeningChoice] = useState<MatchOpeningChoice>("random");
  const [guidelineLevel, setGuidelineLevel] = useState<OnlineGuidelineLevel>("standard");
  const [copied, setCopied] = useState<boolean>(false);
  const [selectedLanHost, setSelectedLanHost] = useState<string>("");
  const copyTimerRef = useRef<number | null>(null);
  const inviteInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isReconnecting = connectionState === "reconnecting";
  const isBusy = connectionState === "connecting" || isReconnecting;

  if (waitingRoom && waitingRoom.status === "waiting") {
    const lanHost = lanInviteHosts.includes(selectedLanHost) ? selectedLanHost : lanInviteHosts[0];
    const inviteUrl = buildOnlineInviteUrl(window.location.href, waitingRoom.roomCode, lanHost);
    const waitingConnLabel =
      connectionState === "connected"
        ? "已连接主机"
        : connectionState === "reconnecting"
          ? "重连中…"
          : connectionState === "connecting"
            ? "连接中…"
            : "已断线";

    const handleCopyInvite = async () => {
      if (inviteUrl === null) return;
      const ok = await copyTextWithFallback(inviteUrl);
      if (!ok && inviteInputRef.current) {
        inviteInputRef.current.focus();
        inviteInputRef.current.select();
      }
      setCopied(ok);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (ok) {
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 2000);
      }
    };

    return (
      <div className="modal-backdrop" role="presentation">
        <section
          className="match-modal online-modal"
          role="dialog"
          aria-modal="true"
          aria-label="联机房间等待中"
        >
          <div className="match-modal-header">
            <h2>房间已创建 · 等待对手加入</h2>
            <span
              className={`online-conn-pill ${connectionState === "connected" ? "connected" : "is-warn"}`}
            >
              {waitingConnLabel}
            </span>
          </div>

          <div className="room-code-box">
            <span className="room-code-label">4 位房间号（发给同一局域网好友）</span>
            <strong className="room-code-value">{waitingRoom.roomCode}</strong>
            {lanInviteHosts.length > 1 && (
              <label className="match-field">
                <span>局域网地址</span>
                <select value={lanHost} onChange={(event) => {
                  setSelectedLanHost(event.target.value);
                  setCopied(false);
                }}>
                  {lanInviteHosts.map((host) => <option key={host} value={host}>{host}</option>)}
                </select>
              </label>
            )}
            {inviteUrl && (
              <div className="invite-link-row">
                <input
                  ref={inviteInputRef}
                  type="text"
                  aria-label="邀请链接"
                  readOnly
                  value={inviteUrl}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <button type="button" className="foul-btn free-ball" onClick={handleCopyInvite}>
                  {copied ? "已复制链接" : "复制邀请链接"}
                </button>
              </div>
            )}
          </div>

          <p className="match-modal-note">
            赛制：{waitingRoom.settings.bestOf === 1 ? "单局 (BO1)" : `BO${waitingRoom.settings.bestOf}`} ·
            辅助线：{waitingRoom.settings.guidelineLevel === "practice" ? "练习" : waitingRoom.settings.guidelineLevel === "standard" ? "标准" : "硬核"} ·
            {inviteUrl
              ? "好友可打开邀请链接并确认加入房间。"
              : "请让好友打开终端打印的局域网地址，再输入上方房号加入。"}
          </p>

          <div className="match-modal-actions">
            <button type="button" className="foul-btn danger" onClick={onCancel}>
              取消等待并关闭房间
            </button>
          </div>
        </section>
      </div>
    );
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = playerName.trim().slice(0, 16) || (tab === "create" ? "玩家 1" : "玩家 2");
    if (tab === "create") {
      onCreateRoom(cleanName, { bestOf, openingChoice, guidelineLevel });
    } else {
      const cleanCode = normalizeRoomCode(roomCode);
      if (cleanCode.length < 4) return;
      onJoinRoom(cleanCode, cleanName);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <form
        className="match-modal online-modal"
        role="dialog"
        aria-modal="true"
        aria-label="联机双人对局大厅"
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="match-modal-header">
          <h2>局域网 / 联机双人对局</h2>
          <span className="match-modal-sub">跨设备双端实时对抗 · 服务端权威防漂移</span>
        </div>

        <div className="match-option-row">
          <button
            type="button"
            className={`match-option-btn ${tab === "create" ? "active" : ""}`}
            onClick={() => setTab("create")}
          >
            创建房间
          </button>
          <button
            type="button"
            className={`match-option-btn ${tab === "join" ? "active" : ""}`}
            onClick={() => setTab("join")}
          >
            输入房号加入
          </button>
        </div>

        <label className="match-field">
          <span>你的昵称</span>
          <input
            type="text"
            maxLength={16}
            value={playerName}
            onChange={(event) => setPlayerName(event.target.value)}
            placeholder={tab === "create" ? "房主" : "挑战者"}
          />
        </label>

        {tab === "join" ? (
          <label className="match-field">
            <span>4 位房间号</span>
            <input
              type="text"
              maxLength={6}
              className="room-code-input"
              value={roomCode}
              onChange={(event) => setRoomCode(normalizeRoomCode(event.target.value))}
              placeholder="例如 8K4P"
              autoFocus
            />
          </label>
        ) : (
          <>
            <div className="match-field">
              <span>赛制局数</span>
              <div className="match-option-row">
                {BEST_OF_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`match-option-btn ${bestOf === opt.value ? "active" : ""}`}
                    onClick={() => setBestOf(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="match-field">
              <span>首局开球权</span>
              <div className="match-option-row">
                <button
                  type="button"
                  className={`match-option-btn ${openingChoice === 0 ? "active" : ""}`}
                  onClick={() => setOpeningChoice(0)}
                >
                  房主先开
                </button>
                <button
                  type="button"
                  className={`match-option-btn ${openingChoice === 1 ? "active" : ""}`}
                  onClick={() => setOpeningChoice(1)}
                >
                  挑战者先开
                </button>
                <button
                  type="button"
                  className={`match-option-btn ${openingChoice === "random" ? "active" : ""}`}
                  onClick={() => setOpeningChoice("random")}
                >
                  随机掷币
                </button>
              </div>
            </div>

            <div className="match-field">
              <span>双方统一辅助线档位</span>
              <div className="match-option-row">
                {GUIDELINE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`match-option-btn ${guidelineLevel === opt.value ? "active" : ""}`}
                    onClick={() => setGuidelineLevel(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {errorText && <p className="online-error-box" role="alert">{errorText}</p>}

        <p className="match-modal-note">
          局域网联机说明：主机电脑运行 <code>npm run lan</code> 后，同一 Wi-Fi 下另一台设备打开终端打印的局域网地址即可加入。
        </p>

        <div className="match-modal-actions">
          <button type="button" className="foul-btn primary" onClick={onCancel}>
            取消
          </button>
          <button
            type="submit"
            className="foul-btn free-ball"
            disabled={isBusy || (tab === "join" && normalizeRoomCode(roomCode).length < 4)}
          >
            {isReconnecting ? "重连中…" : isBusy ? "连接中…" : tab === "create" ? "创建房间" : "加入房间"}
          </button>
        </div>
      </form>
    </div>
  );
}
