import { useCallback, useEffect, useRef, useState } from "react";
import { createSnookerSoundEngine, type SnookerSoundEngine } from "./audio/soundEngine";
import { CueTipControl } from "./components/CueTipControl";
import { createPracticeSession } from "./core/practiceSession";
import type { CueTipOffset, PracticeSession, SessionPhase } from "./core/types";
import {
  type CameraState,
  createDefaultCamera,
  LOUPE_TARGET_ZOOM,
  resolveLoupeFocus,
  screenToWorldWithCamera,
  stepCamera,
} from "./renderer/camera";
import { computeTableViewport, type TableViewport } from "./renderer/tableLayout";
import {
  type AimVisualState,
  type CueBallStyle,
  type CushionImpactVisual,
  createStaticTableCanvas,
  type GuidelineLevel,
  renderTableFrame,
} from "./renderer/tableRenderer";

const INITIAL_RACK_SEED = 20260101;
const DEFAULT_POWER_RATIO = 0.45;
const DEFAULT_AUDIO_VOLUME = 0.75;
const MIN_STRIKE_POWER = 0.01;
const MAX_FRAME_DT_SECONDS = 0.05;
const CUSHION_IMPACT_DURATION_MS = 95;
const FINE_TUNE_STEP_RAD = (0.02 * Math.PI) / 180;
const SHIFT_PIXELS_PER_FINE_STEP = 3;
const FAST_FORWARD_SCALE = 3;

const GUIDELINE_OPTIONS: readonly { readonly value: GuidelineLevel; readonly label: string }[] = [
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准" },
  { value: "hardcore", label: "硬核" },
];

function formatDegrees(angleRad: number): string {
  const deg = (((angleRad * 180) / Math.PI) % 360 + 360) % 360;
  return `${deg.toFixed(2)}°`;
}

