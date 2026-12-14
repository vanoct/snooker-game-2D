import { useCallback, useEffect, useRef, useState } from "react";
import { createSnookerSoundEngine, type SnookerSoundEngine } from "./audio/soundEngine";
import { CueTipControl } from "./components/CueTipControl";
import { createPracticeSession } from "./core/practiceSession";
import { RACK_PRESET_LABELS_ZH } from "./core/rack";
import {
  ballKindLabelZh,
  ballOnBasePoints,
  COLOR_LABELS_ZH,
  COLOR_POINTS,
  findDefaultDZonePlacement,
  getEligibleFreeBallIds,
  isBallLegalOn,
  isColorBall,
} from "./core/rules";
import type {
  BallKind,
  ColorBallKind,
  CuePlacementPreview,
  CueTipOffset,
  FoulDecisionAction,
  PracticeMode,
  PracticeSession,
  RackPresetId,
  RuleState,
  SessionPhase,
} from "./core/types";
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
  type FreeTableDragVisual,
  type GuidelineLevel,
  renderTableFrame,
  type RuleVisualState,
} from "./renderer/tableRenderer";

const INITIAL_RACK_SEED = 20260101;
const DEFAULT_POWER_RATIO = 0.5;
const DEFAULT_AUDIO_VOLUME = 0.75;
const MIN_STRIKE_POWER = 0.01;
const MAX_FRAME_DT_SECONDS = 0.05;
const CUSHION_IMPACT_DURATION_MS = 48;
const FINE_TUNE_STEP_RAD = (0.02 * Math.PI) / 180;
const SHIFT_PIXELS_PER_FINE_STEP = 3;
const FAST_FORWARD_SCALE = 3;

const GUIDELINE_OPTIONS: readonly { readonly value: GuidelineLevel; readonly label: string }[] = [
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准" },
  { value: "hardcore", label: "硬核" },
];

const RACK_PRESET_ORDER: readonly RackPresetId[] = [
  "standard",
  "straight-pot",
  "black-spot-break",
  "long-pot-screw",
  "snooker-escape",
];

const DRAG_ACTIVATION_THRESHOLD_PX = 4;

const NOMINATION_KEY_MAP: Record<string, ColorBallKind> = {
  "2": "yellow",
  "3": "green",
  "4": "brown",
  "5": "blue",
  "6": "pink",
  "7": "black",
};

function formatDegrees(angleRad: number): string {
  const deg = (((angleRad * 180) / Math.PI) % 360 + 360) % 360;
  return `${deg.toFixed(2)}°`;
}

function describePowerPace(powerRatio: number): string {
  const pct = Math.round(powerRatio * 100);
  if (pct < 15) return "轻贴";
  if (pct < 25) return "轻推";
  if (pct < 45) return "1库";
  if (pct < 70) return "2库";
  if (pct < 90) return "3库";
  return "爆冲";
}

function buildDefaultPlacementPreview(session: PracticeSession): CuePlacementPreview {
  const snap = session.getSnapshot();
  const defPos = findDefaultDZonePlacement(snap.balls, snap.table);
  return session.previewCueBallPlacement(defPos.x, defPos.y);
}

interface FreeBallOption {
  readonly id: number;
  readonly kind: BallKind;
  readonly label: string;
}

interface PottedTrayItem {
  readonly ballId: number;
  readonly kind: BallKind;
  readonly label: string;
  readonly count: number;
}

interface ActiveDragState {
  readonly ballId: number;
  readonly ballKind: BallKind;
  readonly startX: number;
  readonly startY: number;
  readonly fromTray: boolean;
  isActive: boolean;
  preview: CuePlacementPreview;
}

function resolveHighlightedColor(
  rules: RuleState,
  aim: AimVisualState,
): RuleVisualState["highlightedColor"] {
  if (rules.ballOn.kind === "color") {
    return { color: rules.ballOn.color, source: "clearance" };
  }
  if (rules.ballOn.kind === "any-color") {
    if (rules.nominationSource === "manual" && rules.nominatedColor !== null) {
      return { color: rules.nominatedColor, source: "manual" };
    }
    if (aim.preview && aim.preview.hit.kind === "ball" && isColorBall(aim.preview.hit.ballKind)) {
      return { color: aim.preview.hit.ballKind, source: "auto" };
    }
  }
  return null;
}

