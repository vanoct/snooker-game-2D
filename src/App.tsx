import { useCallback, useEffect, useRef, useState } from "react";
import { CueTipControl } from "./components/CueTipControl";
import { createPracticeSession } from "./core/practiceSession";
import type { CueTipOffset, PracticeSession, SessionPhase } from "./core/types";
import { canvasToWorld, computeTableViewport, type TableViewport } from "./renderer/tableLayout";
import {
  type AimVisualState,
  type CueBallStyle,
  type CushionImpactVisual,
  createStaticTableCanvas,
  renderTableFrame,
} from "./renderer/tableRenderer";

const INITIAL_RACK_SEED = 20260101;
const DEFAULT_POWER_RATIO = 0.45;
const MIN_STRIKE_POWER = 0.01;
const MAX_FRAME_DT_SECONDS = 0.05;
const CUSHION_IMPACT_DURATION_MS = 95;

export function App() {
  const sessionRef = useRef<PracticeSession | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = createPracticeSession({ seed: INITIAL_RACK_SEED });
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<TableViewport | null>(null);
  const staticTableRef = useRef<HTMLCanvasElement | null>(null);
  const cushionImpactsRef = useRef<CushionImpactVisual[]>([]);

  const aimRef = useRef<AimVisualState>({
    angleRad: 0,
    power: DEFAULT_POWER_RATIO,
    isLocked: false,
  });

  const [phase, setPhase] = useState<SessionPhase>("AIMING");
  const [shotCount, setShotCount] = useState<number>(0);
  const [pottedCount, setPottedCount] = useState<number>(0);
  const [isCuePotted, setIsCuePotted] = useState<boolean>(false);
  const [isAngleLocked, setIsAngleLocked] = useState<boolean>(false);
  const [powerRatio, setPowerRatio] = useState<number>(DEFAULT_POWER_RATIO);
  const [tipOffset, setTipOffset] = useState<CueTipOffset>({ x: 0, y: 0 });
  const [cueBallStyle, setCueBallStyle] = useState<CueBallStyle>("classic");
  const tipOffsetRef = useRef<CueTipOffset>(tipOffset);
  tipOffsetRef.current = tipOffset;
  const cueBallStyleRef = useRef<CueBallStyle>(cueBallStyle);
  cueBallStyleRef.current = cueBallStyle;

  const unlockAim = useCallback(() => {
    aimRef.current = {
      ...aimRef.current,
      isLocked: false,
    };
    setIsAngleLocked(false);
  }, []);

  const syncUiFromSnapshot = useCallback((session: PracticeSession) => {
    const snap = session.getSnapshot();
    const potted = snap.balls.filter((b) => b.potted && b.kind !== "cue").length;
    const cuePotted = snap.balls.some((b) => b.kind === "cue" && b.potted);

    setPhase((prev) => (prev === snap.phase ? prev : snap.phase));
    setShotCount((prev) => (prev === snap.shotCount ? prev : snap.shotCount));
    setPottedCount((prev) => (prev === potted ? prev : potted));
    setIsCuePotted((prev) => (prev === cuePotted ? prev : cuePotted));
  }, []);

  const rebuildCanvasSize = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const session = sessionRef.current;
    if (!canvas || !container || !session) {
      return;
    }

    const rect = container.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(240, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const snapshot = session.getSnapshot();
    const vp = computeTableViewport(width, height, dpr, snapshot.table);
    viewportRef.current = vp;
    staticTableRef.current = createStaticTableCanvas(vp, snapshot.table);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && aimRef.current.isLocked) {
        unlockAim();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [unlockAim]);

  useEffect(() => {
    rebuildCanvasSize();
    const observer = new ResizeObserver(rebuildCanvasSize);
    if (containerRef.current) {
      observer.observe(containerRef.current);
    }
    window.addEventListener("resize", rebuildCanvasSize);

    let rafId = 0;
    let lastTimestamp = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(MAX_FRAME_DT_SECONDS, Math.max(0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      const session = sessionRef.current;
      const canvas = canvasRef.current;
      const vp = viewportRef.current;
      const staticTable = staticTableRef.current;

      if (session && canvas && vp && staticTable) {
        const snapshot = session.step(dt);
        syncUiFromSnapshot(session);

        // Collect cushion impact visuals directly from core physics impulse events
        for (const ev of snapshot.recentEvents) {
          if (ev.kind === "cushion" && ev.impulse > 0.02) {
            const hitBall = snapshot.balls.find((b) => b.id === ev.ballId);
            if (hitBall) {
              cushionImpactsRef.current.push({
                ballId: ev.ballId,
                ballKind: hitBall.kind,
                contactX: ev.x,
                contactY: ev.y,
                nx: ev.nx,
                ny: ev.ny,
                intensity: Math.min(1, ev.impulse / 0.85),
                createdAtMs: now,
                durationMs: CUSHION_IMPACT_DURATION_MS,
              });
            }
          }
        }
        if (cushionImpactsRef.current.length > 0) {
          cushionImpactsRef.current = cushionImpactsRef.current.filter(
            (imp) => now - imp.createdAtMs < imp.durationMs,
          );
        }

        const ctx = canvas.getContext("2d");
        if (ctx) {
          renderTableFrame(
            ctx,
            staticTable,
            vp,
            snapshot,
            aimRef.current,
            cueBallStyleRef.current,
            cushionImpactsRef.current,
            now,
          );
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", rebuildCanvasSize);
    };
  }, [rebuildCanvasSize, syncUiFromSnapshot]);

  const getPointerCoords = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  const computeAimAngleFromPointer = (
    pointer: { readonly x: number; readonly y: number },
    vp: TableViewport,
    session: PracticeSession,
  ): number | null => {
    const cueBall = session.getSnapshot().balls.find((b) => b.kind === "cue" && !b.potted);
    if (!cueBall) {
      return null;
    }
    const worldPos = canvasToWorld(pointer.x, pointer.y, vp);
    const dx = worldPos.x - cueBall.x;
    const dy = worldPos.y - cueBall.y;
    return Math.hypot(dx, dy) > 1e-4 ? Math.atan2(dy, dx) : null;
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const session = sessionRef.current;
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);
    if (!session || !vp || !pointer) {
      return;
    }

    if (session.getSnapshot().phase !== "AIMING" || aimRef.current.isLocked) {
      return;
    }

    const angle = computeAimAngleFromPointer(pointer, vp, session);
    if (angle !== null) {
      aimRef.current = {
        ...aimRef.current,
        angleRad: angle,
      };
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const session = sessionRef.current;
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);
    if (!session || !vp || !pointer) {
      return;
    }
    const snap = session.getSnapshot();
    const cueActive = snap.balls.some((b) => b.kind === "cue" && !b.potted);
    if (snap.phase !== "AIMING" || !cueActive) {
      return;
    }

    if (event.button === 2) {
      if (aimRef.current.isLocked) {
        unlockAim();
      }
      return;
    }

    if (event.button !== 0) {
      return;
    }

    // Step 1: Left-click while unlocked -> lock current aim direction
    if (!aimRef.current.isLocked) {
      const freshAngle = computeAimAngleFromPointer(pointer, vp, session) ?? aimRef.current.angleRad;
      aimRef.current = {
        ...aimRef.current,
        angleRad: freshAngle,
        isLocked: true,
      };
      setIsAngleLocked(true);
      return;
    }

    // Step 2: Left-click while locked -> strike with selected power and cue tip offset
    const finalPower = aimRef.current.power;
    const finalAngle = aimRef.current.angleRad;
    if (finalPower < MIN_STRIKE_POWER) {
      return;
    }

    aimRef.current = {
      ...aimRef.current,
      isLocked: false,
    };
    setIsAngleLocked(false);

    session.strike({
      angleRad: finalAngle,
      power: finalPower,
      tipOffset: tipOffsetRef.current,
    });
    syncUiFromSnapshot(session);
  };

  const handlePowerChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextPower = Number(event.target.value) / 100;
    aimRef.current = {
      ...aimRef.current,
      power: nextPower,
    };
    setPowerRatio(nextPower);
  };

  const handleReset = () => {
    const session = sessionRef.current;
    if (!session) {
      return;
    }
    aimRef.current = {
      angleRad: 0,
      power: powerRatio,
      isLocked: false,
    };
    setIsAngleLocked(false);
    setTipOffset({ x: 0, y: 0 });
    cushionImpactsRef.current = [];
    session.resetRack();
    syncUiFromSnapshot(session);
  };

  const statusBadge =
    phase === "SIMULATING"
      ? { text: "球体运动中", className: "running" }
      : isCuePotted
        ? { text: "母球落袋", className: "foul" }
        : isAngleLocked
          ? { text: "方向已锁定", className: "locked" }
          : { text: "自由瞄准", className: "ready" };

  const maxTipOffsetRatio = sessionRef.current.getSnapshot().physics.maxTipOffsetRatio;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" />
          <h1>2D 硬核斯诺克模拟器</h1>
          <span className="badge">12ft 标准台 · 2.5D 自旋</span>
        </div>

        <div className="status-group">
          <span className={`phase-pill ${statusBadge.className}`}>{statusBadge.text}</span>
          <span className="metric">已落袋：{pottedCount}</span>
          <span className="metric">已击杆数：{shotCount}</span>
          <div className="segmented-toggle" role="group" aria-label="母球样式">
            <button
              type="button"
              className={`seg-btn ${cueBallStyle === "classic" ? "active" : ""}`}
              onClick={() => setCueBallStyle("classic")}
            >
              纯白母球
            </button>
            <button
              type="button"
              className={`seg-btn ${cueBallStyle === "pro-cup" ? "active" : ""}`}
              onClick={() => setCueBallStyle("pro-cup")}
            >
              6红点训练球
            </button>
          </div>
          <button type="button" className="reset-btn" onClick={handleReset}>
            重新摆球
          </button>
        </div>
      </header>

      <main className="table-stage" ref={containerRef}>
        <canvas
          ref={canvasRef}
          className={`snooker-canvas ${isAngleLocked ? "is-locked" : ""}`}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onContextMenu={(event) => event.preventDefault()}
        />

        <div className="hud-footer">
          <span className="hint">
            {isCuePotted
              ? "母球落袋 · 点击右上角「重新摆球」继续练球"
              : isAngleLocked
                ? "已锁定方向：调好力度与右下角击球点后，左键点击球台出杆（右键 / Esc 解锁）"
                : "移动鼠标瞄准 · 左键锁定方向 · 右下角或 W/A/S/D 调高低杆与左右塞"}
          </span>

          <div className="hud-right-controls">
            <div className={`power-panel ${isAngleLocked ? "active" : ""}`}>
              <label className="power-label" htmlFor="cue-power-slider">
                出杆力度
              </label>
              <input
                id="cue-power-slider"
                type="range"
                className="power-slider"
                min={1}
                max={100}
                step={1}
                value={Math.round(powerRatio * 100)}
                onChange={handlePowerChange}
                disabled={phase === "SIMULATING" || isCuePotted}
              />
              <span className="power-value">{Math.round(powerRatio * 100)}%</span>
              {isAngleLocked && phase === "AIMING" && (
                <button type="button" className="unlock-btn" onClick={unlockAim}>
                  解锁方向
                </button>
              )}
            </div>

            <CueTipControl
              offset={tipOffset}
              maxTipOffsetRatio={maxTipOffsetRatio}
              disabled={phase === "SIMULATING" || isCuePotted}
              onChange={setTipOffset}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