export function App() {
  const sessionRef = useRef<PracticeSession | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = createPracticeSession({ seed: INITIAL_RACK_SEED });
  }
  const soundEngineRef = useRef<SnookerSoundEngine | null>(null);
  if (soundEngineRef.current === null) {
    soundEngineRef.current = createSnookerSoundEngine(DEFAULT_AUDIO_VOLUME);
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<TableViewport | null>(null);
  const staticTableRef = useRef<HTMLCanvasElement | null>(null);
  const cushionImpactsRef = useRef<CushionImpactVisual[]>([]);
  const cameraRef = useRef<CameraState>(
    createDefaultCamera(sessionRef.current.getSnapshot().table),
  );

  const lastShiftPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const hasFineTunedRef = useRef<boolean>(false);
  const prevPhaseRef = useRef<SessionPhase>("AIMING");
  const loupeHeldRef = useRef<boolean>(false);
  const fastForwardHeldRef = useRef<boolean>(false);

  const aimRef = useRef<AimVisualState>({
    angleRad: 0,
    power: DEFAULT_POWER_RATIO,
    isLocked: false,
    guidelineLevel: "practice",
    preview: sessionRef.current.computeAimPreview(0),
  });

  const [phase, setPhase] = useState<SessionPhase>("AIMING");
  const [shotCount, setShotCount] = useState<number>(0);
  const [pottedCount, setPottedCount] = useState<number>(0);
  const [isCuePotted, setIsCuePotted] = useState<boolean>(false);
  const [isAngleLocked, setIsAngleLocked] = useState<boolean>(false);
  const [powerRatio, setPowerRatio] = useState<number>(DEFAULT_POWER_RATIO);
  const [aimAngleDegText, setAimAngleDegText] = useState<string>(formatDegrees(0));
  const [tipOffset, setTipOffset] = useState<CueTipOffset>({ x: 0, y: 0 });
  const [cueBallStyle, setCueBallStyle] = useState<CueBallStyle>("classic");
  const [guidelineLevel, setGuidelineLevel] = useState<GuidelineLevel>("practice");
  const [isLoupeActive, setIsLoupeActive] = useState<boolean>(false);
  const [isFastForwarding, setIsFastForwarding] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(DEFAULT_AUDIO_VOLUME);
  const [isToolbarOpen, setIsToolbarOpen] = useState<boolean>(false);

  const lastNonZeroVolumeRef = useRef<number>(DEFAULT_AUDIO_VOLUME);
  const tipOffsetRef = useRef<CueTipOffset>(tipOffset);
  tipOffsetRef.current = tipOffset;
  const cueBallStyleRef = useRef<CueBallStyle>(cueBallStyle);
  cueBallStyleRef.current = cueBallStyle;

  const updateAimAngle = useCallback((nextAngleRad: number) => {
    const session = sessionRef.current;
    const preview = session ? session.computeAimPreview(nextAngleRad) : null;
    aimRef.current = {
      ...aimRef.current,
      angleRad: nextAngleRad,
      preview,
    };
    setAimAngleDegText(formatDegrees(nextAngleRad));
  }, []);

  const nudgeAimAngle = useCallback(
    (deltaRad: number) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      const snap = session.getSnapshot();
      const cueActive = snap.balls.some((b) => b.kind === "cue" && !b.potted);
      if (snap.phase !== "AIMING" || !cueActive) {
        return;
      }
      hasFineTunedRef.current = true;
      updateAimAngle(aimRef.current.angleRad + deltaRad);
    },
    [updateAimAngle],
  );

  const unlockAim = useCallback(() => {
    aimRef.current = {
      ...aimRef.current,
      isLocked: false,
    };
    setIsAngleLocked(false);
  }, []);

  const handleGuidelineChange = useCallback((level: GuidelineLevel) => {
    setGuidelineLevel(level);
    aimRef.current = {
      ...aimRef.current,
      guidelineLevel: level,
    };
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
    const unlockOnGesture = () => {
      soundEngineRef.current?.unlock();
    };
    window.addEventListener("pointerdown", unlockOnGesture);
    window.addEventListener("keydown", unlockOnGesture);
    return () => {
      window.removeEventListener("pointerdown", unlockOnGesture);
      window.removeEventListener("keydown", unlockOnGesture);
      soundEngineRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    const isTextEditableTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      if (el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) {
        return true;
      }
      if (el.tagName === "INPUT") {
        const inputType = (el as HTMLInputElement).type;
        return inputType !== "range" && inputType !== "button" && inputType !== "checkbox" && inputType !== "radio";
      }
      return false;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && aimRef.current.isLocked) {
        unlockAim();
        return;
      }

      if (isTextEditableTarget(event.target)) {
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        nudgeAimAngle(-FINE_TUNE_STEP_RAD);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        nudgeAimAngle(FINE_TUNE_STEP_RAD);
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === "z") {
        if (!loupeHeldRef.current) {
          loupeHeldRef.current = true;
          setIsLoupeActive(true);
        }
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        if (!fastForwardHeldRef.current) {
          fastForwardHeldRef.current = true;
          setIsFastForwarding(true);
        }
        return;
      }

      if (lower === "g" && !event.repeat) {
        const idx = GUIDELINE_OPTIONS.findIndex((o) => o.value === aimRef.current.guidelineLevel);
        const next = GUIDELINE_OPTIONS[(idx + 1) % GUIDELINE_OPTIONS.length];
        handleGuidelineChange(next.value);
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") {
        lastShiftPointerRef.current = null;
      }
      if (event.key.toLowerCase() === "z") {
        loupeHeldRef.current = false;
        setIsLoupeActive(false);
      }
      if (event.code === "Space") {
        fastForwardHeldRef.current = false;
        setIsFastForwarding(false);
      }
    };

    const handleWindowBlur = () => {
      loupeHeldRef.current = false;
      fastForwardHeldRef.current = false;
      lastShiftPointerRef.current = null;
      setIsLoupeActive(false);
      setIsFastForwarding(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [handleGuidelineChange, nudgeAimAngle, unlockAim]);

  // Attach non-passive wheel listener on canvas so preventDefault works cleanly across all browsers
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const handleNativeWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.deltaY === 0) {
        return;
      }
      const direction = event.deltaY > 0 ? 1 : -1;
      nudgeAimAngle(direction * FINE_TUNE_STEP_RAD);
    };
    canvas.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleNativeWheel);
  }, [nudgeAimAngle]);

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
        const activeScale = fastForwardHeldRef.current ? FAST_FORWARD_SCALE : 1;
        const snapshot = session.step(dt, activeScale);

        // Synchronously refresh aim preview on the exact transition frame back to AIMING
        // so the canvas never flashes a 1-frame stale guideline from the previous shot
        if (prevPhaseRef.current === "SIMULATING" && snapshot.phase === "AIMING") {
          hasFineTunedRef.current = false;
          aimRef.current = {
            ...aimRef.current,
            preview: session.computeAimPreview(aimRef.current.angleRad),
          };
        }
        prevPhaseRef.current = snapshot.phase;

        syncUiFromSnapshot(session);

        // Synthesize procedural Web Audio impulse sounds for cue strikes, ball clacks, cushions, and pots
        if (snapshot.recentEvents.length > 0) {
          soundEngineRef.current?.playEvents(snapshot.recentEvents);
        }

        // Smooth camera zoom loupe focused on target impact zone while Z is held during AIMING
        const cueBall = snapshot.balls.find((b) => b.kind === "cue" && !b.potted);
        const wantZoom = loupeHeldRef.current && snapshot.phase === "AIMING" && Boolean(cueBall);
        const targetZoom = wantZoom ? LOUPE_TARGET_ZOOM : 1;
        const focus = wantZoom
          ? resolveLoupeFocus(aimRef.current.preview, cueBall, snapshot.table)
          : { x: snapshot.table.width * 0.5, y: snapshot.table.height * 0.5 };
        stepCamera(cameraRef.current, targetZoom, focus.x, focus.y, dt);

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
            cameraRef.current,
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
    const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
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

    const snap = session.getSnapshot();
    const cueActive = snap.balls.some((b) => b.kind === "cue" && !b.potted);
    if (snap.phase !== "AIMING" || !cueActive) {
      lastShiftPointerRef.current = null;
      return;
    }

    // Shift + mouse move provides 0.02-deg high-precision micro-adjustment (even while direction is locked)
    if (event.shiftKey) {
      const prev = lastShiftPointerRef.current;
      lastShiftPointerRef.current = pointer;
      if (prev) {
        const dx = pointer.x - prev.x;
        const dy = pointer.y - prev.y;
        const perpX = -Math.sin(aimRef.current.angleRad);
        const perpY = Math.cos(aimRef.current.angleRad);
        const signedPx = dx * perpX + dy * perpY;
        const deltaRad = (signedPx / SHIFT_PIXELS_PER_FINE_STEP) * FINE_TUNE_STEP_RAD;
        if (Math.abs(deltaRad) > 1e-7) {
          hasFineTunedRef.current = true;
          updateAimAngle(aimRef.current.angleRad + deltaRad);
        }
      }
      return;
    }

    lastShiftPointerRef.current = null;
    if (aimRef.current.isLocked) {
      return;
    }

    const angle = computeAimAngleFromPointer(pointer, vp, session);
    if (angle !== null) {
      hasFineTunedRef.current = false;
      updateAimAngle(angle);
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

    soundEngineRef.current?.unlock();

    // Step 1: Left-click while unlocked -> lock current aim direction
    // Preserve exact angle if user just fine-tuned (wheel / arrows / Shift) or is zoomed in via Z loupe
    if (!aimRef.current.isLocked) {
      const preserveCurrent =
        event.shiftKey || hasFineTunedRef.current || loupeHeldRef.current;
      const lockedAngle = preserveCurrent
        ? aimRef.current.angleRad
        : (computeAimAngleFromPointer(pointer, vp, session) ?? aimRef.current.angleRad);
      updateAimAngle(lockedAngle);
      aimRef.current = {
        ...aimRef.current,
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

  const handleToggleMute = () => {
    soundEngineRef.current?.unlock();
    const currentlyMuted = isMuted || volume <= 0;
    if (currentlyMuted) {
      const restoredVol = volume > 0 ? volume : lastNonZeroVolumeRef.current;
      setVolume(restoredVol);
      setIsMuted(false);
      soundEngineRef.current?.setVolume(restoredVol);
      soundEngineRef.current?.setMuted(false);
    } else {
      setIsMuted(true);
      soundEngineRef.current?.setMuted(true);
    }
  };

  const handleVolumeChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    soundEngineRef.current?.unlock();
    const nextVol = Number(event.target.value) / 100;
    setVolume(nextVol);
    soundEngineRef.current?.setVolume(nextVol);
    if (nextVol <= 0) {
      setIsMuted(true);
      soundEngineRef.current?.setMuted(true);
    } else {
      lastNonZeroVolumeRef.current = nextVol;
      setIsMuted(false);
      soundEngineRef.current?.setMuted(false);
    }
  };

  const handleReset = () => {
    const session = sessionRef.current;
    if (!session) {
      return;
    }
    setIsAngleLocked(false);
    setTipOffset({ x: 0, y: 0 });
    hasFineTunedRef.current = false;
    prevPhaseRef.current = "AIMING";
    cushionImpactsRef.current = [];
    session.resetRack();
    aimRef.current = {
      ...aimRef.current,
      power: powerRatio,
      isLocked: false,
    };
    updateAimAngle(0);
    syncUiFromSnapshot(session);
  };

  const statusBadge =
    phase === "SIMULATING"
      ? isFastForwarding
        ? { text: "3× 快进中", className: "running" }
        : { text: "球体运动中", className: "running" }
      : isCuePotted
        ? { text: "母球落袋", className: "foul" }
        : isAngleLocked
          ? { text: "方向已锁定", className: "locked" }
          : { text: "自由瞄准", className: "ready" };

  const maxTipOffsetRatio = sessionRef.current.getSnapshot().physics.maxTipOffsetRatio;
  const effectiveMuted = isMuted || volume <= 0;
  const activeGuidelineLabel =
    GUIDELINE_OPTIONS.find((opt) => opt.value === guidelineLevel)?.label ?? "练习";

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" />
          <h1>2D 硬核斯诺克模拟器</h1>
          <span className="badge">12ft 标准台</span>
        </div>

        <div className="status-group">
          <span className={`phase-pill ${statusBadge.className}`}>{statusBadge.text}</span>
          <span className="metric">已落袋：{pottedCount}</span>
          <span className="metric">已击杆数：{shotCount}</span>

          <div className="audio-control" aria-label="音效控制">
            <button
              type="button"
              className={`mute-btn ${effectiveMuted ? "is-muted" : ""}`}
              onClick={handleToggleMute}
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
              onChange={handleVolumeChange}
              onPointerUp={(event) => event.currentTarget.blur()}
              aria-label="主音量"
            />
          </div>

          <button
            type="button"
            className={`toolbar-toggle-btn ${isToolbarOpen ? "is-open" : ""}`}
            onClick={() => setIsToolbarOpen((prev) => !prev)}
            aria-expanded={isToolbarOpen}
            aria-controls="collapsible-practice-toolbar"
          >
            工具栏 · {activeGuidelineLabel} {isToolbarOpen ? "▴" : "▾"}
          </button>

          <button type="button" className="reset-btn" onClick={handleReset}>
            重新摆球
          </button>
        </div>
      </header>

      {isToolbarOpen && (
        <div
          id="collapsible-practice-toolbar"
          className="collapsible-toolbar"
          role="region"
          aria-label="折叠工具栏"
        >
          <div className="toolbar-section">
            <span className="toolbar-label">辅助线 (G)</span>
            <div className="segmented-toggle" role="group" aria-label="辅助线档位">
              {GUIDELINE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`seg-btn ${guidelineLevel === opt.value ? "active" : ""}`}
                  onClick={() => handleGuidelineChange(opt.value)}
                  title="切换辅助线档位（快捷键 G）"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="toolbar-section">
            <span className="toolbar-label">母球样式</span>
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
          </div>

          <span className="toolbar-shortcuts">
            滚轮 / ←→ / Shift 0.02° 微调 · 按住 Z 局部放大 · 按住 Space 3× 快进
          </span>
        </div>
      )}

      <main className="table-stage" ref={containerRef}>
        <canvas
          ref={canvasRef}
          className={`snooker-canvas ${isAngleLocked ? "is-locked" : ""}`}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onContextMenu={(event) => event.preventDefault()}
        />

        {isLoupeActive && phase === "AIMING" && !isCuePotted && (
          <div className="stage-badge loupe-badge">局部放大 {LOUPE_TARGET_ZOOM.toFixed(1)}× · 松开 Z 恢复全桌</div>
        )}

        {isFastForwarding && phase === "SIMULATING" && (
          <div className="stage-badge ff-badge">3× 无损快进中 · 松开 Space 恢复常速</div>
        )}
      </main>

      <footer className="bottom-dock">
        <span className="hint">
          {isCuePotted
            ? "母球落袋 · 点击右上角「重新摆球」继续练球"
            : phase === "SIMULATING"
              ? "按住 Space 键可 3× 无损快进收尾滚动"
              : isAngleLocked
                ? "方向已锁定：滚轮 / ←→ / Shift 0.02° 微调，按住 Z 放大，调好力度左键出杆（右键 / Esc 解锁）"
                : "移鼠瞄准 · 滚轮 / ←→ / Shift 0.02° 微调 · 按住 Z 放大 · 左键锁定方向"}
        </span>

        <div className="hud-right-controls">
          <div className={`power-panel ${isAngleLocked ? "active" : ""}`}>
            <span className="angle-readout" title="当前瞄准角度（0.02° 微调精度）">
              {aimAngleDegText}
            </span>
            <span className="panel-divider" />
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
              onPointerUp={(event) => event.currentTarget.blur()}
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
      </footer>
    </div>
  );
}
