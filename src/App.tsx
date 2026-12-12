import { useCallback, useEffect, useRef, useState } from "react";
import { createPracticeSession } from "./core/practiceSession";
import type { PracticeSession, SessionPhase } from "./core/types";
import { canvasToWorld, computeTableViewport, type TableViewport } from "./renderer/tableLayout";
import {
  type AimVisualState,
  createStaticTableCanvas,
  renderTableFrame,
} from "./renderer/tableRenderer";

const INITIAL_RACK_SEED = 20260101;
const MAX_DRAG_POWER_PIXELS = 220;
const MIN_STRIKE_POWER = 0.015;
const MAX_FRAME_DT_SECONDS = 0.05;

interface DragChargeState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly lockedAngleRad: number;
}

export function App() {
  const sessionRef = useRef<PracticeSession | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = createPracticeSession({ seed: INITIAL_RACK_SEED });
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<TableViewport | null>(null);
  const staticTableRef = useRef<HTMLCanvasElement | null>(null);

  const aimRef = useRef<AimVisualState>({ angleRad: 0, power: 0 });
  const dragRef = useRef<DragChargeState | null>(null);

  const [phase, setPhase] = useState<SessionPhase>("AIMING");
  const [shotCount, setShotCount] = useState<number>(0);
  const [powerRatio, setPowerRatio] = useState<number>(0);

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
        setPhase((prev) => (prev === snapshot.phase ? prev : snapshot.phase));
        setShotCount((prev) => (prev === snapshot.shotCount ? prev : snapshot.shotCount));

        const ctx = canvas.getContext("2d");
        if (ctx) {
          renderTableFrame(ctx, staticTable, vp, snapshot, aimRef.current);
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
  }, [rebuildCanvasSize]);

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
    const cueBall = session.getSnapshot().balls.find((b) => b.kind === "cue");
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

    if (session.getSnapshot().phase !== "AIMING") {
      return;
    }

    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const backX = -Math.cos(drag.lockedAngleRad);
      const backY = -Math.sin(drag.lockedAngleRad);
      const pullPx = (pointer.x - drag.startX) * backX + (pointer.y - drag.startY) * backY;
      const nextPower = Math.min(1, Math.max(0, pullPx / MAX_DRAG_POWER_PIXELS));
      aimRef.current = { angleRad: drag.lockedAngleRad, power: nextPower };
      setPowerRatio(nextPower);
      return;
    }

    const angle = computeAimAngleFromPointer(pointer, vp, session);
    if (angle !== null) {
      aimRef.current = { angleRad: angle, power: 0 };
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) {
      return;
    }
    const session = sessionRef.current;
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);
    if (!session || !vp || !pointer) {
      return;
    }
    if (session.getSnapshot().phase !== "AIMING") {
      return;
    }

    const freshAngle = computeAimAngleFromPointer(pointer, vp, session) ?? aimRef.current.angleRad;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: pointer.x,
      startY: pointer.y,
      lockedAngleRad: freshAngle,
    };
    aimRef.current = { angleRad: freshAngle, power: 0 };
    setPowerRatio(0);
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    aimRef.current = { angleRad: drag.lockedAngleRad, power: 0 };
    setPowerRatio(0);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const session = sessionRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !session) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const finalPower = aimRef.current.power;
    const finalAngle = drag.lockedAngleRad;
    dragRef.current = null;
    aimRef.current = { angleRad: finalAngle, power: 0 };
    setPowerRatio(0);

    if (finalPower >= MIN_STRIKE_POWER) {
      session.strike({ angleRad: finalAngle, power: finalPower });
      const snap = session.getSnapshot();
      setPhase(snap.phase);
      setShotCount(snap.shotCount);
    }
  };

  const handleReset = () => {
    const session = sessionRef.current;
    if (!session) {
      return;
    }
    dragRef.current = null;
    aimRef.current = { angleRad: 0, power: 0 };
    setPowerRatio(0);
    const snap = session.resetRack();
    setPhase(snap.phase);
    setShotCount(snap.shotCount);
  };

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" />
          <h1>2D 硬核斯诺克模拟器</h1>
          <span className="badge">12ft 标准台 · 自由练球</span>
        </div>

        <div className="status-group">
          <span className={`phase-pill ${phase === "AIMING" ? "ready" : "running"}`}>
            {phase === "AIMING" ? "瞄准中" : "球体运动中"}
          </span>
          <span className="metric">已击杆数：{shotCount}</span>
          <button type="button" className="reset-btn" onClick={handleReset}>
            重新摆球
          </button>
        </div>
      </header>

      <main className="table-stage" ref={containerRef}>
        <canvas
          ref={canvasRef}
          className="snooker-canvas"
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        />

        <div className="hud-footer">
          <span className="hint">移动鼠标瞄准 · 按住左键向后拉杆蓄力，松手出杆（拖回原位取消）</span>
          <div className="power-meter" aria-label="出杆力度">
            <span className="power-label">力度</span>
            <div className="power-track">
              <div className="power-fill" style={{ width: `${Math.round(powerRatio * 100)}%` }} />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
