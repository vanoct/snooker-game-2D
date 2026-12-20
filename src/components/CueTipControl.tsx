import { useEffect, useRef } from "react";
import { clampCueTipOffset } from "../core/physics";
import type { StunGuideRecommendation } from "../core/stunGuide";
import type { CueTipOffset } from "../core/types";

interface CueTipControlProps {
  readonly offset: CueTipOffset;
  readonly maxTipOffsetRatio: number;
  readonly disabled: boolean;
  readonly stunGuide?: StunGuideRecommendation | null;
  readonly onChange: (next: CueTipOffset) => void;
}

const DIAL_SIZE = 136;
const DIAL_RADIUS = DIAL_SIZE / 2;
const KEYBOARD_STEP = 0.14;

function describeTipOffset(offset: CueTipOffset): string {
  const parts: string[] = [];
  if (offset.y > 0.12) parts.push("高杆");
  else if (offset.y < -0.12) parts.push("低杆");

  if (offset.x < -0.12) parts.push("左塞");
  else if (offset.x > 0.12) parts.push("右塞");

  return parts.length > 0 ? parts.join(" + ") : "正中平击";
}

function formatAxisPercent(value: number): string {
  const pct = Math.round(value * 100);
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

function resolveStunBarView(
  stunGuide: StunGuideRecommendation,
  isStunAligned: boolean,
): { readonly text: string; readonly modifierClass: string } {
  if (stunGuide.status === "reachable") {
    const modifierClass = isStunAligned ? "is-aligned" : "";
    if (Math.abs(stunGuide.tipY) < 0.005) {
      return {
        text: isStunAligned ? "定杆已对齐 平击" : "定杆：平击",
        modifierClass,
      };
    }
    const screwPct = Math.round(Math.abs(stunGuide.tipY) * 100);
    return {
      text: isStunAligned ? `定杆已对齐 ${screwPct}%` : `定杆：低杆 ${screwPct}%`,
      modifierClass,
    };
  }
  if (stunGuide.status === "insufficient-power") {
    if (stunGuide.minPowerForStun !== null) {
      const minPct = Math.max(1, Math.min(100, Math.ceil(stunGuide.minPowerForStun * 100)));
      return { text: `定杆需 ≥ ${minPct}% 力`, modifierClass: "is-warn" };
    }
    return { text: "超出满力定杆距离", modifierClass: "is-warn" };
  }
  return { text: "定杆参考：未瞄准球", modifierClass: "is-idle" };
}

export function CueTipControl({
  offset,
  maxTipOffsetRatio,
  disabled,
  stunGuide = null,
  onChange,
}: CueTipControlProps) {
  const safeRingRadius = DIAL_RADIUS * maxTipOffsetRatio;
  const dialRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);
  const offsetRef = useRef<CueTipOffset>(offset);
  offsetRef.current = offset;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (disabled) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target) {
        if (target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable) {
          return;
        }
        if (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range") {
          return;
        }
      }

      const key = event.key.toLowerCase();
      const cur = offsetRef.current;
      let next: CueTipOffset | null = null;

      if (key === "w") next = { x: cur.x, y: cur.y + KEYBOARD_STEP };
      else if (key === "s") next = { x: cur.x, y: cur.y - KEYBOARD_STEP };
      else if (key === "a") next = { x: cur.x - KEYBOARD_STEP, y: cur.y };
      else if (key === "d") next = { x: cur.x + KEYBOARD_STEP, y: cur.y };

      if (next !== null) {
        event.preventDefault();
        onChange(clampCueTipOffset(next));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disabled, onChange]);

  const updateFromClientPoint = (clientX: number, clientY: number) => {
    const dial = dialRef.current;
    if (!dial || disabled) {
      return;
    }
    const rect = dial.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const nx = (clientX - cx) / safeRingRadius;
    // Screen +Y points down, whereas high shot (+y) is upward on the cue ball face
    const ny = -(clientY - cy) / safeRingRadius;
    onChange(clampCueTipOffset({ x: nx, y: ny }));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    updateFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) {
      return;
    }
    event.stopPropagation();
    updateFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) {
      return;
    }
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const markerLeft = DIAL_RADIUS + offset.x * safeRingRadius;
  const markerTop = DIAL_RADIUS - offset.y * safeRingRadius;
  const isCentered = Math.hypot(offset.x, offset.y) < 0.04;
  const reachableStun = stunGuide?.status === "reachable" ? stunGuide : null;
  const stunTop = reachableStun ? DIAL_RADIUS - reachableStun.tipY * safeRingRadius : 0;
  const stunLineWidth = reachableStun
    ? 2 * safeRingRadius * Math.sqrt(Math.max(0, 1 - reachableStun.tipY * reachableStun.tipY))
    : 0;
  const isStunAligned = reachableStun !== null && Math.abs(offset.y - reachableStun.tipY) <= 0.03;
  const isStunBtnDisabled =
    disabled ||
    (reachableStun !== null &&
      Math.abs(offset.y - reachableStun.tipY) <= 0.01 &&
      Math.abs(offset.x) <= 0.01);
  const stunBarView = stunGuide ? resolveStunBarView(stunGuide, isStunAligned) : null;

  return (
    <div className="cue-tip-panel" aria-label="母球击球点控制">
      <div className="cue-tip-header">
        <span className="cue-tip-title">击球点</span>
        <span className="cue-tip-desc">{describeTipOffset(offset)}</span>
      </div>

      <div
        ref={dialRef}
        className={`cue-tip-dial ${disabled ? "disabled" : ""}`}
        style={{ width: DIAL_SIZE, height: DIAL_SIZE }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onDoubleClick={() => !disabled && onChange({ x: 0, y: 0 })}
        title="点击或拖拽调节高低杆与左右塞（W/A/S/D 微调，双击回中）"
      >
        <div
          className="cue-tip-mid-ring"
          style={{
            width: safeRingRadius,
            height: safeRingRadius,
          }}
        />
        <div
          className="cue-tip-safe-ring"
          style={{
            width: safeRingRadius * 2,
            height: safeRingRadius * 2,
          }}
        />
        <div className="cue-tip-crosshair-h" />
        <div className="cue-tip-crosshair-v" />
        {reachableStun && (
          <>
            {stunLineWidth >= 6 && (
              <div
                className={`cue-tip-stun-line ${isStunAligned ? "is-aligned" : ""}`}
                style={{
                  top: `${stunTop}px`,
                  width: `${stunLineWidth}px`,
                }}
              />
            )}
            <div
              className={`cue-tip-stun-marker ${isStunAligned ? "is-aligned" : ""}`}
              style={{
                left: `${DIAL_RADIUS}px`,
                top: `${stunTop}px`,
              }}
            />
          </>
        )}
        <div
          className="cue-tip-marker"
          style={{
            left: `${markerLeft}px`,
            top: `${markerTop}px`,
          }}
        />
      </div>

      <div className="cue-tip-footer">
        <span className="cue-tip-coords">
          {formatAxisPercent(offset.y)} / {formatAxisPercent(offset.x)}
        </span>
        <button
          type="button"
          className="cue-tip-center-btn"
          disabled={disabled || isCentered}
          onClick={() => onChange({ x: 0, y: 0 })}
        >
          回中
        </button>
      </div>

      {stunBarView !== null && (
        <div className={`cue-tip-stun-bar ${stunBarView.modifierClass}`}>
          <span className="cue-tip-stun-text" title={stunBarView.text}>
            {stunBarView.text}
          </span>
          {reachableStun && (
            <button
              type="button"
              className="cue-tip-stun-btn"
              disabled={isStunBtnDisabled}
              onClick={(event) => {
                event.currentTarget.blur();
                onChange(clampCueTipOffset({ x: 0, y: reachableStun.tipY }));
              }}
              title="将击球点一键对齐到定杆参考深度（不加左右塞）"
            >
              对齐
            </button>
          )}
        </div>
      )}
    </div>
  );
}