export function App() {
  const sessionRef = useRef<PracticeSession | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = createPracticeSession({
      seed: INITIAL_RACK_SEED,
      mode: "rule-break",
    });
  }
  const soundEngineRef = useRef<SnookerSoundEngine | null>(null);
  if (soundEngineRef.current === null) {
    soundEngineRef.current = createSnookerSoundEngine(DEFAULT_AUDIO_VOLUME);
  }

  const initialSnapshot = sessionRef.current.getSnapshot();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<TableViewport | null>(null);
  const staticTableRef = useRef<HTMLCanvasElement | null>(null);
  const cushionImpactsRef = useRef<CushionImpactVisual[]>([]);
  const cameraRef = useRef<CameraState>(createDefaultCamera(initialSnapshot.table));
  const placementPreviewRef = useRef<CuePlacementPreview | null>(
    initialSnapshot.phase === "PLACING_CUE_BALL"
      ? buildDefaultPlacementPreview(sessionRef.current)
      : null,
  );

  const lastShiftPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const hasFineTunedRef = useRef<boolean>(false);
  const prevPhaseRef = useRef<SessionPhase>(initialSnapshot.phase);
  const loupeHeldRef = useRef<boolean>(false);
  const fastForwardHeldRef = useRef<boolean>(false);
  const dragStateRef = useRef<ActiveDragState | null>(null);

  const aimRef = useRef<AimVisualState>({
    angleRad: 0,
    power: DEFAULT_POWER_RATIO,
    isLocked: false,
    guidelineLevel: "practice",
    preview: sessionRef.current.computeAimPreview(0),
  });

  const [phase, setPhase] = useState<SessionPhase>(initialSnapshot.phase);
  const [rules, setRules] = useState<RuleState>(initialSnapshot.rules);
  const [activePreset, setActivePreset] = useState<RackPresetId>(initialSnapshot.activePreset);
  const [undoDepth, setUndoDepth] = useState<number>(initialSnapshot.undoDepth);
  const [pottedTrayItems, setPottedTrayItems] = useState<readonly PottedTrayItem[]>([]);
  const [freeBallOptions, setFreeBallOptions] = useState<readonly FreeBallOption[]>([]);
  const [autoLockedColor, setAutoLockedColor] = useState<ColorBallKind | null>(null);
  const [isPlacementValid, setIsPlacementValid] = useState<boolean>(
    placementPreviewRef.current?.isValid ?? true,
  );
  const [isDraggingBall, setIsDraggingBall] = useState<boolean>(false);
  const [isDragValid, setIsDragValid] = useState<boolean>(true);
  const [isAngleLocked, setIsAngleLocked] = useState<boolean>(false);
  const [powerRatio, setPowerRatio] = useState<number>(DEFAULT_POWER_RATIO);
  const [aimAngleDegText, setAimAngleDegText] = useState<string>(formatDegrees(0));
  const [tipOffset, setTipOffset] = useState<CueTipOffset>({ x: 0, y: 0 });
  const [cueBallStyle, setCueBallStyle] = useState<CueBallStyle>("classic");
  const [guidelineLevel, setGuidelineLevel] = useState<GuidelineLevel>("practice");
  const [showShotTrail, setShowShotTrail] = useState<boolean>(true);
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
  const showShotTrailRef = useRef<boolean>(showShotTrail);
  showShotTrailRef.current = showShotTrail;

  const syncAutoLockedColor = useCallback((session: PracticeSession) => {
    const snap = session.getSnapshot();
    const highlighted = resolveHighlightedColor(snap.rules, aimRef.current);
    const nextAuto = highlighted?.source === "auto" ? highlighted.color : null;
    setAutoLockedColor((prev) => (prev === nextAuto ? prev : nextAuto));
  }, []);

  const updateAimAngle = useCallback(
    (nextAngleRad: number) => {
      const session = sessionRef.current;
      const preview = session ? session.computeAimPreview(nextAngleRad) : null;
      aimRef.current = {
        ...aimRef.current,
        angleRad: nextAngleRad,
        preview,
      };
      setAimAngleDegText(formatDegrees(nextAngleRad));
      if (session) {
        syncAutoLockedColor(session);
      }
    },
    [syncAutoLockedColor],
  );

  const nudgeAimAngle = useCallback(
    (deltaRad: number) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      const snap = session.getSnapshot();
      const cueActive = snap.balls.some((b) => b.kind === "cue" && !b.potted);
      const awaitingFreeBall = snap.rules.isFreeBallActive && snap.rules.freeBallBallId === null;
      if (snap.phase !== "AIMING" || !cueActive || awaitingFreeBall) {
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

  const syncUiFromSnapshot = useCallback(
    (session: PracticeSession) => {
      const snap = session.getSnapshot();
      setPhase((prev) => (prev === snap.phase ? prev : snap.phase));
      setRules((prev) => (prev === snap.rules ? prev : snap.rules));
      setActivePreset((prev) => (prev === snap.activePreset ? prev : snap.activePreset));
      setUndoDepth((prev) => (prev === snap.undoDepth ? prev : snap.undoDepth));

      if (snap.rules.mode === "free-table") {
        const potted = snap.balls.filter((b) => b.potted);
        const items: PottedTrayItem[] = [];
        const pottedCue = potted.find((b) => b.kind === "cue");
        if (pottedCue) {
          items.push({ ballId: pottedCue.id, kind: "cue", label: "母球", count: 1 });
        }
        const pottedReds = potted.filter((b) => b.kind === "red");
        if (pottedReds.length > 0) {
          items.push({
            ballId: pottedReds[0].id,
            kind: "red",
            label: "红球",
            count: pottedReds.length,
          });
        }
        const pottedColors = potted
          .filter((b) => isColorBall(b.kind))
          .sort((a, b) => a.points - b.points);
        for (const c of pottedColors) {
          items.push({
            ballId: c.id,
            kind: c.kind,
            label: ballKindLabelZh(c.kind),
            count: 1,
          });
        }
        setPottedTrayItems((prev) => {
          if (
            prev.length === items.length &&
            prev.every(
              (item, idx) => item.ballId === items[idx].ballId && item.count === items[idx].count,
            )
          ) {
            return prev;
          }
          return items;
        });
      } else {
        setPottedTrayItems((prev) => (prev.length === 0 ? prev : []));
      }

      if (snap.rules.isFreeBallActive) {
        const eligibleSet = new Set(getEligibleFreeBallIds(snap.balls, snap.rules.ballOn));
        const nextOptions: FreeBallOption[] = snap.balls
          .filter((b) => eligibleSet.has(b.id))
          .sort((a, b) => a.points - b.points)
          .map((b) => ({
            id: b.id,
            kind: b.kind,
            label: ballKindLabelZh(b.kind),
          }));
        setFreeBallOptions((prev) => {
          if (
            prev.length === nextOptions.length &&
            prev.every((item, idx) => item.id === nextOptions[idx].id)
          ) {
            return prev;
          }
          return nextOptions;
        });
      } else {
        setFreeBallOptions((prev) => (prev.length === 0 ? prev : []));
      }
      syncAutoLockedColor(session);
    },
    [syncAutoLockedColor],
  );

  const clearDragState = useCallback(() => {
    dragStateRef.current = null;
    setIsDraggingBall(false);
    setIsDragValid(true);
  }, []);

  const handleModeChange = useCallback(
    (nextMode: PracticeMode) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      clearDragState();
      setIsAngleLocked(false);
      hasFineTunedRef.current = false;
      const nextSnap = session.setMode(nextMode);
      prevPhaseRef.current = nextSnap.phase;
      if (nextSnap.phase === "PLACING_CUE_BALL") {
        const defPreview = buildDefaultPlacementPreview(session);
        placementPreviewRef.current = defPreview;
        setIsPlacementValid(defPreview.isValid);
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview: null,
        };
      } else {
        placementPreviewRef.current = null;
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview:
            nextSnap.phase === "AIMING"
              ? session.computeAimPreview(aimRef.current.angleRad)
              : null,
        };
      }
      syncUiFromSnapshot(session);
    },
    [clearDragState, syncUiFromSnapshot],
  );

  const handleLoadPreset = useCallback(
    (preset: RackPresetId) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      clearDragState();
      setIsAngleLocked(false);
      tipOffsetRef.current = { x: 0, y: 0 };
      setTipOffset({ x: 0, y: 0 });
      setPowerRatio(DEFAULT_POWER_RATIO);
      hasFineTunedRef.current = false;
      cushionImpactsRef.current = [];
      const nextSnap = session.loadPreset(preset);
      prevPhaseRef.current = nextSnap.phase;
      if (nextSnap.phase === "PLACING_CUE_BALL") {
        const defPreview = buildDefaultPlacementPreview(session);
        placementPreviewRef.current = defPreview;
        setIsPlacementValid(defPreview.isValid);
        aimRef.current = {
          ...aimRef.current,
          power: DEFAULT_POWER_RATIO,
          isLocked: false,
          preview: null,
        };
      } else {
        placementPreviewRef.current = null;
        aimRef.current = {
          ...aimRef.current,
          power: DEFAULT_POWER_RATIO,
          isLocked: false,
        };
        updateAimAngle(0);
      }
      syncUiFromSnapshot(session);
    },
    [clearDragState, syncUiFromSnapshot, updateAimAngle],
  );

  const handleUndo = useCallback(() => {
    const session = sessionRef.current;
    if (!session) {
      return;
    }
    const result = session.undo();
    if (!result) {
      return;
    }
    clearDragState();
    placementPreviewRef.current = null;
    cushionImpactsRef.current = [];

    const { restoredShot, snapshot } = result;
    const awaitingFreeBall =
      snapshot.rules.mode === "rule-break" &&
      snapshot.rules.isFreeBallActive &&
      snapshot.rules.freeBallBallId === null;
    const lockRestoredAngle = snapshot.phase === "AIMING" && !awaitingFreeBall;

    prevPhaseRef.current = snapshot.phase;
    tipOffsetRef.current = { ...restoredShot.tipOffset };
    setTipOffset({ ...restoredShot.tipOffset });
    setPowerRatio(restoredShot.power);
    hasFineTunedRef.current = true;
    aimRef.current = {
      ...aimRef.current,
      angleRad: restoredShot.angleRad,
      power: restoredShot.power,
      isLocked: lockRestoredAngle,
      preview: lockRestoredAngle ? session.computeAimPreview(restoredShot.angleRad) : null,
    };
    setIsAngleLocked(lockRestoredAngle);
    setAimAngleDegText(formatDegrees(restoredShot.angleRad));
    syncUiFromSnapshot(session);
  }, [clearDragState, syncUiFromSnapshot]);

  const handleNominateFreeBall = useCallback(
    (ballId: number) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      if (session.nominateFreeBall(ballId)) {
        aimRef.current = {
          ...aimRef.current,
          preview: session.computeAimPreview(aimRef.current.angleRad),
        };
        syncUiFromSnapshot(session);
      }
    },
    [syncUiFromSnapshot],
  );

  const handleFoulDecision = useCallback(
    (action: FoulDecisionAction) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      soundEngineRef.current?.unlock();
      if (!session.resolveFoulDecision(action)) {
        return;
      }

      hasFineTunedRef.current = false;
      setIsAngleLocked(false);
      if (action === "miss") {
        cushionImpactsRef.current = [];
      }

      const nextSnap = session.getSnapshot();
      prevPhaseRef.current = nextSnap.phase;
      if (nextSnap.phase === "PLACING_CUE_BALL") {
        const defPreview = buildDefaultPlacementPreview(session);
        placementPreviewRef.current = defPreview;
        setIsPlacementValid(defPreview.isValid);
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview: null,
        };
      } else {
        placementPreviewRef.current = null;
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview:
            nextSnap.phase === "AIMING" &&
            !(nextSnap.rules.isFreeBallActive && nextSnap.rules.freeBallBallId === null)
              ? session.computeAimPreview(aimRef.current.angleRad)
              : null,
        };
      }

      syncUiFromSnapshot(session);
    },
    [syncUiFromSnapshot],
  );

  const confirmCueBallAt = useCallback(
    (x: number, y: number) => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      if (session.placeCueBall(x, y)) {
        placementPreviewRef.current = null;
        hasFineTunedRef.current = false;
        updateAimAngle(0);
        syncUiFromSnapshot(session);
      }
    },
    [syncUiFromSnapshot, updateAimAngle],
  );

  const confirmCurrentCuePlacement = useCallback(() => {
    const preview = placementPreviewRef.current;
    if (!preview || !preview.isValid) {
      return;
    }
    confirmCueBallAt(preview.x, preview.y);
  }, [confirmCueBallAt]);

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
      if (event.key === "Escape") {
        if (dragStateRef.current) {
          clearDragState();
          return;
        }
        if (aimRef.current.isLocked) {
          unlockAim();
          return;
        }
      }

      if (isTextEditableTarget(event.target)) {
        return;
      }

      const lower = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && lower === "z") {
        event.preventDefault();
        handleUndo();
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && lower === "u" && !event.repeat) {
        event.preventDefault();
        handleUndo();
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && lower === "t" && !event.repeat) {
        event.preventDefault();
        setShowShotTrail((prev) => !prev);
        return;
      }

      const session = sessionRef.current;
      if (session) {
        const snap = session.getSnapshot();
        if (event.key === "Enter" && snap.phase === "PLACING_CUE_BALL") {
          event.preventDefault();
          soundEngineRef.current?.unlock();
          confirmCurrentCuePlacement();
          return;
        }

        // Manual nomination via keys 2~7 (yellow..black) for Free Ball or any-color turn
        const mappedColor = NOMINATION_KEY_MAP[event.key];
        if (mappedColor && snap.phase === "AIMING") {
          if (snap.rules.isFreeBallActive) {
            const candidate = snap.balls.find(
              (b) => !b.potted && b.kind === mappedColor && !isBallLegalOn(b, snap.rules.ballOn),
            );
            if (candidate) {
              event.preventDefault();
              handleNominateFreeBall(candidate.id);
            }
            return;
          }
          if (snap.rules.ballOn.kind === "any-color") {
            event.preventDefault();
            if (session.nominateColor(mappedColor)) {
              syncUiFromSnapshot(session);
            }
            return;
          }
        }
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

      if (lower === "z" && !event.ctrlKey && !event.metaKey && !event.altKey) {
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
  }, [
    clearDragState,
    confirmCurrentCuePlacement,
    handleGuidelineChange,
    handleNominateFreeBall,
    handleUndo,
    nudgeAimAngle,
    syncUiFromSnapshot,
    unlockAim,
  ]);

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

        // Synchronously refresh aim preview or D-Zone placement preview on exact transition frame,
        // and auto-center cue tip offset & shot power for the next shot once balls settle
        if (prevPhaseRef.current === "SIMULATING" && snapshot.phase !== "SIMULATING") {
          tipOffsetRef.current = { x: 0, y: 0 };
          setTipOffset({ x: 0, y: 0 });
          aimRef.current = {
            ...aimRef.current,
            power: DEFAULT_POWER_RATIO,
          };
          setPowerRatio(DEFAULT_POWER_RATIO);
        }

        if (prevPhaseRef.current === "SIMULATING" && snapshot.phase === "AIMING") {
          hasFineTunedRef.current = false;
          aimRef.current = {
            ...aimRef.current,
            preview: session.computeAimPreview(aimRef.current.angleRad),
          };
        } else if (prevPhaseRef.current !== "PLACING_CUE_BALL" && snapshot.phase === "PLACING_CUE_BALL") {
          const defPreview = buildDefaultPlacementPreview(session);
          placementPreviewRef.current = defPreview;
          setIsPlacementValid(defPreview.isValid);
          aimRef.current = {
            ...aimRef.current,
            isLocked: false,
            preview: null,
          };
          setIsAngleLocked(false);
        } else if (prevPhaseRef.current !== "FOUL_DECISION" && snapshot.phase === "FOUL_DECISION") {
          aimRef.current = {
            ...aimRef.current,
            isLocked: false,
            preview: null,
          };
          setIsAngleLocked(false);
        }
        prevPhaseRef.current = snapshot.phase;

        syncUiFromSnapshot(session);

        // Trigger real sampled Web Audio impulse sounds for cue strikes, ball clacks, cushions, and pots
        if (snapshot.recentEvents.length > 0) {
          soundEngineRef.current?.playEvents(snapshot.recentEvents);
        }

        // Smooth camera zoom loupe focused on target impact zone while Z is held during AIMING
        const cueBall = snapshot.balls.find((b) => b.kind === "cue" && !b.potted);
        const awaitingFreeBall =
          snapshot.rules.isFreeBallActive && snapshot.rules.freeBallBallId === null;
        const wantZoom =
          loupeHeldRef.current && snapshot.phase === "AIMING" && !awaitingFreeBall && Boolean(cueBall);
        const targetZoom = wantZoom ? LOUPE_TARGET_ZOOM : 1;
        const focus = wantZoom
          ? resolveLoupeFocus(aimRef.current.preview, cueBall, snapshot.table)
          : { x: snapshot.table.width * 0.5, y: snapshot.table.height * 0.5 };
        stepCamera(cameraRef.current, targetZoom, focus.x, focus.y, dt);

        // Collect cushion impact visuals only on firm impacts so gentle rail touches look crisp & stiff
        for (const ev of snapshot.recentEvents) {
          if (ev.kind === "cushion" && ev.impulse > 0.18) {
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

        const activeDrag = dragStateRef.current;
        const dragPlacement: FreeTableDragVisual | null =
          snapshot.phase === "AIMING" &&
          snapshot.rules.mode === "free-table" &&
          activeDrag &&
          activeDrag.isActive
            ? {
                ballId: activeDrag.ballId,
                ballKind: activeDrag.ballKind,
                preview: activeDrag.preview,
              }
            : null;

        const ruleVisuals: RuleVisualState = {
          placementPreview:
            snapshot.phase === "PLACING_CUE_BALL" ? placementPreviewRef.current : null,
          highlightedColor:
            snapshot.phase === "AIMING" &&
            snapshot.rules.mode === "rule-break" &&
            !snapshot.rules.isFreeBallActive
              ? resolveHighlightedColor(snapshot.rules, aimRef.current)
              : null,
          freeBall:
            snapshot.phase === "AIMING" &&
            snapshot.rules.mode === "rule-break" &&
            snapshot.rules.isFreeBallActive
              ? {
                  eligibleIds: getEligibleFreeBallIds(snapshot.balls, snapshot.rules.ballOn),
                  nominatedId: snapshot.rules.freeBallBallId,
                  ballOnPoints: ballOnBasePoints(snapshot.rules.ballOn),
                }
              : null,
          dragPlacement,
          showShotTrail: showShotTrailRef.current,
        };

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
            ruleVisuals,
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
    const drag = dragStateRef.current;
    if (drag && !drag.fromTray && snap.phase === "AIMING" && snap.rules.mode === "free-table") {
      if (!drag.isActive) {
        const movedPx = Math.hypot(pointer.x - drag.startX, pointer.y - drag.startY);
        if (movedPx >= DRAG_ACTIVATION_THRESHOLD_PX) {
          drag.isActive = true;
          setIsDraggingBall(true);
        }
      }
      if (drag.isActive) {
        const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
        const preview = session.previewBallPlacement(drag.ballId, worldPos.x, worldPos.y);
        drag.preview = preview;
        setIsDragValid((prev) => (prev === preview.isValid ? prev : preview.isValid));
      }
      return;
    }

    if (snap.phase === "PLACING_CUE_BALL") {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const preview = session.previewCueBallPlacement(worldPos.x, worldPos.y);
      placementPreviewRef.current = preview;
      setIsPlacementValid((prev) => (prev === preview.isValid ? prev : preview.isValid));
      return;
    }

    const cueActive = snap.balls.some((b) => b.kind === "cue" && !b.potted);
    const awaitingFreeBall = snap.rules.isFreeBallActive && snap.rules.freeBallBallId === null;
    if (snap.phase !== "AIMING" || !cueActive || awaitingFreeBall) {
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

    if (snap.phase === "PLACING_CUE_BALL") {
      if (event.button !== 0) {
        return;
      }
      soundEngineRef.current?.unlock();
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const preview = session.previewCueBallPlacement(worldPos.x, worldPos.y);
      placementPreviewRef.current = preview;
      setIsPlacementValid(preview.isValid);
      if (preview.isValid) {
        confirmCueBallAt(preview.x, preview.y);
      }
      return;
    }

    // Free Table mode: allow dragging any on-table ball even when the cue ball is currently potted
    if (
      snap.phase === "AIMING" &&
      snap.rules.mode === "free-table" &&
      event.button === 0 &&
      !aimRef.current.isLocked
    ) {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = snap.table.ballRadius * 1.45;
      const hitBall = snap.balls.find(
        (b) => !b.potted && Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (hitBall) {
        soundEngineRef.current?.unlock();
        const preview = session.previewBallPlacement(hitBall.id, hitBall.x, hitBall.y);
        dragStateRef.current = {
          ballId: hitBall.id,
          ballKind: hitBall.kind,
          startX: pointer.x,
          startY: pointer.y,
          fromTray: false,
          isActive: false,
          preview,
        };
        setIsDragValid(preview.isValid);
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }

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

    // Free Ball turn: player MUST click an eligible non-target ball to nominate before aiming/striking,
    // and can click another eligible non-target ball before striking to switch nomination.
    if (snap.rules.isFreeBallActive) {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = snap.table.ballRadius * 1.55;
      const clickedFreeBall = snap.balls.find(
        (b) =>
          !b.potted &&
          b.kind !== "cue" &&
          !isBallLegalOn(b, snap.rules.ballOn) &&
          Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (snap.rules.freeBallBallId === null) {
        if (clickedFreeBall) {
          handleNominateFreeBall(clickedFreeBall.id);
        }
        return;
      }
      if (clickedFreeBall && clickedFreeBall.id !== snap.rules.freeBallBallId) {
        handleNominateFreeBall(clickedFreeBall.id);
        return;
      }
    }

    // On an any-color turn (both before and after locking direction), clicking another colour ball
    // explicitly nominates it without deadlocking aim-lock or firing an unintended shot.
    if (!snap.rules.isFreeBallActive && snap.rules.ballOn.kind === "any-color") {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = snap.table.ballRadius * 1.45;
      const clickedColorBall = snap.balls.find(
        (b) =>
          !b.potted &&
          isColorBall(b.kind) &&
          Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (clickedColorBall && isColorBall(clickedColorBall.kind)) {
        const currentHighlight = resolveHighlightedColor(snap.rules, aimRef.current);
        const currentTargetColor = currentHighlight?.color ?? null;
        if (clickedColorBall.kind !== currentTargetColor) {
          if (session.nominateColor(clickedColorBall.kind)) {
            syncUiFromSnapshot(session);
          }
          return;
        }
      }
    }

    // Step 1: Left-click while unlocked -> lock current aim direction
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

  const commitFreeTableDropAt = useCallback(
    (ballId: number, pointerX: number, pointerY: number) => {
      const session = sessionRef.current;
      const vp = viewportRef.current;
      if (!session || !vp) {
        return;
      }
      const worldPos = screenToWorldWithCamera(pointerX, pointerY, vp, cameraRef.current);
      const finalPreview = session.previewBallPlacement(ballId, worldPos.x, worldPos.y);
      if (finalPreview.isValid && session.placeBall(ballId, finalPreview.x, finalPreview.y)) {
        aimRef.current = {
          ...aimRef.current,
          preview: session.computeAimPreview(aimRef.current.angleRad),
        };
        syncUiFromSnapshot(session);
      }
    },
    [syncUiFromSnapshot],
  );

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.fromTray) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const session = sessionRef.current;
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);

    if (drag.isActive) {
      if (pointer) {
        commitFreeTableDropAt(drag.ballId, pointer.x, pointer.y);
      }
      clearDragState();
      return;
    }

    // Quick click on an object ball without dragging -> lock aim direction normally (if cue is on table)
    const clickedBallKind = drag.ballKind;
    clearDragState();
    const cueActive = session?.getSnapshot().balls.some((b) => b.kind === "cue" && !b.potted);
    if (
      session &&
      vp &&
      pointer &&
      cueActive &&
      clickedBallKind !== "cue" &&
      !aimRef.current.isLocked
    ) {
      const lockedAngle =
        computeAimAngleFromPointer(pointer, vp, session) ?? aimRef.current.angleRad;
      updateAimAngle(lockedAngle);
      aimRef.current = {
        ...aimRef.current,
        isLocked: true,
      };
      setIsAngleLocked(true);
    }
  };

  const handleTrayBallPointerDown = (
    item: PottedTrayItem,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0) {
      return;
    }
    const session = sessionRef.current;
    const vp = viewportRef.current;
    const canvas = canvasRef.current;
    if (!session || !vp || !canvas) {
      return;
    }
    const snap = session.getSnapshot();
    if (snap.rules.mode !== "free-table" || snap.phase !== "AIMING") {
      return;
    }
    event.preventDefault();
    soundEngineRef.current?.unlock();
    unlockAim();

    const initialWorld = { x: snap.table.width * 0.5, y: snap.table.height * 0.5 };
    const initialPreview = session.previewBallPlacement(item.ballId, initialWorld.x, initialWorld.y);
    dragStateRef.current = {
      ballId: item.ballId,
      ballKind: item.kind,
      startX: event.clientX,
      startY: event.clientY,
      fromTray: true,
      isActive: true,
      preview: initialPreview,
    };
    setIsDraggingBall(true);
    setIsDragValid(initialPreview.isValid);

    const onWindowPointerMove = (moveEvent: PointerEvent) => {
      const curDrag = dragStateRef.current;
      const curVp = viewportRef.current;
      const curCanvas = canvasRef.current;
      if (!curDrag || !curVp || !curCanvas) {
        return;
      }
      const rect = curCanvas.getBoundingClientRect();
      const px = moveEvent.clientX - rect.left;
      const py = moveEvent.clientY - rect.top;
      const worldPos = screenToWorldWithCamera(px, py, curVp, cameraRef.current);
      const preview = session.previewBallPlacement(curDrag.ballId, worldPos.x, worldPos.y);
      curDrag.preview = preview;
      setIsDragValid((prev) => (prev === preview.isValid ? prev : preview.isValid));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
    };

    const onWindowPointerUp = (upEvent: PointerEvent) => {
      cleanup();
      const curDrag = dragStateRef.current;
      const curVp = viewportRef.current;
      const curCanvas = canvasRef.current;
      if (curDrag && curVp && curCanvas) {
        const rect = curCanvas.getBoundingClientRect();
        const insideCanvas =
          upEvent.clientX >= rect.left &&
          upEvent.clientX <= rect.right &&
          upEvent.clientY >= rect.top &&
          upEvent.clientY <= rect.bottom;
        if (insideCanvas) {
          commitFreeTableDropAt(curDrag.ballId, upEvent.clientX - rect.left, upEvent.clientY - rect.top);
        }
      }
      clearDragState();
    };

    const onWindowPointerCancel = () => {
      cleanup();
      clearDragState();
    };

    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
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
    tipOffsetRef.current = { x: 0, y: 0 };
    setTipOffset({ x: 0, y: 0 });
    setPowerRatio(DEFAULT_POWER_RATIO);
    hasFineTunedRef.current = false;
    cushionImpactsRef.current = [];
    const nextSnap = session.resetRack();
    prevPhaseRef.current = nextSnap.phase;

    if (nextSnap.phase === "PLACING_CUE_BALL") {
      const defPreview = buildDefaultPlacementPreview(session);
      placementPreviewRef.current = defPreview;
      setIsPlacementValid(defPreview.isValid);
      aimRef.current = {
        ...aimRef.current,
        power: DEFAULT_POWER_RATIO,
        isLocked: false,
        preview: null,
      };
    } else {
      placementPreviewRef.current = null;
      aimRef.current = {
        ...aimRef.current,
        power: DEFAULT_POWER_RATIO,
        isLocked: false,
      };
      updateAimAngle(0);
    }
    syncUiFromSnapshot(session);
  };

  const maxTipOffsetRatio = sessionRef.current.getSnapshot().physics.maxTipOffsetRatio;
  const effectiveMuted = isMuted || volume <= 0;
  const activeGuidelineLabel =
    GUIDELINE_OPTIONS.find((opt) => opt.value === guidelineLevel)?.label ?? "练习";

  const activeColorDisplay: ColorBallKind | null =
    rules.ballOn.kind === "color"
      ? rules.ballOn.color
      : rules.ballOn.kind === "any-color"
        ? rules.nominationSource === "manual"
          ? rules.nominatedColor
          : autoLockedColor
        : null;

  const awaitingFreeBallNomination =
    rules.mode === "rule-break" &&
    phase === "AIMING" &&
    rules.isFreeBallActive &&
    rules.freeBallBallId === null;
  const nominatedFreeBallOption =
    rules.isFreeBallActive && rules.freeBallBallId !== null
      ? (freeBallOptions.find((opt) => opt.id === rules.freeBallBallId) ?? null)
      : null;
  const currentBallOnPoints = ballOnBasePoints(rules.ballOn);

  const ballOnLabel =
    phase === "FRAME_OVER"
      ? "单局已清台"
      : rules.isFreeBallActive
        ? nominatedFreeBallOption
          ? `自由球：${nominatedFreeBallOption.label}（按 ${currentBallOnPoints} 分）`
          : "自由球：请先指球"
        : rules.isRespottedBlack
          ? "平分争黑 · 黑球 (7)"
          : rules.ballOn.kind === "red"
            ? `目标：红球（剩 ${rules.redsRemaining}）`
            : rules.ballOn.kind === "any-color"
              ? activeColorDisplay
                ? `目标：${COLOR_LABELS_ZH[activeColorDisplay]} (${COLOR_POINTS[activeColorDisplay]})`
                : "目标：任意彩球"
              : `清彩：${COLOR_LABELS_ZH[rules.ballOn.color]} (${COLOR_POINTS[rules.ballOn.color]})`;

  const ballOnDotClass =
    rules.isFreeBallActive
      ? nominatedFreeBallOption
        ? nominatedFreeBallOption.kind
        : "any-color"
      : rules.ballOn.kind === "red"
        ? "red"
        : activeColorDisplay
          ? activeColorDisplay
          : "any-color";

  const controlsDisabled = phase !== "AIMING" || awaitingFreeBallNomination;
  const canvasCursorClass =
    isDraggingBall
      ? isDragValid
        ? "is-placing"
        : "is-placing-invalid"
      : phase === "PLACING_CUE_BALL"
        ? isPlacementValid
          ? "is-placing"
          : "is-placing-invalid"
        : awaitingFreeBallNomination
          ? "is-free-ball-pick"
          : isAngleLocked
            ? "is-locked"
            : "";

  const stageNotice = (() => {
    if (isDraggingBall && !isDragValid) {
      return {
        kind: "foul" as const,
        text: "位置与台面其他球重叠（< 2R + 0.5 mm），请移至空白处放置",
      };
    }
    if (isDraggingBall) {
      return {
        kind: "info" as const,
        text: "自由摆球：拖动到有效库边内空白处松手即可落球（按 Esc 取消）",
      };
    }
    if (rules.mode === "free-table") {
      return null;
    }
    if (phase === "FOUL_DECISION") {
      return null;
    }
    if (phase === "AIMING" && rules.isFreeBallActive) {
      return null;
    }
    if (phase === "FRAME_OVER") {
      return {
        kind: "frame-over" as const,
        text: `单局清台完成 · 局分 ${rules.frameScore} : ${rules.opponentScore} · 历史最高单杆 ${rules.highestBreak}`,
      };
    }
    if (phase === "PLACING_CUE_BALL" && !isPlacementValid) {
      return {
        kind: "foul" as const,
        text: "位置与台面球重叠（< 2R + 0.5 mm），请移至开球区空白处",
      };
    }
    if (phase === "PLACING_CUE_BALL" && rules.isRespottedBlack) {
      return {
        kind: "respotted" as const,
        text: "平分争黑！黑球已复位，请在开球区（D-Zone）放置母球",
      };
    }
    if (phase !== "SIMULATING" && rules.lastOutcome?.isFoul) {
      const respotSuffix =
        rules.lastOutcome.respottedColors.length > 0
          ? ` · 已复位${rules.lastOutcome.respottedColors.map((c) => COLOR_LABELS_ZH[c]).join("、")}`
          : "";
      const placeSuffix =
        phase === "PLACING_CUE_BALL" ? " · 请在开球区（D-Zone）重新放置母球" : "";
      return {
        kind: "foul" as const,
        text: `犯规 +${rules.lastOutcome.foulPoints} · ${rules.lastOutcome.foulReasons.join(" / ")}${respotSuffix}${placeSuffix}`,
      };
    }
    if (phase === "PLACING_CUE_BALL") {
      return {
        kind: "info" as const,
        text: "开球区摆球：移动光标选位，单击或按 Enter 确认放置母球",
      };
    }
    return null;
  })();

  const bottomHint =
    isDraggingBall
      ? "自由摆球拖拽中：松开鼠标放置球体（拖出库边自动钳制，重叠位置禁止落球）"
      : phase === "FRAME_OVER"
        ? "本局已结束 · 点击「再来一局」或右上角「重新摆球」开启新的一局"
        : phase === "FOUL_DECISION"
          ? "犯规判罚待决策：请在桌面面板选择继续击打、复位重打（Miss）或启用自由球（Free Ball）"
          : phase === "PLACING_CUE_BALL"
            ? "开球区（D-Zone）摆球：移动光标自动贴合边线 · 单击或按 Enter 确认落球"
            : phase === "SIMULATING"
              ? "按住 Space 键可 3× 无损快进收尾滚动 · U / Ctrl+Z 随时悔杆"
              : awaitingFreeBallNomination
                ? "自由球已启用（出杆已锁定）：请点击台面发光的非目标球、顶部按钮或按 2~7 完成指球"
                : isAngleLocked
                  ? "方向已锁定：滚轮 / ←→ / Shift 微调 0.02°，按住 Z 放大，调好力度左键出杆（右键 / Esc 解锁）"
                  : rules.mode === "free-table"
                    ? "自由摆球模式：直接拖拽台面任意球或从左下球槽拖回台面 · 左键锁定方向 · U / Ctrl+Z 悔杆"
                    : rules.isFreeBallActive
                      ? "自由球已指：可瞄准出杆（落袋按目标球计分并复位；出杆前可点击其他非目标球改指）"
                      : rules.ballOn.kind === "any-color"
                        ? "彩球回合：瞄准自动锁定彩球，点击台面彩球或按 2~7 手动指球 · 左键锁定方向"
                        : "移鼠瞄准 · 滚轮 / ←→ / Shift 0.02° 微调 · Z 放大 · U/Ctrl+Z 悔杆 · 左键锁定方向";

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" />
          <h1>2D 硬核斯诺克</h1>
          <button
            type="button"
            className={`badge mode-badge-btn ${rules.mode === "free-table" ? "is-free-table" : ""}`}
            onClick={(event) => {
              event.currentTarget.blur();
              handleModeChange(rules.mode === "rule-break" ? "free-table" : "rule-break");
            }}
            title="点击快速切换「规则清台练习」与「自由摆球模式」"
          >
            {rules.mode === "rule-break" ? "规则清台练习" : "自由摆球模式"}
          </button>
        </div>

        <div className="status-group">
          {rules.mode === "rule-break" ? (
            <>
              <span
                className={`ball-on-pill ${rules.isRespottedBlack ? "is-respotted" : ""} ${rules.isFreeBallActive ? "is-free-ball" : ""}`}
              >
                <span className={`ball-dot ${ballOnDotClass}`} />
                {ballOnLabel}
              </span>

              <span className="metric-chip">
                单杆 <strong>{rules.currentBreak}</strong>
              </span>
              <span className="metric-chip">
                最高 <strong>{rules.highestBreak}</strong>
              </span>
              <span className="metric-chip">
                剩余 <strong>{rules.remainingPoints}</strong>
              </span>
              <span className="metric-chip" title="本局得分 : 犯规罚分（平分进入争黑）">
                局分 <strong>{rules.frameScore}:{rules.opponentScore}</strong>
              </span>
            </>
          ) : (
            <span className="ball-on-pill is-free-table-pill">
              自由摆球 · {RACK_PRESET_LABELS_ZH[activePreset]}（可拖拽任意球）
            </span>
          )}

          <button
            type="button"
            className="undo-btn"
            disabled={undoDepth === 0}
            onClick={(event) => {
              event.currentTarget.blur();
              handleUndo();
            }}
            title="退回上一杆球位、规则状态及上次瞄准角度与击球点（快捷键 U 或 Ctrl+Z）"
          >
            悔杆{undoDepth > 0 ? ` (${undoDepth})` : ""}
          </button>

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
            <span className="toolbar-label">模式</span>
            <div className="segmented-toggle" role="group" aria-label="练球模式">
              <button
                type="button"
                className={`seg-btn ${rules.mode === "rule-break" ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  handleModeChange("rule-break");
                }}
              >
                规则清台
              </button>
              <button
                type="button"
                className={`seg-btn ${rules.mode === "free-table" ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  handleModeChange("free-table");
                }}
              >
                自由摆球
              </button>
            </div>
          </div>

          <div className="toolbar-section">
            <span className="toolbar-label">阵型</span>
            <div className="segmented-toggle" role="group" aria-label="摆球阵型">
              {RACK_PRESET_ORDER.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`seg-btn ${activePreset === preset ? "active" : ""}`}
                  onClick={(event) => {
                    event.currentTarget.blur();
                    handleLoadPreset(preset);
                  }}
                >
                  {RACK_PRESET_LABELS_ZH[preset]}
                </button>
              ))}
            </div>
          </div>

          <div className="toolbar-section">
            <span className="toolbar-label">残影 (T)</span>
            <div className="segmented-toggle" role="group" aria-label="上一杆轨迹残影">
              <button
                type="button"
                className={`seg-btn ${showShotTrail ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  setShowShotTrail(true);
                }}
              >
                开启
              </button>
              <button
                type="button"
                className={`seg-btn ${!showShotTrail ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  setShowShotTrail(false);
                }}
              >
                隐藏
              </button>
            </div>
          </div>

          <div className="toolbar-section">
            <span className="toolbar-label">辅助线 (G)</span>
            <div className="segmented-toggle" role="group" aria-label="辅助线档位">
              {GUIDELINE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`seg-btn ${guidelineLevel === opt.value ? "active" : ""}`}
                  onClick={(event) => {
                    event.currentTarget.blur();
                    handleGuidelineChange(opt.value);
                  }}
                  title="切换辅助线档位（快捷键 G）"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="toolbar-section">
            <span className="toolbar-label">母球</span>
            <div className="segmented-toggle" role="group" aria-label="母球样式">
              <button
                type="button"
                className={`seg-btn ${cueBallStyle === "classic" ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  setCueBallStyle("classic");
                }}
              >
                纯白
              </button>
              <button
                type="button"
                className={`seg-btn ${cueBallStyle === "pro-cup" ? "active" : ""}`}
                onClick={(event) => {
                  event.currentTarget.blur();
                  setCueBallStyle("pro-cup");
                }}
              >
                6红点
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="table-stage" ref={containerRef}>
        <canvas
          ref={canvasRef}
          className={`snooker-canvas ${canvasCursorClass}`}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(event) => event.preventDefault()}
        />

        {rules.mode === "free-table" && phase === "AIMING" && pottedTrayItems.length > 0 && (
          <aside className="pocket-tray" aria-label="已落袋球槽（拖回台面）">
            <span className="pocket-tray-label">球槽（按住拖上台）</span>
            <div className="pocket-tray-balls">
              {pottedTrayItems.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  className="tray-ball-chip"
                  onPointerDown={(event) => handleTrayBallPointerDown(item, event)}
                  title={`按住将${item.label}拖回台面`}
                >
                  <span className={`ball-dot ${item.kind}`} />
                  {item.label}
                  {item.count > 1 ? ` ×${item.count}` : ""}
                </button>
              ))}
            </div>
          </aside>
        )}

        {rules.mode === "rule-break" &&
          phase === "FOUL_DECISION" &&
          rules.pendingFoulDecision &&
          rules.lastOutcome && (
          <section className="foul-decision-panel" role="dialog" aria-label="犯规决策面板">
            <div className="foul-decision-header">
              <span className="foul-decision-title">犯规判罚</span>
              <span className="foul-decision-penalty">罚分 +{rules.lastOutcome.foulPoints}</span>
            </div>
            <ul className="foul-reason-list">
              {rules.lastOutcome.foulReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
            {rules.lastOutcome.respottedColors.length > 0 && (
              <p className="foul-decision-meta">
                已复位彩球：
                {rules.lastOutcome.respottedColors.map((c) => COLOR_LABELS_ZH[c]).join("、")}
              </p>
            )}
            {rules.pendingFoulDecision.canTakeFreeBall && (
              <p className="foul-decision-snooker">
                已触发障碍球（斯诺克）几何判定：母球无法完整看到任意目标球两侧薄边，可启用自由球。
              </p>
            )}
            <div className="foul-decision-actions">
              <button
                type="button"
                className="foul-btn primary"
                onClick={() => handleFoulDecision("continue")}
              >
                {rules.pendingFoulDecision.nextPhaseOnContinue === "PLACING_CUE_BALL"
                  ? "继续（开球区摆球）"
                  : "继续击打"}
              </button>
              {rules.pendingFoulDecision.canCallMiss && (
                <button
                  type="button"
                  className="foul-btn miss"
                  onClick={() => handleFoulDecision("miss")}
                >
                  复位重打（Miss）
                </button>
              )}
              {rules.pendingFoulDecision.canTakeFreeBall && (
                <button
                  type="button"
                  className="foul-btn free-ball"
                  onClick={() => handleFoulDecision("free-ball")}
                >
                  启用自由球（Free Ball）
                </button>
              )}
            </div>
          </section>
        )}

        {rules.mode === "rule-break" && phase === "AIMING" && rules.isFreeBallActive && (
          <div className={`free-ball-bar ${awaitingFreeBallNomination ? "is-locked" : ""}`}>
            <span className="free-ball-bar-text">
              {awaitingFreeBallNomination
                ? `自由球指球（必选，按 ${currentBallOnPoints} 分计）：`
                : `已指自由球：${nominatedFreeBallOption?.label ?? ""}（按 ${currentBallOnPoints} 分计，可切换）`}
            </span>
            <div className="free-ball-chips">
              {freeBallOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`free-ball-chip ${rules.freeBallBallId === opt.id ? "active" : ""}`}
                  onClick={() => handleNominateFreeBall(opt.id)}
                >
                  <span className={`ball-dot ${opt.kind}`} />
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {stageNotice && (
          <div className={`stage-notice ${stageNotice.kind}`}>
            <span>{stageNotice.text}</span>
            {stageNotice.kind === "frame-over" && (
              <button type="button" className="frame-over-btn" onClick={handleReset}>
                再来一局
              </button>
            )}
          </div>
        )}

        {isLoupeActive && phase === "AIMING" && !awaitingFreeBallNomination && (
          <div className="stage-badge loupe-badge">局部放大 {LOUPE_TARGET_ZOOM.toFixed(1)}× · 松开 Z 恢复全桌</div>
        )}

        {isFastForwarding && phase === "SIMULATING" && (
          <div className="stage-badge ff-badge">3× 无损快进中 · 松开 Space 恢复常速</div>
        )}
      </main>

      <footer className="bottom-dock">
        <span className="hint">{bottomHint}</span>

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
              disabled={controlsDisabled}
            />
            <span className="power-value">{Math.round(powerRatio * 100)}%</span>
            <span
              className="power-pace-tag"
              title="按标准 12ft 斯诺克球台开球线平击顶库的估算库数参考"
            >
              {describePowerPace(powerRatio)}
            </span>
            {isAngleLocked && phase === "AIMING" && (
              <button type="button" className="unlock-btn" onClick={unlockAim}>
                解锁方向
              </button>
            )}
          </div>

          <CueTipControl
            offset={tipOffset}
            maxTipOffsetRatio={maxTipOffsetRatio}
            disabled={controlsDisabled}
            onChange={setTipOffset}
          />
        </div>
      </footer>
    </div>
  );
}
