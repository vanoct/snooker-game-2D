import { useState } from "react";
import type { MatchBestOf, MatchOpeningChoice } from "../core/types";
import type { MatchGuidelineLevel } from "../renderer/tableRenderer";

export interface LocalMatchConfig {
  readonly playerNames: readonly [string, string];
  readonly bestOf: MatchBestOf;
  readonly openingChoice: MatchOpeningChoice;
  readonly guidelineLevel: MatchGuidelineLevel;
}

interface MatchSetupModalProps {
  readonly initialConfig: LocalMatchConfig;
  readonly onCancel: () => void;
  readonly onStart: (config: LocalMatchConfig) => void;
}

const BEST_OF_OPTIONS: readonly { readonly value: MatchBestOf; readonly label: string }[] = [
  { value: 1, label: "单局 (BO1)" },
  { value: 3, label: "三局两胜 (BO3)" },
  { value: 5, label: "五局三胜 (BO5)" },
];

const GUIDELINE_TIER_OPTIONS: readonly { readonly value: MatchGuidelineLevel; readonly label: string }[] = [
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准（推荐）" },
  { value: "hardcore", label: "硬核" },
];

export function MatchSetupModal({ initialConfig, onCancel, onStart }: MatchSetupModalProps) {
  const [name0, setName0] = useState<string>(initialConfig.playerNames[0]);
  const [name1, setName1] = useState<string>(initialConfig.playerNames[1]);
  const [bestOf, setBestOf] = useState<MatchBestOf>(initialConfig.bestOf);
  const [openingChoice, setOpeningChoice] = useState<MatchOpeningChoice>(
    initialConfig.openingChoice,
  );
  const [guidelineLevel, setGuidelineLevel] = useState<MatchGuidelineLevel>(
    initialConfig.guidelineLevel,
  );

  const displayName0 = name0.trim() || "玩家 1";
  const displayName1 = name1.trim() || "玩家 2";

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    onStart({
      playerNames: [displayName0.slice(0, 16), displayName1.slice(0, 16)],
      bestOf,
      openingChoice,
      guidelineLevel,
    });
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <form
        className="match-modal"
        role="dialog"
        aria-modal="true"
        aria-label="本地双人对局设置"
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="match-modal-header">
          <h2>本地双人对局设置</h2>
          <span className="match-modal-sub">同屏轮流击球 · 完整 WPBSA 规则</span>
        </div>

        <div className="match-form-grid">
          <label className="match-field">
            <span>球手 1 昵称</span>
            <input
              type="text"
              maxLength={16}
              value={name0}
              onChange={(event) => setName0(event.target.value)}
              placeholder="玩家 1"
            />
          </label>
          <label className="match-field">
            <span>球手 2 昵称</span>
            <input
              type="text"
              maxLength={16}
              value={name1}
              onChange={(event) => setName1(event.target.value)}
              placeholder="玩家 2"
            />
          </label>
        </div>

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
              {displayName0} 先开
            </button>
            <button
              type="button"
              className={`match-option-btn ${openingChoice === 1 ? "active" : ""}`}
              onClick={() => setOpeningChoice(1)}
            >
              {displayName1} 先开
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
            {GUIDELINE_TIER_OPTIONS.map((opt) => (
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

        <p className="match-modal-note">
          双人对局自动关闭自由摆球与悔杆，犯规后由对手决策（接手打 / 让对方重打（Play Again）/ 复位重打（Miss）/ 启用自由球）。
        </p>

        <div className="match-modal-actions">
          <button type="button" className="foul-btn primary" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="foul-btn free-ball">
            开始对局
          </button>
        </div>
      </form>
    </div>
  );
}
