import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createSnookerSoundEngine, type SnookerSoundEngine } from "./audio/soundEngine";
import { CueTipControl } from "./components/CueTipControl";
import { MatchScoreBar, type OnlineMatchBarMeta } from "./components/MatchScoreBar";
import { MatchScorePanel } from "./components/MatchScorePanel";
import { type LocalMatchConfig, MatchSetupModal } from "./components/MatchSetupModal";
import { MatchSummaryModal, type OnlineSummaryReadyState } from "./components/MatchSummaryModal";
import { OnlineLobbyModal } from "./components/OnlineLobbyModal";
import { computeAimPreview as computeTableAimPreview } from "./core/aimPreview";
import { computeCuePostImpactTrail } from "./core/cueTrajectoryPreview";
import { ESCAPE_DRILLS, getEscapeDrillById } from "./core/escapeDrills";
import { createMatchSession } from "./core/matchSession";
import { buildTableGeometry, type TableGeometry } from "./core/pockets";
import { createPracticeSession } from "./core/practiceSession";
import { RACK_PRESET_LABELS_ZH } from "./core/rack";
import {
  computeStunTipRecommendation,
  type StunGuideRecommendation,
} from "./core/stunGuide";
import {
  ballKindLabelZh,
  ballOnBasePoints,
  COLOR_LABELS_ZH,
  COLOR_POINTS,
  evaluateCueBallPlacement,
  findDefaultDZonePlacement,
  getEligibleFreeBallIds,
  isBallLegalOn,
  isColorBall,
  resolveCuePlacementArea,
} from "./core/rules";
import type {
  AimPreview,
  BallKind,
  BallOn,
  BallSnapshot,
  ColorBallKind,
  CuePlacementPreview,
  CuePostImpactTrail,
  CueTipOffset,
  FoulDecisionAction,
  MatchFoulDecisionAction,
  MatchPhase,
  MatchSession,
  MatchSnapshot,
  MatchState,
  NominationSource,
  PhysicsConfig,
  PhysicsEvent,
  PlayerSeat,
  PracticeMode,
  PracticeSession,
  RackPresetId,
  RuleState,
  SessionPhase,
  SessionSnapshot,
  TableDimensions,
} from "./core/types";
import {
  createOnlineClient,
  loadSavedOnlineSession,
  type OnlineClient,
  type OnlineConnectionState,
} from "./net/onlineClient";
import { createOnlineShotReplayer, type OnlineShotReplayer } from "./net/onlineReplay";
import {
  normalizeRoomCode,
  type OpponentPreviewMessage,
  type RoomSettings,
  type RoomStatePayload,
  type ServerToClientMessage,
} from "./shared/protocol";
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
  type MatchGuidelineLevel,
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
const ONLINE_SYNC_THROTTLE_MS = 60;
const STUN_DISTANCE_EPSILON_METERS = 0.002;

const HIDDEN_AIM_STATE: AimVisualState = {
  angleRad: 0,
  power: 0,
  isLocked: false,
  guidelineLevel: "hardcore",
  preview: null,
  hidden: true,
};

type GuidelineOption = { readonly value: GuidelineLevel; readonly label: string };

const PRACTICE_GUIDELINE_OPTIONS: readonly GuidelineOption[] = [
  { value: "beginner", label: "新手" },
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准" },
  { value: "hardcore", label: "硬核" },
];

const MATCH_GUIDELINE_OPTIONS: readonly (GuidelineOption & {
  readonly value: MatchGuidelineLevel;
})[] = [
  { value: "practice", label: "练习" },
  { value: "standard", label: "标准" },
  { value: "hardcore", label: "硬核" },
];

const RACK_PRESET_ORDER: readonly RackPresetId[] = [
  "standard",
  "snake-clearance",
  "black-spot-break",
  "long-pot-screw",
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

const DEFAULT_LOCAL_MATCH_CONFIG: LocalMatchConfig = {
  playerNames: ["玩家 1", "玩家 2"],
  bestOf: 1,
  openingChoice: "random",
  guidelineLevel: "standard",
};

type AppMode = "practice" | "local-match" | "online-match";
type ActiveSession = PracticeSession | MatchSession;

interface ActiveTurnState {
  readonly kind: AppMode;
  readonly session: ActiveSession | null;
  readonly snapshot: SessionSnapshot | MatchSnapshot;
  readonly phase: SessionPhase | MatchPhase;
  readonly table: TableDimensions;
  readonly balls: readonly BallSnapshot[];
  readonly ballOn: BallOn;
  readonly nominatedColor: ColorBallKind | null;
  readonly nominationSource: NominationSource;
  readonly isFreeBallActive: boolean;
  readonly freeBallBallId: number | null;
  readonly isRuleEnforced: boolean;
  readonly isPracticeFreeTable: boolean;
  readonly canAct: boolean;
}

function buildDefaultPlacementPreview(session: ActiveSession): CuePlacementPreview {
  const snap = session.getSnapshot();
  if (resolveCuePlacementArea(snap) === "full-table") {
    const cue = snap.balls.find((b) => b.kind === "cue");
    if (cue) return session.previewCueBallPlacement(cue.x, cue.y);
  }
  const defPos = findDefaultDZonePlacement(snap.balls, snap.table);
  return session.previewCueBallPlacement(defPos.x, defPos.y);
}

function buildDefaultPlacementPreviewFromSnapshot(
  balls: readonly BallSnapshot[],
  table: TableDimensions,
): CuePlacementPreview {
  const defPos = findDefaultDZonePlacement(balls, table);
  return evaluateCueBallPlacement(defPos.x, defPos.y, balls, table);
}

function clearRoomQueryParam(): void {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("room")) {
      url.searchParams.delete("room");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore history API restrictions
  }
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

interface BeginnerTrailCache {
  readonly table: TableDimensions;
  readonly physics: PhysicsConfig;
  readonly angleRad: number;
  readonly power: number;
  readonly tipX: number;
  readonly tipY: number;
  readonly onTableBallData: readonly number[];
  readonly trail: CuePostImpactTrail | null;
}

function resolveHighlightedColor(
  state: {
    readonly ballOn: BallOn;
    readonly nominationSource: NominationSource;
    readonly nominatedColor: ColorBallKind | null;
  },
  aim: AimVisualState,
): RuleVisualState["highlightedColor"] {
  if (state.ballOn.kind === "color") {
    return { color: state.ballOn.color, source: "clearance" };
  }
  if (state.ballOn.kind === "any-color") {
    if (state.nominationSource === "manual" && state.nominatedColor !== null) {
      return { color: state.nominatedColor, source: "manual" };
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

  const matchSessionRef = useRef<MatchSession | null>(null);
  const onlineClientRef = useRef<OnlineClient | null>(null);
  const onlineReplayRef = useRef<OnlineShotReplayer | null>(null);
  if (onlineReplayRef.current === null) {
    onlineReplayRef.current = createOnlineShotReplayer();
  }
  const onlineRoomRef = useRef<RoomStatePayload | null>(null);
  const onlineMySeatRef = useRef<PlayerSeat | null>(null);
  const onlineConnectionStateRef = useRef<OnlineConnectionState>("disconnected");
  const opponentAimRef = useRef<AimVisualState | null>(null);
  const awaitingStrikeEchoRef = useRef<boolean>(false);
  const lastOnlineReplaySnapshotRef = useRef<MatchSnapshot | null>(null);
  const awaitingSettledSeqRef = useRef<number | null>(null);
  const lastAimSyncAtRef = useRef<number>(0);
  const lastPlacementSyncAtRef = useRef<number>(0);
  const aimSyncTrailingTimerRef = useRef<number | null>(null);
  const placementSyncTrailingTimerRef = useRef<number | null>(null);
  const pendingPlacementSyncRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const pendingInviteRoomCodeRef = useRef<string>("");
  const cachedGeometryRef = useRef<{ table: TableDimensions; geometry: TableGeometry } | null>(null);
  const beginnerTrailCacheRef = useRef<BeginnerTrailCache | null>(null);

  const appModeRef = useRef<AppMode>("practice");
  const practiceGuidelineRef = useRef<GuidelineLevel>("practice");
  const prevMatchSeatRef = useRef<PlayerSeat | null>(null);
  const prevOnlineFrameRef = useRef<number | null>(null);
  const turnToastTimerRef = useRef<number | null>(null);
  const lastShiftPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const hasFineTunedRef = useRef<boolean>(false);
  const prevPhaseRef = useRef<SessionPhase | MatchPhase>(initialSnapshot.phase);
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

  const [appMode, setAppMode] = useState<AppMode>("practice");
  const [phase, setPhase] = useState<SessionPhase>(initialSnapshot.phase);
  const [cuePlacementArea, setCuePlacementArea] = useState(initialSnapshot.cuePlacementArea);
  const [rules, setRules] = useState<RuleState>(initialSnapshot.rules);
  const [matchPhase, setMatchPhase] = useState<MatchPhase>("PLACING_CUE_BALL");
  const [matchState, setMatchState] = useState<MatchState | null>(null);
  const [matchConfig, setMatchConfig] = useState<LocalMatchConfig>(DEFAULT_LOCAL_MATCH_CONFIG);
  const [isMatchSetupOpen, setIsMatchSetupOpen] = useState<boolean>(false);
  const [onlineRoom, setOnlineRoom] = useState<RoomStatePayload | null>(null);
  const [lanInviteHosts, setLanInviteHosts] = useState<readonly string[]>([]);
  const [onlineMySeat, setOnlineMySeat] = useState<PlayerSeat | null>(null);
  const [onlineConnectionState, setOnlineConnectionState] =
    useState<OnlineConnectionState>("disconnected");
  const [onlineReplaying, setOnlineReplaying] = useState<boolean>(false);
  const [isOnlineLobbyOpen, setIsOnlineLobbyOpen] = useState<boolean>(false);
  const [onlineLobbyTab, setOnlineLobbyTab] = useState<"create" | "join">("create");
  const [onlineLobbyInitialCode, setOnlineLobbyInitialCode] = useState<string>("");
  const [onlineErrorText, setOnlineErrorText] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<"concede" | "exit-match" | null>(null);
  const [turnToast, setTurnToast] = useState<string | null>(null);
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
  const [stunTargetDistance, setStunTargetDistance] = useState<number | null>(() => {
    const preview = aimRef.current.preview;
    return preview && preview.hit.kind === "ball" ? preview.travelDistance : null;
  });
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
  const isMatchSummaryOpen =
    (appMode === "local-match" || appMode === "online-match") &&
    !onlineReplaying &&
    (matchPhase === "FRAME_OVER" || matchPhase === "MATCH_OVER");
  const anyModalOpen =
    isMatchSetupOpen || isOnlineLobbyOpen || confirmDialog !== null || isMatchSummaryOpen;
  const isModalOpenRef = useRef<boolean>(false);
  isModalOpenRef.current = anyModalOpen;

  const getTableGeometry = useCallback((table: TableDimensions): TableGeometry => {
    if (cachedGeometryRef.current && cachedGeometryRef.current.table === table) {
      return cachedGeometryRef.current.geometry;
    }
    const geometry = buildTableGeometry(table);
    cachedGeometryRef.current = { table, geometry };
    return geometry;
  }, []);

  const clearOnlineSyncTimers = useCallback(() => {
    if (aimSyncTrailingTimerRef.current !== null) {
      window.clearTimeout(aimSyncTrailingTimerRef.current);
      aimSyncTrailingTimerRef.current = null;
    }
    if (placementSyncTrailingTimerRef.current !== null) {
      window.clearTimeout(placementSyncTrailingTimerRef.current);
      placementSyncTrailingTimerRef.current = null;
    }
    pendingPlacementSyncRef.current = null;
  }, []);

  const sendCurrentOnlineAimNow = useCallback(() => {
    if (
      appModeRef.current !== "online-match" ||
      onlineConnectionStateRef.current !== "connected" ||
      onlineReplayRef.current?.isActive() ||
      awaitingStrikeEchoRef.current
    ) {
      return;
    }
    const room = onlineRoomRef.current;
    const seat = onlineMySeatRef.current;
    if (
      !room ||
      !room.snapshot ||
      seat === null ||
      room.snapshot.phase !== "AIMING" ||
      room.snapshot.match.activeSeat !== seat
    ) {
      return;
    }
    lastAimSyncAtRef.current = performance.now();
    onlineClientRef.current?.send({
      type: "aim_sync",
      angleRad: aimRef.current.angleRad,
      power: aimRef.current.power,
      tipOffset: tipOffsetRef.current,
      isLocked: aimRef.current.isLocked,
    });
  }, []);

  const emitOnlineAimSync = useCallback(
    (force = false) => {
      if (
        appModeRef.current !== "online-match" ||
        onlineConnectionStateRef.current !== "connected" ||
        onlineReplayRef.current?.isActive() ||
        awaitingStrikeEchoRef.current
      ) {
        return;
      }
      const room = onlineRoomRef.current;
      const seat = onlineMySeatRef.current;
      if (
        !room ||
        !room.snapshot ||
        seat === null ||
        room.snapshot.phase !== "AIMING" ||
        room.snapshot.match.activeSeat !== seat
      ) {
        return;
      }
      const now = performance.now();
      const elapsed = now - lastAimSyncAtRef.current;
      if (force || elapsed >= ONLINE_SYNC_THROTTLE_MS) {
        if (aimSyncTrailingTimerRef.current !== null) {
          window.clearTimeout(aimSyncTrailingTimerRef.current);
          aimSyncTrailingTimerRef.current = null;
        }
        sendCurrentOnlineAimNow();
        return;
      }
      if (aimSyncTrailingTimerRef.current === null) {
        aimSyncTrailingTimerRef.current = window.setTimeout(() => {
          aimSyncTrailingTimerRef.current = null;
          sendCurrentOnlineAimNow();
        }, Math.max(10, ONLINE_SYNC_THROTTLE_MS - elapsed));
      }
    },
    [sendCurrentOnlineAimNow],
  );

  const sendCurrentOnlinePlacementNow = useCallback((x: number, y: number) => {
    if (
      appModeRef.current !== "online-match" ||
      onlineConnectionStateRef.current !== "connected" ||
      onlineReplayRef.current?.isActive()
    ) {
      return;
    }
    const room = onlineRoomRef.current;
    const seat = onlineMySeatRef.current;
    if (
      !room ||
      !room.snapshot ||
      seat === null ||
      room.snapshot.phase !== "PLACING_CUE_BALL" ||
      room.snapshot.match.activeSeat !== seat
    ) {
      return;
    }
    lastPlacementSyncAtRef.current = performance.now();
    onlineClientRef.current?.send({
      type: "placement_sync",
      x,
      y,
    });
  }, []);

  const emitOnlinePlacementSync = useCallback(
    (x: number, y: number, force = false) => {
      if (
        appModeRef.current !== "online-match" ||
        onlineConnectionStateRef.current !== "connected" ||
        onlineReplayRef.current?.isActive()
      ) {
        return;
      }
      const room = onlineRoomRef.current;
      const seat = onlineMySeatRef.current;
      if (
        !room ||
        !room.snapshot ||
        seat === null ||
        room.snapshot.phase !== "PLACING_CUE_BALL" ||
        room.snapshot.match.activeSeat !== seat
      ) {
        return;
      }
      pendingPlacementSyncRef.current = { x, y };
      const now = performance.now();
      const elapsed = now - lastPlacementSyncAtRef.current;
      if (force || elapsed >= ONLINE_SYNC_THROTTLE_MS) {
        if (placementSyncTrailingTimerRef.current !== null) {
          window.clearTimeout(placementSyncTrailingTimerRef.current);
          placementSyncTrailingTimerRef.current = null;
        }
        pendingPlacementSyncRef.current = null;
        sendCurrentOnlinePlacementNow(x, y);
        return;
      }
      if (placementSyncTrailingTimerRef.current === null) {
        placementSyncTrailingTimerRef.current = window.setTimeout(() => {
          placementSyncTrailingTimerRef.current = null;
          const pending = pendingPlacementSyncRef.current;
          pendingPlacementSyncRef.current = null;
          if (pending) {
            sendCurrentOnlinePlacementNow(pending.x, pending.y);
          }
        }, Math.max(10, ONLINE_SYNC_THROTTLE_MS - elapsed));
      }
    },
    [sendCurrentOnlinePlacementNow],
  );

  const clearTurnToast = useCallback(() => {
    if (turnToastTimerRef.current !== null) {
      window.clearTimeout(turnToastTimerRef.current);
      turnToastTimerRef.current = null;
    }
    setTurnToast(null);
  }, []);

  const showTurnToast = useCallback((message: string) => {
    setTurnToast(message);
    if (turnToastTimerRef.current !== null) {
      window.clearTimeout(turnToastTimerRef.current);
    }
    turnToastTimerRef.current = window.setTimeout(() => {
      setTurnToast(null);
      turnToastTimerRef.current = null;
    }, 2400);
  }, []);

  const readActiveTurnState = useCallback((): ActiveTurnState | null => {
    if (appModeRef.current === "online-match") {
      const room = onlineRoomRef.current;
      const snap = room?.snapshot ?? null;
      if (!room || !snap) {
        return null;
      }
      const seat = onlineMySeatRef.current;
      const replaying = Boolean(onlineReplayRef.current?.isActive());
      const canAct =
        seat !== null &&
        snap.match.activeSeat === seat &&
        !replaying &&
        !awaitingStrikeEchoRef.current &&
        awaitingSettledSeqRef.current === null &&
        onlineConnectionStateRef.current === "connected";
      return {
        kind: "online-match",
        session: null,
        snapshot: snap,
        phase: replaying ? "SIMULATING" : snap.phase,
        table: snap.table,
        balls: snap.balls,
        ballOn: snap.match.ballOn,
        nominatedColor: snap.match.nominatedColor,
        nominationSource: snap.match.nominationSource,
        isFreeBallActive: snap.match.isFreeBallActive,
        freeBallBallId: snap.match.freeBallBallId,
        isRuleEnforced: true,
        isPracticeFreeTable: false,
        canAct,
      };
    }

    if (appModeRef.current === "local-match") {
      const ms = matchSessionRef.current;
      if (!ms) {
        return null;
      }
      const snap = ms.getSnapshot();
      return {
        kind: "local-match",
        session: ms,
        snapshot: snap,
        phase: snap.phase,
        table: snap.table,
        balls: snap.balls,
        ballOn: snap.match.ballOn,
        nominatedColor: snap.match.nominatedColor,
        nominationSource: snap.match.nominationSource,
        isFreeBallActive: snap.match.isFreeBallActive,
        freeBallBallId: snap.match.freeBallBallId,
        isRuleEnforced: true,
        isPracticeFreeTable: false,
        canAct: true,
      };
    }

    const ps = sessionRef.current;
    if (!ps) {
      return null;
    }
    const snap = ps.getSnapshot();
    return {
      kind: "practice",
      session: ps,
      snapshot: snap,
      phase: snap.phase,
      table: snap.table,
      balls: snap.balls,
      ballOn: snap.rules.ballOn,
      nominatedColor: snap.rules.nominatedColor,
      nominationSource: snap.rules.nominationSource,
      isFreeBallActive: snap.rules.mode === "rule-break" && snap.rules.isFreeBallActive,
      freeBallBallId: snap.rules.mode === "rule-break" ? snap.rules.freeBallBallId : null,
      isRuleEnforced: snap.rules.mode === "rule-break",
      isPracticeFreeTable: snap.rules.mode === "free-table",
      canAct: true,
    };
  }, []);

  const computeAimPreviewForActive = useCallback(
    (active: ActiveTurnState, angleRad: number): AimPreview | null => {
      if (active.session) {
        return active.session.computeAimPreview(angleRad);
      }
      return computeTableAimPreview(
        active.balls,
        angleRad,
        active.table,
        getTableGeometry(active.table),
      );
    },
    [getTableGeometry],
  );

  const previewCuePlacementForActive = useCallback(
    (active: ActiveTurnState, x: number, y: number): CuePlacementPreview => {
      if (active.session) {
        return active.session.previewCueBallPlacement(x, y);
      }
      return evaluateCueBallPlacement(x, y, active.balls, active.table);
    },
    [],
  );

  const syncAutoLockedColorFromActive = useCallback(() => {
    const active = readActiveTurnState();
    if (!active || !active.isRuleEnforced) {
      setAutoLockedColor((prev) => (prev === null ? prev : null));
      return;
    }
    const aimForHighlight =
      active.kind === "online-match" && !active.canAct
        ? (opponentAimRef.current ?? HIDDEN_AIM_STATE)
        : aimRef.current;
    const highlighted = resolveHighlightedColor(active, aimForHighlight);
    const nextAuto = highlighted?.source === "auto" ? highlighted.color : null;
    setAutoLockedColor((prev) => (prev === nextAuto ? prev : nextAuto));
  }, [readActiveTurnState]);

  const syncStunTargetDistanceFromAim = useCallback(() => {
    if (appModeRef.current !== "practice") {
      setStunTargetDistance((prev) => (prev === null ? prev : null));
      return;
    }
    const preview = aimRef.current.preview;
    const nextDistance = preview && preview.hit.kind === "ball" ? preview.travelDistance : null;
    setStunTargetDistance((prev) => {
      if (prev === nextDistance) {
        return prev;
      }
      if (
        prev !== null &&
        nextDistance !== null &&
        Math.abs(prev - nextDistance) < STUN_DISTANCE_EPSILON_METERS
      ) {
        return prev;
      }
      return nextDistance;
    });
  }, []);

  const updateAimAngle = useCallback(
    (nextAngleRad: number) => {
      const active = readActiveTurnState();
      if (!active || !active.canAct) {
        return;
      }
      const preview = computeAimPreviewForActive(active, nextAngleRad);
      aimRef.current = {
        ...aimRef.current,
        angleRad: nextAngleRad,
        preview,
      };
      setAimAngleDegText(formatDegrees(nextAngleRad));
      syncAutoLockedColorFromActive();
      syncStunTargetDistanceFromAim();
      emitOnlineAimSync(false);
    },
    [
      computeAimPreviewForActive,
      emitOnlineAimSync,
      readActiveTurnState,
      syncAutoLockedColorFromActive,
      syncStunTargetDistanceFromAim,
    ],
  );

  const nudgeAimAngle = useCallback(
    (deltaRad: number) => {
      const active = readActiveTurnState();
      if (!active || !active.canAct) {
        return;
      }
      const cueActive = active.balls.some((b) => b.kind === "cue" && !b.potted);
      const awaitingFreeBall = active.isFreeBallActive && active.freeBallBallId === null;
      if (active.phase !== "AIMING" || !cueActive || awaitingFreeBall) {
        return;
      }
      hasFineTunedRef.current = true;
      updateAimAngle(aimRef.current.angleRad + deltaRad);
    },
    [readActiveTurnState, updateAimAngle],
  );

  const unlockAim = useCallback(() => {
    aimRef.current = {
      ...aimRef.current,
      isLocked: false,
    };
    setIsAngleLocked(false);
    emitOnlineAimSync(true);
  }, [emitOnlineAimSync]);

  const handleGuidelineChange = useCallback((level: GuidelineLevel) => {
    const safeLevel: GuidelineLevel =
      appModeRef.current !== "practice" && level === "beginner" ? "practice" : level;
    setGuidelineLevel(safeLevel);
    aimRef.current = {
      ...aimRef.current,
      guidelineLevel: safeLevel,
    };
    if (safeLevel !== "beginner") {
      beginnerTrailCacheRef.current = null;
    }
  }, []);

  const syncFreeBallOptions = useCallback(
    (balls: readonly BallSnapshot[], ballOn: BallOn, isFreeBallActive: boolean) => {
      if (isFreeBallActive) {
        const eligibleSet = new Set(getEligibleFreeBallIds(balls, ballOn));
        const nextOptions: FreeBallOption[] = balls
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
    },
    [],
  );

  const syncMatchUiFromMatchSnapshot = useCallback(
    (snap: MatchSnapshot) => {
      setMatchPhase((prev) => (prev === snap.phase ? prev : snap.phase));
      setMatchState((prev) => (prev === snap.match ? prev : snap.match));
      setPottedTrayItems((prev) => (prev.length === 0 ? prev : []));
      syncFreeBallOptions(snap.balls, snap.match.ballOn, snap.match.isFreeBallActive);
      syncAutoLockedColorFromActive();
      syncStunTargetDistanceFromAim();
    },
    [syncAutoLockedColorFromActive, syncFreeBallOptions, syncStunTargetDistanceFromAim],
  );

  const syncMatchUiFromSnapshot = useCallback(
    (ms: MatchSession) => {
      syncMatchUiFromMatchSnapshot(ms.getSnapshot());
    },
    [syncMatchUiFromMatchSnapshot],
  );

  const syncUiFromSnapshot = useCallback(
    (session: PracticeSession) => {
      const snap = session.getSnapshot();
      setPhase((prev) => (prev === snap.phase ? prev : snap.phase));
      setCuePlacementArea((prev) => (prev === snap.cuePlacementArea ? prev : snap.cuePlacementArea));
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

      syncFreeBallOptions(
        snap.balls,
        snap.rules.ballOn,
        snap.rules.mode === "rule-break" && snap.rules.isFreeBallActive,
      );
      syncAutoLockedColorFromActive();
      syncStunTargetDistanceFromAim();
    },
    [syncAutoLockedColorFromActive, syncFreeBallOptions, syncStunTargetDistanceFromAim],
  );

  const syncActiveSessionUi = useCallback(() => {
    if (appModeRef.current === "local-match" && matchSessionRef.current) {
      syncMatchUiFromSnapshot(matchSessionRef.current);
    } else if (sessionRef.current) {
      syncUiFromSnapshot(sessionRef.current);
    }
  }, [syncMatchUiFromSnapshot, syncUiFromSnapshot]);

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
    if (appModeRef.current !== "practice") {
      return;
    }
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
      const active = readActiveTurnState();
      if (!active || !active.canAct) {
        return;
      }
      if (active.kind === "online-match") {
        onlineClientRef.current?.send({ type: "nominate_free_ball", ballId });
        return;
      }
      if (active.session && active.session.nominateFreeBall(ballId)) {
        aimRef.current = {
          ...aimRef.current,
          preview: active.session.computeAimPreview(aimRef.current.angleRad),
        };
        syncActiveSessionUi();
      }
    },
    [readActiveTurnState, syncActiveSessionUi],
  );

  const handleMatchFoulDecision = useCallback(
    (action: MatchFoulDecisionAction) => {
      soundEngineRef.current?.unlock();
      if (appModeRef.current === "online-match") {
        const room = onlineRoomRef.current;
        const seat = onlineMySeatRef.current;
        if (
          !room ||
          !room.snapshot ||
          seat === null ||
          room.snapshot.phase !== "FOUL_DECISION" ||
          room.snapshot.match.pendingFoulDecision?.decisionSeat !== seat ||
          onlineConnectionStateRef.current !== "connected"
        ) {
          return;
        }
        onlineClientRef.current?.send({ type: "foul_decision", action });
        return;
      }
      const ms = matchSessionRef.current;
      if (!ms) {
        return;
      }
      if (!ms.resolveFoulDecision(action)) {
        return;
      }

      hasFineTunedRef.current = false;
      setIsAngleLocked(false);
      if (action === "miss") {
        cushionImpactsRef.current = [];
      }

      const nextSnap = ms.getSnapshot();
      prevPhaseRef.current = nextSnap.phase;
      prevMatchSeatRef.current = nextSnap.match.activeSeat;
      const actorName = nextSnap.match.players[nextSnap.match.activeSeat].name;

      if (nextSnap.phase === "PLACING_CUE_BALL") {
        clearTurnToast();
        const defPreview = buildDefaultPlacementPreview(ms);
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
            !(nextSnap.match.isFreeBallActive && nextSnap.match.freeBallBallId === null)
              ? ms.computeAimPreview(aimRef.current.angleRad)
              : null,
        };
        if (action === "free-ball") {
          clearTurnToast();
        } else {
          showTurnToast(
            action === "miss"
              ? `复位重打 · 请 ${actorName} 重新击球`
              : action === "play-again"
                ? `重打当前局面 · 轮到 ${actorName} 击球`
                : `换手 · 轮到 ${actorName} 击球`,
          );
        }
      }

      syncMatchUiFromSnapshot(ms);
    },
    [clearTurnToast, showTurnToast, syncMatchUiFromSnapshot],
  );

  const applyMatchFrameStart = useCallback(
    (ms: MatchSession, announceText: string) => {
      clearDragState();
      clearTurnToast();
      setIsAngleLocked(false);
      tipOffsetRef.current = { x: 0, y: 0 };
      setTipOffset({ x: 0, y: 0 });
      setPowerRatio(DEFAULT_POWER_RATIO);
      hasFineTunedRef.current = false;
      cushionImpactsRef.current = [];

      const snap = ms.getSnapshot();
      prevPhaseRef.current = snap.phase;
      prevMatchSeatRef.current = snap.match.activeSeat;
      if (snap.phase === "PLACING_CUE_BALL") {
        const defPreview = buildDefaultPlacementPreview(ms);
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
          preview: ms.computeAimPreview(0),
        };
        showTurnToast(announceText);
      }
      syncMatchUiFromSnapshot(ms);
    },
    [clearDragState, clearTurnToast, showTurnToast, syncMatchUiFromSnapshot],
  );

  const handleStartLocalMatch = useCallback(
    (config: LocalMatchConfig) => {
      if (appModeRef.current === "practice") {
        practiceGuidelineRef.current = aimRef.current.guidelineLevel;
      }
      setMatchConfig(config);
      setIsMatchSetupOpen(false);
      setConfirmDialog(null);
      handleGuidelineChange(config.guidelineLevel);

      const seed = (Date.now() ^ INITIAL_RACK_SEED) >>> 0;
      const ms = createMatchSession({
        seed,
        playerNames: config.playerNames,
        bestOf: config.bestOf,
        openingChoice: config.openingChoice,
      });
      matchSessionRef.current = ms;
      appModeRef.current = "local-match";
      setAppMode("local-match");

      const snap = ms.getSnapshot();
      const openerName = snap.match.players[snap.match.breakerSeat].name;
      applyMatchFrameStart(ms, `第 1 局开始 · ${openerName} 获得开球权`);
    },
    [applyMatchFrameStart, handleGuidelineChange],
  );

  const handleStartNextMatchFrame = useCallback(() => {
    if (appModeRef.current === "online-match") {
      onlineClientRef.current?.send({ type: "ready_next_frame" });
      return;
    }
    const ms = matchSessionRef.current;
    if (!ms || !ms.startNextFrame()) {
      return;
    }
    const snap = ms.getSnapshot();
    const openerName = snap.match.players[snap.match.breakerSeat].name;
    applyMatchFrameStart(ms, `第 ${snap.match.frameNumber} 局 · 轮换 ${openerName} 开球`);
  }, [applyMatchFrameStart]);

  const handleRematchLocalMatch = useCallback(() => {
    if (appModeRef.current === "online-match") {
      onlineClientRef.current?.send({ type: "request_rematch" });
      return;
    }
    const ms = matchSessionRef.current;
    if (!ms) {
      return;
    }
    const nextSeed = (Date.now() ^ (INITIAL_RACK_SEED + 7919)) >>> 0;
    ms.rematch(nextSeed);
    const snap = ms.getSnapshot();
    const openerName = snap.match.players[snap.match.breakerSeat].name;
    applyMatchFrameStart(ms, `新对局开始 · ${openerName} 获得开球权`);
  }, [applyMatchFrameStart]);

  const handleConfirmConcede = useCallback(() => {
    setConfirmDialog(null);
    if (appModeRef.current === "online-match") {
      onlineClientRef.current?.send({ type: "concede_frame" });
      return;
    }
    const ms = matchSessionRef.current;
    if (!ms || !ms.concedeFrame()) {
      return;
    }
    clearDragState();
    setIsAngleLocked(false);
    aimRef.current = {
      ...aimRef.current,
      isLocked: false,
      preview: null,
    };
    prevPhaseRef.current = ms.getSnapshot().phase;
    syncMatchUiFromSnapshot(ms);
  }, [clearDragState, syncMatchUiFromSnapshot]);

  const exitLocalMatchToPractice = useCallback(() => {
    const wasOnline = appModeRef.current === "online-match" || onlineRoomRef.current !== null;
    if (wasOnline) {
      clearOnlineSyncTimers();
      onlineClientRef.current?.leaveAndDisconnect();
      onlineReplayRef.current?.clear();
      onlineRoomRef.current = null;
      onlineMySeatRef.current = null;
      opponentAimRef.current = null;
      awaitingStrikeEchoRef.current = false;
      lastOnlineReplaySnapshotRef.current = null;
      awaitingSettledSeqRef.current = null;
      prevOnlineFrameRef.current = null;
      setOnlineRoom(null);
      setOnlineMySeat(null);
      setOnlineReplaying(false);
      setIsOnlineLobbyOpen(false);
      setOnlineErrorText(null);
      clearRoomQueryParam();
    }
    setConfirmDialog(null);
    clearTurnToast();
    clearDragState();
    setIsAngleLocked(false);
    appModeRef.current = "practice";
    setAppMode("practice");
    handleGuidelineChange(practiceGuidelineRef.current);
    matchSessionRef.current = null;
    prevMatchSeatRef.current = null;
    setMatchState(null);

    const ps = sessionRef.current;
    if (ps) {
      const snap = ps.getSnapshot();
      prevPhaseRef.current = snap.phase;
      if (snap.phase === "PLACING_CUE_BALL") {
        const defPreview = buildDefaultPlacementPreview(ps);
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
            snap.phase === "AIMING" ? ps.computeAimPreview(aimRef.current.angleRad) : null,
        };
      }
      syncUiFromSnapshot(ps);
    }
  }, [clearDragState, clearOnlineSyncTimers, clearTurnToast, handleGuidelineChange, syncUiFromSnapshot]);

  const handleRequestExitToPractice = useCallback(() => {
    if (appModeRef.current === "online-match") {
      const snap = onlineRoomRef.current?.snapshot ?? null;
      if (!snap || snap.phase === "MATCH_OVER") {
        exitLocalMatchToPractice();
        return;
      }
      setConfirmDialog("exit-match");
      return;
    }
    const ms = matchSessionRef.current;
    if (!ms || ms.getSnapshot().phase === "MATCH_OVER") {
      exitLocalMatchToPractice();
      return;
    }
    setConfirmDialog("exit-match");
  }, [exitLocalMatchToPractice]);

  const applyOpponentPreview = useCallback((message: OpponentPreviewMessage) => {
    const room = onlineRoomRef.current;
    const snap = room?.snapshot;
    if (
      !room || !snap ||
      message.seat !== snap.match.activeSeat || message.seat === onlineMySeatRef.current
    ) {
      return;
    }

    if (message.type === "opponent_aim" && snap.phase === "AIMING") {
      opponentAimRef.current = {
        angleRad: message.angleRad,
        power: message.power,
        isLocked: message.isLocked,
        guidelineLevel: room.settings.guidelineLevel,
        preview: computeTableAimPreview(
          snap.balls,
          message.angleRad,
          snap.table,
          getTableGeometry(snap.table),
        ),
      };
      syncAutoLockedColorFromActive();
    } else if (message.type === "opponent_placement" && snap.phase === "PLACING_CUE_BALL") {
      const preview = evaluateCueBallPlacement(message.x, message.y, snap.balls, snap.table);
      placementPreviewRef.current = preview;
      setIsPlacementValid(preview.isValid);
    }
  }, [getTableGeometry, syncAutoLockedColorFromActive]);

  const applyAuthoritativeOnlineRoom = useCallback(
    (
      room: RoomStatePayload,
      seat: PlayerSeat | null,
      options: {
        readonly afterShot?: boolean;
        readonly isJoinOrReconnect?: boolean;
        readonly opponentPreview?: OpponentPreviewMessage;
      } = {},
    ) => {
      const prevRoom = onlineRoomRef.current;
      const prevSnap = prevRoom?.snapshot ?? null;
      onlineRoomRef.current = room;
      setOnlineRoom(room);

      if (room.status === "waiting" || !room.snapshot) {
        setIsOnlineLobbyOpen(true);
        return;
      }

      const snap = room.snapshot;
      const wasPractice = appModeRef.current === "practice";
      if (wasPractice) {
        practiceGuidelineRef.current = aimRef.current.guidelineLevel;
      }

      clearDragState();
      setIsOnlineLobbyOpen(false);
      setIsMatchSetupOpen(false);
      setOnlineErrorText(null);
      handleGuidelineChange(room.settings.guidelineLevel);

      if (appModeRef.current !== "online-match") {
        appModeRef.current = "online-match";
        setAppMode("online-match");
      }

      const isMyTurn = seat !== null && snap.match.activeSeat === seat;
      const restartedFromEndedFrame =
        (prevSnap?.phase === "FRAME_OVER" || prevSnap?.phase === "MATCH_OVER") &&
        snap.phase !== "FRAME_OVER" &&
        snap.phase !== "MATCH_OVER";
      const frameChanged =
        prevOnlineFrameRef.current === null ||
        prevOnlineFrameRef.current !== snap.match.frameNumber ||
        prevRoom?.status === "waiting" ||
        restartedFromEndedFrame;
      const phaseChanged = prevSnap?.phase !== snap.phase;
      const seatChanged = prevMatchSeatRef.current !== null && prevMatchSeatRef.current !== snap.match.activeSeat;
      const freeBallJustNominated =
        prevSnap?.match.freeBallBallId === null && snap.match.freeBallBallId !== null;

      if (options.afterShot || frameChanged) {
        tipOffsetRef.current = { x: 0, y: 0 };
        setTipOffset({ x: 0, y: 0 });
        setPowerRatio(DEFAULT_POWER_RATIO);
        aimRef.current = {
          ...aimRef.current,
          power: DEFAULT_POWER_RATIO,
          isLocked: false,
        };
        setIsAngleLocked(false);
        hasFineTunedRef.current = false;
      }

      if (frameChanged) {
        cushionImpactsRef.current = [];
        clearTurnToast();
      }

      if (snap.phase === "PLACING_CUE_BALL") {
        opponentAimRef.current = null;
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview: null,
        };
        setIsAngleLocked(false);

        if (phaseChanged || frameChanged || options.isJoinOrReconnect || !placementPreviewRef.current) {
          const defPreview = buildDefaultPlacementPreviewFromSnapshot(snap.balls, snap.table);
          placementPreviewRef.current = defPreview;
          setIsPlacementValid(defPreview.isValid);
          if (isMyTurn) {
            emitOnlinePlacementSync(defPreview.x, defPreview.y, true);
          }
        }
        if (options.afterShot) {
          clearTurnToast();
        }
      } else if (snap.phase === "AIMING") {
        placementPreviewRef.current = null;
        const awaitingFreeBall =
          snap.match.isFreeBallActive && snap.match.freeBallBallId === null;

        if (isMyTurn) {
          opponentAimRef.current = null;
          const nextAngle = frameChanged ? 0 : aimRef.current.angleRad;
          const nextPreview = awaitingFreeBall
            ? null
            : computeTableAimPreview(snap.balls, nextAngle, snap.table, getTableGeometry(snap.table));
          aimRef.current = {
            ...aimRef.current,
            angleRad: nextAngle,
            preview: nextPreview,
          };
          if (frameChanged) {
            setAimAngleDegText(formatDegrees(0));
          }
          if (
            !awaitingFreeBall &&
            (phaseChanged ||
              seatChanged ||
              frameChanged ||
              freeBallJustNominated ||
              options.afterShot)
          ) {
            emitOnlineAimSync(true);
          }
        } else {
          aimRef.current = {
            ...aimRef.current,
            isLocked: false,
            preview: null,
          };
          setIsAngleLocked(false);
          if (phaseChanged || seatChanged || frameChanged || options.afterShot) {
            opponentAimRef.current = null;
          }
        }

        if (frameChanged && !awaitingFreeBall) {
          const opener = snap.match.players[snap.match.breakerSeat];
          showTurnToast(
            snap.match.breakerSeat === seat
              ? `第 ${snap.match.frameNumber} 局开始 · 由你先手开球`
              : `第 ${snap.match.frameNumber} 局开始 · ${opener.name} 先手开球`,
          );
        } else if (seatChanged && !awaitingFreeBall) {
          showTurnToast(
            isMyTurn
              ? "换手 · 轮到你击球"
              : `换手 · 轮到 ${snap.match.players[snap.match.activeSeat].name} 击球`,
          );
        }
      } else {
        placementPreviewRef.current = null;
        opponentAimRef.current = null;
        aimRef.current = {
          ...aimRef.current,
          isLocked: false,
          preview: null,
        };
        setIsAngleLocked(false);
        if (options.afterShot) {
          clearTurnToast();
        }
      }

      prevPhaseRef.current = snap.phase;
      prevMatchSeatRef.current = snap.match.activeSeat;
      prevOnlineFrameRef.current = snap.match.frameNumber;
      syncMatchUiFromMatchSnapshot(snap);
      if (options.opponentPreview) {
        applyOpponentPreview(options.opponentPreview);
      }
    },
    [
      applyOpponentPreview,
      clearDragState,
      clearTurnToast,
      emitOnlineAimSync,
      emitOnlinePlacementSync,
      getTableGeometry,
      handleGuidelineChange,
      showTurnToast,
      syncMatchUiFromMatchSnapshot,
    ],
  );

  const handleOpenOnlineLobby = useCallback(() => {
    setOnlineErrorText(null);
    setOnlineLobbyTab("create");
    setOnlineLobbyInitialCode("");
    setIsOnlineLobbyOpen(true);
  }, []);

  const handleCreateOnlineRoom = useCallback((playerName: string, settings: RoomSettings) => {
    setOnlineErrorText(null);
    onlineClientRef.current?.createRoom(playerName, settings);
  }, []);

  const handleJoinOnlineRoom = useCallback((roomCode: string, playerName: string) => {
    setOnlineErrorText(null);
    onlineClientRef.current?.joinRoom(roomCode, playerName);
  }, []);

  const handleCancelOnlineLobby = useCallback(() => {
    const isWaitingRoom = onlineRoomRef.current?.status === "waiting";
    const isPendingConnect =
      appModeRef.current !== "online-match" &&
      (onlineConnectionStateRef.current === "connecting" ||
        onlineConnectionStateRef.current === "reconnecting");
    if (isWaitingRoom || isPendingConnect) {
      clearOnlineSyncTimers();
      onlineClientRef.current?.leaveAndDisconnect();
      onlineRoomRef.current = null;
      onlineMySeatRef.current = null;
      setOnlineRoom(null);
      setOnlineMySeat(null);
      clearRoomQueryParam();
    }
    setOnlineErrorText(null);
    setIsOnlineLobbyOpen(false);
  }, [clearOnlineSyncTimers]);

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
      const active = readActiveTurnState();
      if (!active || !active.canAct) {
        return;
      }
      if (active.kind === "online-match") {
        onlineClientRef.current?.send({ type: "place_cue_ball", x, y });
        return;
      }
      if (active.session && active.session.placeCueBall(x, y)) {
        clearTurnToast();
        placementPreviewRef.current = null;
        hasFineTunedRef.current = false;
        updateAimAngle(0);
        syncActiveSessionUi();
      }
    },
    [clearTurnToast, readActiveTurnState, syncActiveSessionUi, updateAimAngle],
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

  const applyAuthoritativeOnlineRoomRef = useRef(applyAuthoritativeOnlineRoom);
  applyAuthoritativeOnlineRoomRef.current = applyAuthoritativeOnlineRoom;
  const showTurnToastRef = useRef(showTurnToast);
  showTurnToastRef.current = showTurnToast;
  const applyOpponentPreviewRef = useRef(applyOpponentPreview);
  applyOpponentPreviewRef.current = applyOpponentPreview;
  const exitLocalMatchToPracticeRef = useRef(exitLocalMatchToPractice);
  exitLocalMatchToPracticeRef.current = exitLocalMatchToPractice;
  const emitOnlineAimSyncRef = useRef(emitOnlineAimSync);
  emitOnlineAimSyncRef.current = emitOnlineAimSync;
  const emitOnlinePlacementSyncRef = useRef(emitOnlinePlacementSync);
  emitOnlinePlacementSyncRef.current = emitOnlinePlacementSync;
  const clearOnlineSyncTimersRef = useRef(clearOnlineSyncTimers);
  clearOnlineSyncTimersRef.current = clearOnlineSyncTimers;

  useEffect(() => {
    const handleFatalSessionLoss = (message: string) => {
      const inviteCode = pendingInviteRoomCodeRef.current;
      const wasInOnlineFlow =
        appModeRef.current === "online-match" || onlineRoomRef.current !== null;
      if (wasInOnlineFlow) {
        exitLocalMatchToPracticeRef.current();
      }
      setOnlineErrorText(message);
      if (inviteCode.length >= 4) {
        pendingInviteRoomCodeRef.current = "";
        setOnlineLobbyTab("join");
        setOnlineLobbyInitialCode(inviteCode);
        setIsOnlineLobbyOpen(true);
      } else if (wasInOnlineFlow) {
        setOnlineLobbyTab("create");
        setOnlineLobbyInitialCode("");
        setIsOnlineLobbyOpen(true);
      }
    };

    const handleOnlineMessage = (msg: ServerToClientMessage) => {
      switch (msg.type) {
        case "pong":
          return;

        case "room_joined": {
          pendingInviteRoomCodeRef.current = "";
          setLanInviteHosts(msg.lanInviteHosts ?? []);
          onlineMySeatRef.current = msg.seat;
          setOnlineMySeat(msg.seat);
          awaitingStrikeEchoRef.current = false;
          awaitingSettledSeqRef.current = null;
          lastOnlineReplaySnapshotRef.current = null;
          onlineReplayRef.current?.clear();
          setOnlineReplaying(false);
          setOnlineErrorText(null);
          applyAuthoritativeOnlineRoomRef.current(msg.room, msg.seat, {
            isJoinOrReconnect: true,
          });
          return;
        }

        case "room_updated": {
          const replay = onlineReplayRef.current;
          if (replay && replay.isActive()) {
            const action = replay.reconcileRoomUpdate(msg.room);
            if (action === "ignore-stale" || action === "deferred") {
              return;
            }
            lastOnlineReplaySnapshotRef.current = null;
            awaitingSettledSeqRef.current = null;
            setOnlineReplaying(false);
          } else if (
            onlineRoomRef.current &&
            msg.room.shotSeq < onlineRoomRef.current.shotSeq
          ) {
            return;
          }
          awaitingStrikeEchoRef.current = false;
          applyAuthoritativeOnlineRoomRef.current(msg.room, onlineMySeatRef.current);
          return;
        }

        case "opponent_aim":
        case "opponent_placement": {
          if (!onlineReplayRef.current?.deferOpponentPreview(msg)) {
            applyOpponentPreviewRef.current(msg);
          }
          return;
        }

        case "shot_started": {
          awaitingStrikeEchoRef.current = false;
          awaitingSettledSeqRef.current = msg.shotSeq;
          lastOnlineReplaySnapshotRef.current = null;
          opponentAimRef.current = null;
          placementPreviewRef.current = null;
          aimRef.current = {
            ...aimRef.current,
            isLocked: false,
            preview: null,
          };
          setIsAngleLocked(false);

          const replay = onlineReplayRef.current;
          if (replay) {
            const startedEvent = replay.start(msg.shotSeq, msg.preShotSnapshot, msg.shot);
            if (startedEvent !== null) {
              setOnlineReplaying(true);
              setMatchPhase("SIMULATING");
            }
          }
          return;
        }

        case "shot_settled": {
          const replay = onlineReplayRef.current;
          const currentKnownSeq = onlineRoomRef.current?.shotSeq ?? 0;
          if (msg.shotSeq < currentKnownSeq) {
            return;
          }
          if (replay && replay.isActive()) {
            if (msg.shotSeq < replay.getShotSeq()) {
              return;
            }
            if (msg.shotSeq === replay.getShotSeq()) {
              replay.setSettledRoom(msg.shotSeq, msg.room);
              return;
            }
            replay.clear();
          }
          awaitingSettledSeqRef.current = null;
          lastOnlineReplaySnapshotRef.current = null;
          setOnlineReplaying(false);
          applyAuthoritativeOnlineRoomRef.current(msg.room, onlineMySeatRef.current, {
            afterShot: true,
          });
          return;
        }

        case "opponent_connection": {
          if (onlineMySeatRef.current !== null && msg.seat !== onlineMySeatRef.current) {
            showTurnToastRef.current(
              msg.connected
                ? "对手已重新连接，对局继续"
                : msg.leftRoom
                  ? "对手已退出房间"
                  : "对手暂时断线，等待重连（保留 2 分钟）…",
            );
            if (msg.connected) {
              const room = onlineRoomRef.current;
              const snap = room?.snapshot ?? null;
              if (
                snap &&
                snap.match.activeSeat === onlineMySeatRef.current &&
                !onlineReplayRef.current?.isActive()
              ) {
                if (
                  snap.phase === "AIMING" &&
                  !(snap.match.isFreeBallActive && snap.match.freeBallBallId === null)
                ) {
                  emitOnlineAimSyncRef.current(true);
                } else if (snap.phase === "PLACING_CUE_BALL" && placementPreviewRef.current) {
                  emitOnlinePlacementSyncRef.current(
                    placementPreviewRef.current.x,
                    placementPreviewRef.current.y,
                    true,
                  );
                }
              }
            }
          }
          return;
        }

        case "error": {
          awaitingStrikeEchoRef.current = false;
          if (
            msg.code === "ROOM_NOT_FOUND" ||
            msg.code === "INVALID_TOKEN" ||
            msg.code === "RECONNECT_EXPIRED"
          ) {
            handleFatalSessionLoss(msg.message);
            return;
          }
          setOnlineErrorText(msg.message);
          if (appModeRef.current === "online-match") {
            showTurnToastRef.current(msg.message);
          }
          return;
        }
      }
    };

    const client = createOnlineClient({
      onConnectionChange: (nextState) => {
        onlineConnectionStateRef.current = nextState;
        setOnlineConnectionState(nextState);
      },
      onMessage: handleOnlineMessage,
      onConnectionError: (message) => {
        awaitingStrikeEchoRef.current = false;
        if (
          onlineConnectionStateRef.current === "disconnected" &&
          (appModeRef.current === "online-match" || onlineRoomRef.current !== null)
        ) {
          handleFatalSessionLoss(message);
          return;
        }
        setOnlineErrorText(message);
        if (appModeRef.current === "online-match") {
          showTurnToastRef.current(message);
        }
      },
    });
    onlineClientRef.current = client;

    const urlRoomRaw = new URLSearchParams(window.location.search).get("room");
    const urlRoomCode = urlRoomRaw ? normalizeRoomCode(urlRoomRaw) : "";
    const saved = loadSavedOnlineSession();

    if (saved && (urlRoomCode.length < 4 || saved.roomCode === urlRoomCode)) {
      pendingInviteRoomCodeRef.current = urlRoomCode;
      setOnlineLobbyTab("join");
      setOnlineLobbyInitialCode(saved.roomCode);
      setIsOnlineLobbyOpen(true);
      client.reconnectSaved(saved);
    } else if (urlRoomCode.length >= 4) {
      setOnlineLobbyTab("join");
      setOnlineLobbyInitialCode(urlRoomCode);
      setIsOnlineLobbyOpen(true);
    }

    return () => {
      clearOnlineSyncTimersRef.current();
      client.dispose();
      onlineClientRef.current = null;
    };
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
      if (turnToastTimerRef.current !== null) {
        window.clearTimeout(turnToastTimerRef.current);
      }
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
        if (isModalOpenRef.current) {
          setIsMatchSetupOpen(false);
          setConfirmDialog(null);
          if (onlineRoomRef.current?.status !== "waiting") {
            handleCancelOnlineLobby();
          }
          return;
        }
        if (dragStateRef.current) {
          clearDragState();
          return;
        }
        if (aimRef.current.isLocked) {
          unlockAim();
          return;
        }
      }

      if (isModalOpenRef.current || isTextEditableTarget(event.target)) {
        return;
      }

      const lower = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && lower === "z") {
        if (appModeRef.current === "practice") {
          event.preventDefault();
          handleUndo();
        }
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && lower === "u" && !event.repeat) {
        if (appModeRef.current === "practice") {
          event.preventDefault();
          handleUndo();
        }
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && lower === "t" && !event.repeat) {
        event.preventDefault();
        setShowShotTrail((prev) => !prev);
        return;
      }

      const active = readActiveTurnState();
      if (active && active.canAct) {
        if (event.key === "Enter" && active.phase === "PLACING_CUE_BALL") {
          event.preventDefault();
          soundEngineRef.current?.unlock();
          confirmCurrentCuePlacement();
          return;
        }

        // Manual nomination via keys 2~7 (yellow..black) for Free Ball or any-color turn
        const mappedColor = NOMINATION_KEY_MAP[event.key];
        if (mappedColor && active.phase === "AIMING" && active.isRuleEnforced) {
          if (active.isFreeBallActive) {
            const candidate = active.balls.find(
              (b) => !b.potted && b.kind === mappedColor && !isBallLegalOn(b, active.ballOn),
            );
            if (candidate) {
              event.preventDefault();
              handleNominateFreeBall(candidate.id);
            }
            return;
          }
          if (active.ballOn.kind === "any-color") {
            event.preventDefault();
            if (active.kind === "online-match") {
              onlineClientRef.current?.send({ type: "nominate_color", color: mappedColor });
            } else if (active.session && active.session.nominateColor(mappedColor)) {
              syncActiveSessionUi();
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

      if (lower === "g" && !event.repeat && appModeRef.current !== "online-match") {
        const options: readonly GuidelineOption[] =
          appModeRef.current === "practice" ? PRACTICE_GUIDELINE_OPTIONS : MATCH_GUIDELINE_OPTIONS;
        const idx = options.findIndex((o) => o.value === aimRef.current.guidelineLevel);
        const next = options[(idx + 1) % options.length];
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
    handleCancelOnlineLobby,
    handleGuidelineChange,
    handleNominateFreeBall,
    handleUndo,
    nudgeAimAngle,
    readActiveTurnState,
    syncActiveSessionUi,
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

    const resolveBeginnerPostImpactTrail = (
      snap: SessionSnapshot | MatchSnapshot,
      aimState: AimVisualState,
      awaitingFreeBallNow: boolean,
      isDraggingNow: boolean,
    ): CuePostImpactTrail | null => {
      if (
        appModeRef.current !== "practice" ||
        aimState.guidelineLevel !== "beginner" ||
        snap.phase !== "AIMING" ||
        awaitingFreeBallNow ||
        isDraggingNow ||
        aimState.hidden ||
        aimState.preview?.hit.kind !== "ball"
      ) {
        beginnerTrailCacheRef.current = null;
        return null;
      }

      const tip = tipOffsetRef.current;
      const cached = beginnerTrailCacheRef.current;
      if (
        cached &&
        cached.table === snap.table &&
        cached.physics === snap.physics &&
        cached.angleRad === aimState.angleRad &&
        cached.power === aimState.power &&
        cached.tipX === tip.x &&
        cached.tipY === tip.y
      ) {
        let match = true;
        let idx = 0;
        for (const ball of snap.balls) {
          if (ball.potted) {
            continue;
          }
          if (
            idx + 2 >= cached.onTableBallData.length ||
            cached.onTableBallData[idx] !== ball.id ||
            cached.onTableBallData[idx + 1] !== ball.x ||
            cached.onTableBallData[idx + 2] !== ball.y
          ) {
            match = false;
            break;
          }
          idx += 3;
        }
        if (match && idx === cached.onTableBallData.length) {
          return cached.trail;
        }
      }

      const onTableBallData: number[] = [];
      for (const ball of snap.balls) {
        if (!ball.potted) {
          onTableBallData.push(ball.id, ball.x, ball.y);
        }
      }

      const trail = computeCuePostImpactTrail(
        snap.balls,
        {
          angleRad: aimState.angleRad,
          power: aimState.power,
          tipOffset: tip,
        },
        snap.table,
        getTableGeometry(snap.table),
        snap.physics,
      );

      beginnerTrailCacheRef.current = {
        table: snap.table,
        physics: snap.physics,
        angleRad: aimState.angleRad,
        power: aimState.power,
        tipX: tip.x,
        tipY: tip.y,
        onTableBallData,
        trail,
      };

      return trail;
    };

    const frame = (now: number) => {
      const dt = Math.min(MAX_FRAME_DT_SECONDS, Math.max(0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      const canvas = canvasRef.current;
      const vp = viewportRef.current;
      const staticTable = staticTableRef.current;
      const isOnline = appModeRef.current === "online-match";
      const isMatch = appModeRef.current === "local-match" && matchSessionRef.current !== null;
      const activeSession: ActiveSession | null = isMatch
        ? matchSessionRef.current
        : sessionRef.current;

      if (canvas && vp && staticTable) {
        const activeScale = fastForwardHeldRef.current ? FAST_FORWARD_SCALE : 1;
        let snapshot: SessionSnapshot | MatchSnapshot | null = null;
        let frameEvents: readonly PhysicsEvent[] = [];
        let aimToRender: AimVisualState = aimRef.current;
        let allowZoom = true;

        if (isOnline) {
          const replay = onlineReplayRef.current;
          if (replay && replay.isActive()) {
            const stepResult = replay.step(dt, activeScale);
            if (stepResult) {
              snapshot = stepResult.snapshot;
              frameEvents = stepResult.events;
              if (stepResult.finished) {
                if (stepResult.settledRoom) {
                  awaitingSettledSeqRef.current = null;
                  lastOnlineReplaySnapshotRef.current = null;
                  setOnlineReplaying(false);
                  applyAuthoritativeOnlineRoomRef.current(
                    stepResult.settledRoom,
                    onlineMySeatRef.current,
                    { afterShot: true, opponentPreview: stepResult.opponentPreview },
                  );
                  if (stepResult.settledRoom.snapshot) {
                    snapshot = stepResult.settledRoom.snapshot;
                  }
                } else {
                  lastOnlineReplaySnapshotRef.current = stepResult.snapshot;
                }
              } else {
                lastOnlineReplaySnapshotRef.current = stepResult.snapshot;
              }
            }
          } else if (awaitingSettledSeqRef.current !== null && lastOnlineReplaySnapshotRef.current) {
            snapshot = lastOnlineReplaySnapshotRef.current;
          } else {
            snapshot = onlineRoomRef.current?.snapshot ?? null;
          }

          const isMyOnlineAim =
            snapshot !== null &&
            "match" in snapshot &&
            snapshot.phase === "AIMING" &&
            onlineMySeatRef.current !== null &&
            snapshot.match.activeSeat === onlineMySeatRef.current &&
            !awaitingStrikeEchoRef.current &&
            awaitingSettledSeqRef.current === null;
          aimToRender = isMyOnlineAim
            ? aimRef.current
            : (opponentAimRef.current ?? HIDDEN_AIM_STATE);
          allowZoom = isMyOnlineAim;
        } else if (activeSession) {
          snapshot = activeSession.step(dt, activeScale);
          frameEvents = snapshot.recentEvents;

          // Synchronously refresh aim or cue-ball placement preview on exact transition frame,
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
              preview: activeSession.computeAimPreview(aimRef.current.angleRad),
            };
          } else if (
            prevPhaseRef.current !== "PLACING_CUE_BALL" &&
            snapshot.phase === "PLACING_CUE_BALL"
          ) {
            const defPreview = buildDefaultPlacementPreview(activeSession);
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

          if ("match" in snapshot) {
            const curSeat = snapshot.match.activeSeat;
            if (prevPhaseRef.current === "SIMULATING" && snapshot.phase === "AIMING") {
              if (prevMatchSeatRef.current !== null && prevMatchSeatRef.current !== curSeat) {
                showTurnToast(`换手 · 轮到 ${snapshot.match.players[curSeat].name} 击球`);
              }
            } else if (
              prevPhaseRef.current === "SIMULATING" &&
              (snapshot.phase === "PLACING_CUE_BALL" ||
                snapshot.phase === "FOUL_DECISION" ||
                snapshot.phase === "FRAME_OVER" ||
                snapshot.phase === "MATCH_OVER")
            ) {
              clearTurnToast();
            }
            prevMatchSeatRef.current = curSeat;
            syncMatchUiFromSnapshot(activeSession as MatchSession);
          } else {
            syncUiFromSnapshot(activeSession as PracticeSession);
          }
          prevPhaseRef.current = snapshot.phase;
        }

        if (snapshot) {
          // Trigger real sampled Web Audio impulse sounds only for fresh per-frame physics events
          if (frameEvents.length > 0) {
            soundEngineRef.current?.playEvents(frameEvents);
          }

          const isRuleEnforced = "match" in snapshot || snapshot.rules.mode === "rule-break";
          const curBallOn = "match" in snapshot ? snapshot.match.ballOn : snapshot.rules.ballOn;
          const curNominatedColor =
            "match" in snapshot ? snapshot.match.nominatedColor : snapshot.rules.nominatedColor;
          const curNominationSource =
            "match" in snapshot ? snapshot.match.nominationSource : snapshot.rules.nominationSource;
          const curFreeBallActive =
            "match" in snapshot
              ? snapshot.match.isFreeBallActive
              : snapshot.rules.mode === "rule-break" && snapshot.rules.isFreeBallActive;
          const curFreeBallId =
            "match" in snapshot
              ? snapshot.match.freeBallBallId
              : snapshot.rules.mode === "rule-break"
                ? snapshot.rules.freeBallBallId
                : null;

          // Smooth camera zoom loupe focused on target impact zone while Z is held during AIMING
          const cueBall = snapshot.balls.find((b) => b.kind === "cue" && !b.potted);
          const awaitingFreeBall = curFreeBallActive && curFreeBallId === null;
          const wantZoom =
            allowZoom &&
            loupeHeldRef.current &&
            snapshot.phase === "AIMING" &&
            !awaitingFreeBall &&
            Boolean(cueBall);
          const targetZoom = wantZoom ? LOUPE_TARGET_ZOOM : 1;
          const focus = wantZoom
            ? resolveLoupeFocus(aimToRender.preview, cueBall, snapshot.table)
            : { x: snapshot.table.width * 0.5, y: snapshot.table.height * 0.5 };
          stepCamera(cameraRef.current, targetZoom, focus.x, focus.y, dt);

          // Collect cushion impact visuals only on firm impacts so gentle rail touches look crisp & stiff
          for (const ev of frameEvents) {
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
            !("match" in snapshot) &&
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
              snapshot.phase === "AIMING" && isRuleEnforced && !curFreeBallActive
                ? resolveHighlightedColor(
                    {
                      ballOn: curBallOn,
                      nominatedColor: curNominatedColor,
                      nominationSource: curNominationSource,
                    },
                    aimToRender,
                  )
                : null,
            freeBall:
              snapshot.phase === "AIMING" && isRuleEnforced && curFreeBallActive
                ? {
                    eligibleIds: getEligibleFreeBallIds(snapshot.balls, curBallOn),
                    nominatedId: curFreeBallId,
                    ballOnPoints: ballOnBasePoints(curBallOn),
                  }
                : null,
            dragPlacement,
            showShotTrail: showShotTrailRef.current,
          };

          const postImpactCueTrail = resolveBeginnerPostImpactTrail(
            snapshot,
            aimToRender,
            awaitingFreeBall,
            dragPlacement !== null,
          );
          const aimForFrame: AimVisualState =
            postImpactCueTrail !== null || aimToRender.postImpactCueTrail !== undefined
              ? { ...aimToRender, postImpactCueTrail }
              : aimToRender;

          const ctx = canvas.getContext("2d");
          if (ctx) {
            renderTableFrame(
              ctx,
              staticTable,
              vp,
              snapshot,
              aimForFrame,
              cueBallStyleRef.current,
              cushionImpactsRef.current,
              now,
              cameraRef.current,
              ruleVisuals,
            );
          }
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
  }, [clearTurnToast, getTableGeometry, rebuildCanvasSize, showTurnToast, syncMatchUiFromSnapshot, syncUiFromSnapshot]);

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
    balls: readonly BallSnapshot[],
  ): number | null => {
    const cueBall = balls.find((b) => b.kind === "cue" && !b.potted);
    if (!cueBall) {
      return null;
    }
    const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
    const dx = worldPos.x - cueBall.x;
    const dy = worldPos.y - cueBall.y;
    return Math.hypot(dx, dy) > 1e-4 ? Math.atan2(dy, dx) : null;
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const active = readActiveTurnState();
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);
    if (!active || !active.canAct || !vp || !pointer) {
      return;
    }

    const drag = dragStateRef.current;
    if (
      drag &&
      !drag.fromTray &&
      active.kind === "practice" &&
      active.phase === "AIMING" &&
      active.isPracticeFreeTable
    ) {
      const practiceSession = active.session as PracticeSession;
      if (!drag.isActive) {
        const movedPx = Math.hypot(pointer.x - drag.startX, pointer.y - drag.startY);
        if (movedPx >= DRAG_ACTIVATION_THRESHOLD_PX) {
          drag.isActive = true;
          setIsDraggingBall(true);
        }
      }
      if (drag.isActive) {
        const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
        const preview = practiceSession.previewBallPlacement(drag.ballId, worldPos.x, worldPos.y);
        drag.preview = preview;
        setIsDragValid((prev) => (prev === preview.isValid ? prev : preview.isValid));
      }
      return;
    }

    if (active.phase === "PLACING_CUE_BALL") {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const preview = previewCuePlacementForActive(active, worldPos.x, worldPos.y);
      placementPreviewRef.current = preview;
      setIsPlacementValid((prev) => (prev === preview.isValid ? prev : preview.isValid));
      emitOnlinePlacementSync(preview.x, preview.y, false);
      return;
    }

    const cueActive = active.balls.some((b) => b.kind === "cue" && !b.potted);
    const awaitingFreeBall = active.isFreeBallActive && active.freeBallBallId === null;
    if (active.phase !== "AIMING" || !cueActive || awaitingFreeBall) {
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

    const angle = computeAimAngleFromPointer(pointer, vp, active.balls);
    if (angle !== null) {
      hasFineTunedRef.current = false;
      updateAimAngle(angle);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const active = readActiveTurnState();
    const vp = viewportRef.current;
    const pointer = getPointerCoords(event);
    if (!active || !active.canAct || !vp || !pointer) {
      return;
    }

    if (active.phase === "PLACING_CUE_BALL") {
      if (event.button !== 0) {
        return;
      }
      soundEngineRef.current?.unlock();
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const preview = previewCuePlacementForActive(active, worldPos.x, worldPos.y);
      placementPreviewRef.current = preview;
      setIsPlacementValid(preview.isValid);
      if (preview.isValid) {
        confirmCueBallAt(preview.x, preview.y);
      }
      return;
    }

    // Free Table mode (practice only): allow dragging any on-table ball even when the cue ball is currently potted
    if (
      active.kind === "practice" &&
      active.phase === "AIMING" &&
      active.isPracticeFreeTable &&
      event.button === 0 &&
      !aimRef.current.isLocked
    ) {
      const practiceSession = active.session as PracticeSession;
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = active.table.ballRadius * 1.45;
      const hitBall = active.balls.find(
        (b) => !b.potted && Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (hitBall) {
        soundEngineRef.current?.unlock();
        const preview = practiceSession.previewBallPlacement(hitBall.id, hitBall.x, hitBall.y);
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

    const cueActive = active.balls.some((b) => b.kind === "cue" && !b.potted);
    if (active.phase !== "AIMING" || !cueActive) {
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
    if (active.isFreeBallActive) {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = active.table.ballRadius * 1.55;
      const clickedFreeBall = active.balls.find(
        (b) =>
          !b.potted &&
          b.kind !== "cue" &&
          !isBallLegalOn(b, active.ballOn) &&
          Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (active.freeBallBallId === null) {
        if (clickedFreeBall) {
          handleNominateFreeBall(clickedFreeBall.id);
        }
        return;
      }
      if (clickedFreeBall && clickedFreeBall.id !== active.freeBallBallId) {
        handleNominateFreeBall(clickedFreeBall.id);
        return;
      }
    }

    // On an any-color turn (both before and after locking direction), clicking another colour ball
    // explicitly nominates it without deadlocking aim-lock or firing an unintended shot.
    if (active.isRuleEnforced && !active.isFreeBallActive && active.ballOn.kind === "any-color") {
      const worldPos = screenToWorldWithCamera(pointer.x, pointer.y, vp, cameraRef.current);
      const pickRadius = active.table.ballRadius * 1.45;
      const clickedColorBall = active.balls.find(
        (b) =>
          !b.potted &&
          isColorBall(b.kind) &&
          Math.hypot(worldPos.x - b.x, worldPos.y - b.y) <= pickRadius,
      );
      if (clickedColorBall && isColorBall(clickedColorBall.kind)) {
        const currentHighlight = resolveHighlightedColor(active, aimRef.current);
        const currentTargetColor = currentHighlight?.color ?? null;
        if (clickedColorBall.kind !== currentTargetColor) {
          if (active.kind === "online-match") {
            onlineClientRef.current?.send({
              type: "nominate_color",
              color: clickedColorBall.kind,
            });
          } else if (active.session && active.session.nominateColor(clickedColorBall.kind)) {
            syncActiveSessionUi();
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
        : (computeAimAngleFromPointer(pointer, vp, active.balls) ?? aimRef.current.angleRad);
      updateAimAngle(lockedAngle);
      aimRef.current = {
        ...aimRef.current,
        isLocked: true,
      };
      setIsAngleLocked(true);
      emitOnlineAimSync(true);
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

    if (active.kind === "online-match") {
      const sent = onlineClientRef.current?.send({
        type: "strike",
        shot: {
          angleRad: finalAngle,
          power: finalPower,
          tipOffset: tipOffsetRef.current,
        },
      });
      if (sent) {
        awaitingStrikeEchoRef.current = true;
      } else {
        showTurnToast("网络连接已断开，本次出杆未发送，请等待重连后重试");
      }
      return;
    }

    if (active.session) {
      active.session.strike({
        angleRad: finalAngle,
        power: finalPower,
        tipOffset: tipOffsetRef.current,
      });
      syncActiveSessionUi();
    }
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
        computeAimAngleFromPointer(pointer, vp, session.getSnapshot().balls) ?? aimRef.current.angleRad;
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
    emitOnlineAimSync(false);
  };

  const handleTipOffsetChange = useCallback(
    (nextOffset: CueTipOffset) => {
      tipOffsetRef.current = nextOffset;
      setTipOffset(nextOffset);
      emitOnlineAimSync(false);
    },
    [emitOnlineAimSync],
  );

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

  const practiceSnap = sessionRef.current.getSnapshot();
  const maxTipOffsetRatio = practiceSnap.physics.maxTipOffsetRatio;
  const effectiveMuted = isMuted || volume <= 0;
  const activeGuidelineLabel =
    PRACTICE_GUIDELINE_OPTIONS.find((opt) => opt.value === guidelineLevel)?.label ?? "练习";

  const isOnlineMatch =
    appMode === "online-match" &&
    onlineRoom !== null &&
    matchState !== null &&
    onlineMySeat !== null;
  const isAnyMatch =
    (appMode === "local-match" || appMode === "online-match") && matchState !== null;
  const effectiveMatchPhase: MatchPhase =
    isOnlineMatch && onlineReplaying ? "SIMULATING" : matchPhase;

  const isMyOnlineSeatTurn = !isOnlineMatch || matchState.activeSeat === onlineMySeat;
  const canActInOnlineTurn =
    isMyOnlineSeatTurn &&
    (!isOnlineMatch || (!onlineReplaying && onlineConnectionState === "connected"));
  const isMyOnlineDecisionSeat =
    !isOnlineMatch || matchState.pendingFoulDecision?.decisionSeat === onlineMySeat;
  const canActInOnlineDecision =
    isMyOnlineDecisionSeat && (!isOnlineMatch || onlineConnectionState === "connected");
  const isOnlineReconnecting = isOnlineMatch && onlineConnectionState !== "connected";

  const opponentSeat: PlayerSeat | null =
    onlineMySeat === 0 ? 1 : onlineMySeat === 1 ? 0 : null;
  const opponentSeatSummary =
    isOnlineMatch && opponentSeat !== null ? onlineRoom.seats[opponentSeat] : null;
  const opponentLeftRoom = Boolean(opponentSeatSummary?.leftRoom);
  const mySeatSummary = isOnlineMatch ? onlineRoom.seats[onlineMySeat] : null;

  const onlineBarMeta: OnlineMatchBarMeta | undefined = isOnlineMatch
    ? {
        roomCode: onlineRoom.roomCode,
        mySeat: onlineMySeat,
        connectionState: onlineConnectionState,
        opponentConnected: Boolean(opponentSeatSummary?.connected),
        opponentLeftRoom,
      }
    : undefined;

  const onlineReadyState: OnlineSummaryReadyState | undefined = isOnlineMatch
    ? {
        myReady: Boolean(mySeatSummary?.readyForNext),
        opponentReady: Boolean(opponentSeatSummary?.readyForNext),
        opponentConnected: Boolean(opponentSeatSummary?.connected),
        opponentLeftRoom,
        isConnected: onlineConnectionState === "connected",
      }
    : undefined;

  const activePhase: SessionPhase | MatchPhase = isAnyMatch ? effectiveMatchPhase : phase;
  const activeEscapeDrill = isAnyMatch
    ? undefined
    : getEscapeDrillById(activePreset);
  const activeBallOn = isAnyMatch ? matchState.ballOn : rules.ballOn;
  const activeNominatedColor = isAnyMatch ? matchState.nominatedColor : rules.nominatedColor;
  const activeNominationSource = isAnyMatch ? matchState.nominationSource : rules.nominationSource;
  const activeIsRespottedBlack = isAnyMatch ? matchState.isRespottedBlack : rules.isRespottedBlack;
  const activeRedsRemaining = isAnyMatch ? matchState.redsRemaining : rules.redsRemaining;
  const activeIsFreeBall = isAnyMatch
    ? matchState.isFreeBallActive
    : rules.mode === "rule-break" && rules.isFreeBallActive;
  const activeFreeBallId = isAnyMatch
    ? matchState.freeBallBallId
    : rules.mode === "rule-break"
      ? rules.freeBallBallId
      : null;

  const activeColorDisplay: ColorBallKind | null =
    activeBallOn.kind === "color"
      ? activeBallOn.color
      : activeBallOn.kind === "any-color"
        ? activeNominationSource === "manual"
          ? activeNominatedColor
          : autoLockedColor
        : null;

  const awaitingFreeBallNomination =
    activePhase === "AIMING" && activeIsFreeBall && activeFreeBallId === null;
  const nominatedFreeBallOption =
    activeIsFreeBall && activeFreeBallId !== null
      ? (freeBallOptions.find((opt) => opt.id === activeFreeBallId) ?? null)
      : null;
  const currentBallOnPoints = ballOnBasePoints(activeBallOn);

  const ballOnLabel =
    activePhase === "FRAME_OVER" || activePhase === "MATCH_OVER"
      ? isAnyMatch
        ? "本局已结束"
        : "单局已清台"
      : activeIsFreeBall
        ? nominatedFreeBallOption
          ? `自由球：${nominatedFreeBallOption.label}（按 ${currentBallOnPoints} 分）`
          : "自由球：请先指球"
        : activeIsRespottedBlack
          ? "平分争黑 · 黑球 (7)"
          : activeBallOn.kind === "red"
            ? `目标：红球（剩 ${activeRedsRemaining}）`
            : activeBallOn.kind === "any-color"
              ? activeColorDisplay
                ? `目标：${COLOR_LABELS_ZH[activeColorDisplay]} (${COLOR_POINTS[activeColorDisplay]})`
                : "目标：任意彩球"
              : `清彩：${COLOR_LABELS_ZH[activeBallOn.color]} (${COLOR_POINTS[activeBallOn.color]})`;

  const ballOnDotClass =
    activeIsFreeBall
      ? nominatedFreeBallOption
        ? nominatedFreeBallOption.kind
        : "any-color"
      : activeBallOn.kind === "red"
        ? "red"
        : activeColorDisplay
          ? activeColorDisplay
          : "any-color";

  const matchActivePlayerName = isAnyMatch
    ? matchState.players[matchState.activeSeat].name
    : "";
  const matchConcedeActorSeat: PlayerSeat = isAnyMatch
    ? effectiveMatchPhase === "FOUL_DECISION" && matchState.pendingFoulDecision
      ? matchState.pendingFoulDecision.decisionSeat
      : matchState.activeSeat
    : 0;

  const controlsDisabled =
    activePhase !== "AIMING" ||
    awaitingFreeBallNomination ||
    anyModalOpen ||
    !canActInOnlineTurn;

  const stunGuide: StunGuideRecommendation | null = useMemo(() => {
    if (appMode !== "practice" || guidelineLevel === "hardcore") {
      return null;
    }
    if (phase !== "AIMING" || awaitingFreeBallNomination || isDraggingBall) {
      return { status: "no-target" };
    }
    return computeStunTipRecommendation(
      stunTargetDistance,
      powerRatio,
      practiceSnap.table,
      practiceSnap.physics,
    );
  }, [
    appMode,
    awaitingFreeBallNomination,
    guidelineLevel,
    isDraggingBall,
    phase,
    powerRatio,
    practiceSnap.physics,
    practiceSnap.table,
    stunTargetDistance,
  ]);
  const canvasCursorClass =
    isOnlineMatch && !canActInOnlineTurn
      ? ""
      : isDraggingBall
        ? isDragValid
          ? "is-placing"
          : "is-placing-invalid"
        : activePhase === "PLACING_CUE_BALL"
          ? isPlacementValid
            ? "is-placing"
            : "is-placing-invalid"
          : awaitingFreeBallNomination
            ? "is-free-ball-pick"
            : isAngleLocked
              ? "is-locked"
              : "";

  const cuePlacementText = cuePlacementArea === "full-table"
    ? {
        invalid: "位置与台面球重叠（< 2R + 0.5 mm），请移至台面空白处",
        instruction: "全台摆母球：移动光标选位，单击或按 Enter 确认放置母球",
        hint: "全台摆母球：移至球台内空白处 · 单击或按 Enter 确认落球",
      }
    : {
        invalid: "位置与台面球重叠（< 2R + 0.5 mm），请移至开球区空白处",
        instruction: "开球区摆球：移动光标选位，单击或按 Enter 确认放置母球",
        hint: "开球区（D-Zone）摆球：移动光标自动贴合边线 · 单击或按 Enter 确认落球",
      };

  const stageNotice = (() => {
    if (isAnyMatch) {
      if (
        effectiveMatchPhase === "FRAME_OVER" ||
        effectiveMatchPhase === "MATCH_OVER" ||
        effectiveMatchPhase === "FOUL_DECISION"
      ) {
        return null;
      }
      if (effectiveMatchPhase === "AIMING" && matchState.isFreeBallActive) {
        return null;
      }
      if (effectiveMatchPhase === "PLACING_CUE_BALL") {
        if (isOnlineMatch && isMyOnlineSeatTurn && isOnlineReconnecting) {
          return {
            kind: "foul" as const,
            text: "网络重连中，暂不可确认摆球，连接恢复后即可继续…",
          };
        }
        if (matchState.isRespottedBlack) {
          return {
            kind: "respotted" as const,
            text: isOnlineMatch
              ? isMyOnlineSeatTurn
                ? "平分争黑！掷币由你先手在开球区（D-Zone）放置母球"
                : `平分争黑！掷币由 ${matchActivePlayerName} 先手在开球区（D-Zone）放置母球…`
              : `平分争黑！掷币由 ${matchActivePlayerName} 先手在开球区（D-Zone）放置母球`,
          };
        }
        if (isOnlineMatch && !isMyOnlineSeatTurn) {
          return {
            kind: "info" as const,
            text: `等待对手 ${matchActivePlayerName} 在开球区（D-Zone）放置母球…`,
          };
        }
        if (!isPlacementValid) {
          return {
            kind: "foul" as const,
            text: `${matchActivePlayerName}：位置与台面球重叠（< 2R + 0.5 mm），请移至开球区空白处`,
          };
        }
        return {
          kind: "info" as const,
          text: isOnlineMatch
            ? "轮到你在开球区（D-Zone）放置母球 · 单击或按 Enter 确认"
            : `请 ${matchActivePlayerName} 在开球区（D-Zone）放置母球 · 单击或按 Enter 确认`,
        };
      }
      return null;
    }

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
        text: cuePlacementText.invalid,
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
        text: cuePlacementText.instruction,
      };
    }
    return null;
  })();

  const bottomHint = opponentLeftRoom && effectiveMatchPhase !== "SIMULATING"
    ? "对手已退出房间 · 可点击「退出房间」返回练球"
    : isAnyMatch
    ? effectiveMatchPhase === "FRAME_OVER" || effectiveMatchPhase === "MATCH_OVER"
      ? isOnlineMatch
        ? "本局已结算 · 请在桌面战报弹窗中准备下一局、请求再来一场或退出房间"
        : "本局已结算 · 请在桌面战报弹窗中继续下一局、再来一场或返回单人练球"
      : effectiveMatchPhase === "FOUL_DECISION" && matchState.pendingFoulDecision
        ? isOnlineMatch && !isMyOnlineDecisionSeat
          ? `等待对手 ${matchState.players[matchState.pendingFoulDecision.decisionSeat].name} 做出犯规判罚决策…`
          : isOnlineReconnecting
            ? "网络重连中，操作暂时锁定，恢复连接后即可做出犯规判罚决策…"
            : isOnlineMatch
              ? "请你在桌面面板选择自己接手打、让对方重打、复位重打（Miss）或启用自由球"
              : `请 ${matchState.players[matchState.pendingFoulDecision.decisionSeat].name} 在桌面面板选择自己接手打、让对方重打、复位重打（Miss）或启用自由球`
        : effectiveMatchPhase === "SIMULATING"
          ? "按住 Space 键可 3× 无损快进本端播放"
          : isOnlineMatch && isMyOnlineSeatTurn && isOnlineReconnecting
            ? "网络重连中，操作暂时锁定，恢复连接后即可继续你的回合…"
            : isOnlineMatch && !isMyOnlineSeatTurn
              ? effectiveMatchPhase === "PLACING_CUE_BALL"
                ? `对手 ${matchActivePlayerName} 正在开球区摆球 · 观战中（操作已锁定）`
                : `对手 ${matchActivePlayerName} 正在瞄准击球 · 实时同步观战中（操作已锁定）`
              : effectiveMatchPhase === "PLACING_CUE_BALL"
                ? isOnlineMatch
                  ? "请你在开球区（D-Zone）摆球 · 单击或按 Enter 确认落球"
                  : `请 ${matchActivePlayerName} 在开球区（D-Zone）摆球 · 单击或按 Enter 确认落球`
                : awaitingFreeBallNomination
                  ? isOnlineMatch
                    ? "请你先指定自由球：点击台面发光非目标球、顶部按钮或按 2~7"
                    : `请 ${matchActivePlayerName} 先指定自由球：点击台面发光非目标球、顶部按钮或按 2~7`
                  : isAngleLocked
                    ? `${isOnlineMatch ? "你的" : `${matchActivePlayerName} `}方向已锁定：滚轮 / ←→ / Shift 微调 0.02°，按住 Z 放大，调好力度左键出杆（右键 / Esc 解锁）`
                    : matchState.ballOn.kind === "any-color"
                      ? `${isOnlineMatch ? "你的" : `${matchActivePlayerName} `}彩球回合：瞄准自动锁定彩球，点击台面彩球或按 2~7 手动指球 · 左键锁定方向`
                      : isOnlineMatch
                        ? "轮到你击球 · 滚轮 / ←→ / Shift 0.02° 微调 · Z 放大 · T 开关残影 · 左键锁定方向"
                        : `轮到 ${matchActivePlayerName} 击球 · 滚轮 / ←→ / Shift 0.02° 微调 · Z 放大 · T 开关残影 · 左键锁定方向`
    : isDraggingBall
      ? "自由摆球拖拽中：松开鼠标放置球体（拖出库边自动钳制，重叠位置禁止落球）"
      : phase === "FRAME_OVER"
        ? "本局已结束 · 点击「再来一局」或右上角「重新摆球」开启新的一局"
        : phase === "FOUL_DECISION"
          ? "犯规判罚待决策：请在桌面面板选择继续击打、复位重打（Miss）或启用自由球（Free Ball）"
          : phase === "PLACING_CUE_BALL"
            ? cuePlacementText.hint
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
      {isAnyMatch ? (
        <MatchScoreBar
          phase={effectiveMatchPhase}
          match={matchState}
          effectiveMuted={effectiveMuted}
          volume={volume}
          isToolbarOpen={isToolbarOpen}
          activeGuidelineLabel={activeGuidelineLabel}
          onlineMeta={onlineBarMeta}
          onToggleMute={handleToggleMute}
          onVolumeChange={handleVolumeChange}
          onToggleToolbar={() => setIsToolbarOpen((prev) => !prev)}
          onRequestConcede={() => setConfirmDialog("concede")}
          onRequestExitToPractice={handleRequestExitToPractice}
        />
      ) : (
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
            <button
              type="button"
              className="local-match-entry-btn"
              onClick={(event) => {
                event.currentTarget.blur();
                setIsMatchSetupOpen(true);
              }}
              title="开启同屏本地双人对局（完整 WPBSA 对抗与 BO1/3/5 赛制）"
            >
              本地双人对局
            </button>
            <button
              type="button"
              className="online-match-entry-btn"
              onClick={(event) => {
                event.currentTarget.blur();
                handleOpenOnlineLobby();
              }}
              title="创建或加入局域网 / 自建服务器联机房间"
            >
              联机对局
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
                自由摆球 · {activeEscapeDrill?.label ?? RACK_PRESET_LABELS_ZH[activePreset]}（可拖拽任意球）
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
      )}

      {isToolbarOpen && (
        <div
          id="collapsible-practice-toolbar"
          className="collapsible-toolbar"
          role="region"
          aria-label="折叠工具栏"
        >
          {!isAnyMatch ? (
            <>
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

              <div className="toolbar-section rack-preset-section">
                <span className="toolbar-label">阵型</span>
                <div className="segmented-toggle rack-preset-toggle" role="group" aria-label="摆球阵型">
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
                  <button
                    type="button"
                    className={`seg-btn ${activeEscapeDrill ? "active" : ""}`}
                    aria-pressed={Boolean(activeEscapeDrill)}
                    onClick={(event) => {
                      event.currentTarget.blur();
                      handleLoadPreset(activeEscapeDrill?.id ?? "snooker-escape");
                    }}
                    title={
                      rules.mode === "free-table"
                        ? `加载解球训练球形（可直接击打或自由拖拽调整），可从右侧切换 ${ESCAPE_DRILLS.length} 种经典球形`
                        : `加载解球训练球形（固定母球直接击打），可从右侧切换 ${ESCAPE_DRILLS.length} 种经典球形`
                    }
                  >
                    {RACK_PRESET_LABELS_ZH["snooker-escape"]}
                  </button>
                </div>
                <div className={`escape-drill-control ${activeEscapeDrill ? "is-active" : ""}`}>
                  <select
                    className="escape-drill-select"
                    aria-label="解球训练球形"
                    aria-describedby={activeEscapeDrill ? "escape-drill-hint" : undefined}
                    value={activeEscapeDrill?.id ?? ""}
                    onKeyDown={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      const drill = getEscapeDrillById(event.currentTarget.value);
                      if (drill) {
                        event.currentTarget.blur();
                        handleLoadPreset(drill.id);
                      }
                    }}
                  >
                    <option value="" disabled>选择解球球形</option>
                    {ESCAPE_DRILLS.map((drill) => (
                      <option key={drill.id} value={drill.id}>{drill.label}</option>
                    ))}
                  </select>
                  {activeEscapeDrill && (
                    <span id="escape-drill-hint" className="escape-drill-hint" aria-live="polite">
                      {activeEscapeDrill.hint}
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <span className="toolbar-match-note">
              {isOnlineMatch
                ? `联机房间 ${onlineRoom.roomCode} · 服务端权威校验 · 辅助线按建房设定统一锁定`
                : "本地双人公平对抗 · 已关闭自由摆球与悔杆 · 双方统一辅助线档位"}
            </span>
          )}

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
            <span className="toolbar-label">辅助线{isOnlineMatch ? "（房规锁定）" : " (G)"}</span>
            <div className="segmented-toggle" role="group" aria-label="辅助线档位">
              {(appMode !== "practice" ? MATCH_GUIDELINE_OPTIONS : PRACTICE_GUIDELINE_OPTIONS).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`seg-btn ${guidelineLevel === opt.value ? "active" : ""}`}
                  disabled={isOnlineMatch}
                  onClick={(event) => {
                    event.currentTarget.blur();
                    if (!isOnlineMatch) {
                      handleGuidelineChange(opt.value);
                    }
                  }}
                  title={isOnlineMatch ? "联机房间内辅助线档位由建房设置统一锁定" : "切换辅助线档位（快捷键 G）"}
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

      <main className="table-stage">
        <div className="table-viewport" ref={containerRef}>
          <canvas
            ref={canvasRef}
            className={`snooker-canvas ${canvasCursorClass}`}
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onContextMenu={(event) => event.preventDefault()}
          />

          {!isAnyMatch &&
            rules.mode === "free-table" &&
            phase === "AIMING" &&
            pottedTrayItems.length > 0 && (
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

          {isAnyMatch &&
            effectiveMatchPhase === "FOUL_DECISION" &&
            matchState.pendingFoulDecision &&
            matchState.lastOutcome && (
            <section className="foul-decision-panel" role="dialog" aria-label="双人犯规决策面板">
              <div className="foul-decision-header">
                <span className="foul-decision-title">
                  {isOnlineMatch && !isMyOnlineDecisionSeat
                    ? `你已犯规 · 等待 ${matchState.players[matchState.pendingFoulDecision.decisionSeat].name} 决策`
                    : isOnlineMatch
                      ? `请你决策 · ${matchState.players[matchState.pendingFoulDecision.offenderSeat].name} 犯规`
                      : `请 ${matchState.players[matchState.pendingFoulDecision.decisionSeat].name} 决策 · ${matchState.players[matchState.pendingFoulDecision.offenderSeat].name} 犯规`}
                </span>
                <span className="foul-decision-penalty">罚分 +{matchState.lastOutcome.foulPoints}</span>
              </div>
              <ul className="foul-reason-list">
                {matchState.lastOutcome.foulReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
              {matchState.lastOutcome.respottedColors.length > 0 && (
                <p className="foul-decision-meta">
                  已复位彩球：
                  {matchState.lastOutcome.respottedColors.map((c) => COLOR_LABELS_ZH[c]).join("、")}
                </p>
              )}
              {matchState.snookers.isRequired && !matchState.pendingFoulDecision.canCallMiss && (
                <p className="foul-decision-meta">
                  当前已进入超分阶段（需斯诺克），按 WPBSA 规则不提供复位重打（Miss）。
                </p>
              )}
              {matchState.pendingFoulDecision.canTakeFreeBall && (
                <p className="foul-decision-snooker">
                  已触发障碍球（斯诺克）几何判定：
                  {matchState.players[matchState.pendingFoulDecision.decisionSeat].name}
                  可选择启用自由球（Free Ball）。
                </p>
              )}
              {isMyOnlineDecisionSeat ? (
                <div className="foul-decision-actions">
                  <button
                    type="button"
                    className="foul-btn primary"
                    disabled={!canActInOnlineDecision}
                    onClick={() => handleMatchFoulDecision("take-turn")}
                  >
                    {matchState.pendingFoulDecision.nextPhaseOnContinue === "PLACING_CUE_BALL"
                      ? "自己接手（开球区摆球）"
                      : "自己接手打"}
                  </button>
                  <button
                    type="button"
                    className="foul-btn play-again"
                    disabled={!canActInOnlineDecision}
                    onClick={() => handleMatchFoulDecision("play-again")}
                  >
                    让 {matchState.players[matchState.pendingFoulDecision.offenderSeat].name} 重打（Play Again）
                  </button>
                  {matchState.pendingFoulDecision.canCallMiss && (
                    <button
                      type="button"
                      className="foul-btn miss"
                      disabled={!canActInOnlineDecision}
                      onClick={() => handleMatchFoulDecision("miss")}
                    >
                      复位重打（Miss）
                    </button>
                  )}
                  {matchState.pendingFoulDecision.canTakeFreeBall && (
                    <button
                      type="button"
                      className="foul-btn free-ball"
                      disabled={!canActInOnlineDecision}
                      onClick={() => handleMatchFoulDecision("free-ball")}
                    >
                      启用自由球（Free Ball）
                    </button>
                  )}
                </div>
              ) : (
                <p className="foul-waiting-note">
                  对手正在选择「自己接手打 / 让你重打 / 复位重打（Miss） / 启用自由球」…
                </p>
              )}
              {isMyOnlineDecisionSeat && !canActInOnlineDecision && (
                <p className="foul-waiting-note">网络重连中，恢复连接后即可提交你的犯规决策…</p>
              )}
            </section>
          )}

          {!isAnyMatch &&
            rules.mode === "rule-break" &&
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

          {activePhase === "AIMING" && activeIsFreeBall && (
            <div className={`free-ball-bar ${awaitingFreeBallNomination ? "is-locked" : ""}`}>
              <span className="free-ball-bar-text">
                {isOnlineMatch && !isMyOnlineSeatTurn
                  ? awaitingFreeBallNomination
                    ? `等待对手 ${matchActivePlayerName} 指定自由球…`
                    : `${matchActivePlayerName} 已指自由球：${nominatedFreeBallOption?.label ?? ""}（按 ${currentBallOnPoints} 分计）`
                  : isOnlineReconnecting
                    ? "网络重连中，恢复连接后即可指定自由球…"
                    : awaitingFreeBallNomination
                      ? `${isOnlineMatch ? "请你指定自由球" : isAnyMatch ? `请 ${matchActivePlayerName} 指定自由球` : "自由球指球"}（必选，按 ${currentBallOnPoints} 分计）：`
                      : `${isOnlineMatch ? "你" : isAnyMatch ? `${matchActivePlayerName} ` : ""}已指自由球：${nominatedFreeBallOption?.label ?? ""}（按 ${currentBallOnPoints} 分计，可切换）`}
              </span>
              {canActInOnlineTurn && (
                <div className="free-ball-chips">
                  {freeBallOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`free-ball-chip ${activeFreeBallId === opt.id ? "active" : ""}`}
                      onClick={() => handleNominateFreeBall(opt.id)}
                    >
                      <span className={`ball-dot ${opt.kind}`} />
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {isAnyMatch &&
            !stageNotice &&
            !activeIsFreeBall &&
            (effectiveMatchPhase === "AIMING" || effectiveMatchPhase === "SIMULATING") && (
            <div
              className={`active-turn-pill seat-${matchState.activeSeat} ${turnToast && effectiveMatchPhase === "AIMING" ? "is-turn-change" : ""}`}
              role="status"
              aria-live="polite"
            >
              <span className="active-turn-dot" />
              {turnToast && effectiveMatchPhase === "AIMING" ? (
                <span>{turnToast}</span>
              ) : (
                <>
                  <span className="active-turn-label">
                    {effectiveMatchPhase === "SIMULATING"
                      ? "正在击球"
                      : isOnlineMatch
                        ? isMyOnlineSeatTurn
                          ? isOnlineReconnecting
                            ? "重连中（你的回合）"
                            : "轮到你击球"
                          : "对方击球"
                        : "当前击球"}
                  </span>
                  <strong className="active-turn-name">{matchActivePlayerName}</strong>
                  {matchState.players[matchState.activeSeat].currentBreak > 0 && (
                    <span className="active-turn-break">
                      单杆 {matchState.players[matchState.activeSeat].currentBreak}
                    </span>
                  )}
                </>
              )}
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

          {isLoupeActive &&
            canActInOnlineTurn &&
            activePhase === "AIMING" &&
            !awaitingFreeBallNomination && (
            <div className="stage-badge loupe-badge">局部放大 {LOUPE_TARGET_ZOOM.toFixed(1)}× · 松开 Z 恢复全桌</div>
          )}

          {isFastForwarding && activePhase === "SIMULATING" && (
            <div className="stage-badge ff-badge">3× 无损快进中 · 松开 Space 恢复常速</div>
          )}
        </div>

        {isAnyMatch && (
          <MatchScorePanel
            phase={effectiveMatchPhase}
            match={matchState}
            ballOnLabel={ballOnLabel}
            ballOnDotClass={ballOnDotClass}
            onlineMeta={onlineBarMeta}
          />
        )}
      </main>

      <footer className="bottom-dock">
        {activeEscapeDrill && !isToolbarOpen ? (
          <div className="practice-hints">
            <span className="hint escape-drill-footer-hint" title={activeEscapeDrill.hint}>
              {activeEscapeDrill.label} · {activeEscapeDrill.hint}
            </span>
            <span className="hint">{bottomHint}</span>
          </div>
        ) : (
          <span className="hint">{bottomHint}</span>
        )}

        <div className="hud-right-controls">
          <div className={`power-panel ${isAngleLocked && canActInOnlineTurn ? "active" : ""}`}>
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
              onPointerUp={(event) => {
                event.currentTarget.blur();
                emitOnlineAimSync(true);
              }}
              disabled={controlsDisabled}
            />
            <span className="power-value">{Math.round(powerRatio * 100)}%</span>
            <span
              className="power-pace-tag"
              title="按标准 12ft 斯诺克球台开球线平击顶库的估算库数参考"
            >
              {describePowerPace(powerRatio)}
            </span>
            {isAngleLocked &&
              canActInOnlineTurn &&
              activePhase === "AIMING" &&
              !anyModalOpen && (
              <button type="button" className="unlock-btn" onClick={unlockAim}>
                解锁方向
              </button>
            )}
          </div>

          <CueTipControl
            offset={tipOffset}
            maxTipOffsetRatio={maxTipOffsetRatio}
            disabled={controlsDisabled}
            stunGuide={stunGuide}
            onChange={handleTipOffsetChange}
          />
        </div>
      </footer>

      {isAnyMatch && (
        <MatchSummaryModal
          phase={effectiveMatchPhase}
          match={matchState}
          onlineReady={onlineReadyState}
          onStartNextFrame={handleStartNextMatchFrame}
          onRematch={handleRematchLocalMatch}
          onOpenNewSetup={() => setIsMatchSetupOpen(true)}
          onExitToPractice={handleRequestExitToPractice}
        />
      )}

      {isMatchSetupOpen && (
        <MatchSetupModal
          initialConfig={matchConfig}
          onCancel={() => setIsMatchSetupOpen(false)}
          onStart={handleStartLocalMatch}
        />
      )}

      {isOnlineLobbyOpen && (
        <OnlineLobbyModal
          initialTab={onlineLobbyTab}
          initialRoomCode={onlineLobbyInitialCode}
          connectionState={onlineConnectionState}
          waitingRoom={onlineRoom?.status === "waiting" ? onlineRoom : null}
          lanInviteHosts={lanInviteHosts}
          errorText={onlineErrorText}
          onCreateRoom={handleCreateOnlineRoom}
          onJoinRoom={handleJoinOnlineRoom}
          onCancel={handleCancelOnlineLobby}
        />
      )}

      {confirmDialog !== null && isAnyMatch && (
        <div className="modal-backdrop" role="presentation" onClick={() => setConfirmDialog(null)}>
          <section
            className="match-modal confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-label={
              confirmDialog === "concede"
                ? "确认认输本局"
                : isOnlineMatch
                  ? "确认退出联机房间"
                  : "确认返回单人练球"
            }
            onClick={(event) => event.stopPropagation()}
          >
            <div className="match-modal-header">
              <h2>
                {confirmDialog === "concede"
                  ? "确认认输本局？"
                  : isOnlineMatch
                    ? "退出当前联机房间？"
                    : "返回单人自由练球？"}
              </h2>
            </div>
            <p className="confirm-modal-desc">
              {confirmDialog === "concede"
                ? `确认由 ${matchState.players[matchConcedeActorSeat].name} 主动认输第 ${matchState.frameNumber} 局，立即将本局判给 ${matchState.players[matchConcedeActorSeat === 0 ? 1 : 0].name}？`
                : isOnlineMatch
                  ? "当前联机对局尚未结束，退出房间后将断开连接且无法再凭本次令牌重连，确定退出吗？"
                  : "当前双人对局尚未结束，离开后本场比分与局数将不会保留，确定返回单人练球吗？"}
            </p>
            <div className="match-modal-actions">
              <button
                type="button"
                className="foul-btn primary"
                onClick={() => setConfirmDialog(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="foul-btn danger"
                onClick={
                  confirmDialog === "concede"
                    ? handleConfirmConcede
                    : exitLocalMatchToPractice
                }
              >
                {confirmDialog === "concede" ? "确认认输" : isOnlineMatch ? "确认退出" : "确认返回"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
