import { applyCueStrike, stepPhysicsFixed } from "../core/physics";
import { buildTableGeometry, type TableGeometry } from "../core/pockets";
import type {
  BallState,
  MatchSnapshot,
  PhysicsEvent,
  StrikeInput,
} from "../core/types";
import type { OpponentPreviewMessage, RoomStatePayload } from "../shared/protocol";

export interface OnlineReplayStepResult {
  readonly snapshot: MatchSnapshot;
  readonly events: readonly PhysicsEvent[];
  readonly finished: boolean;
  readonly settledRoom: RoomStatePayload | null;
  readonly opponentPreview?: OpponentPreviewMessage;
}

export type ReplayRoomUpdateAction = "deferred" | "abort-and-apply" | "ignore-stale";

export interface OnlineShotReplayer {
  isActive(): boolean;
  getShotSeq(): number;
  start(shotSeq: number, preShotSnapshot: MatchSnapshot, shot: StrikeInput): PhysicsEvent | null;
  setSettledRoom(shotSeq: number, room: RoomStatePayload): void;
  reconcileRoomUpdate(room: RoomStatePayload): ReplayRoomUpdateAction;
  deferOpponentPreview(preview: OpponentPreviewMessage): boolean;
  step(dtSeconds: number, timeScale?: number): OnlineReplayStepResult | null;
  clear(): void;
}

/**
 * Deterministic local 60fps visual physics replayer for online matches.
 * Plays exact collision motion and Web Audio events immediately on `shot_started`,
 * then reconciles seamlessly onto the latest authoritative room state when motion settles.
 */
export function createOnlineShotReplayer(): OnlineShotReplayer {
  let active = false;
  let currentShotSeq = 0;
  let baseSnapshot: MatchSnapshot | null = null;
  let balls: BallState[] = [];
  let geometry: TableGeometry | null = null;
  let timeAccumulator = 0;
  let pendingSettledRoom: RoomStatePayload | null = null;
  let hasPostShotRoomUpdate = false;
  let pendingOpponentPreview: OpponentPreviewMessage | undefined;
  let pendingInitialEvents: PhysicsEvent[] = [];

  const resetAll = () => {
    active = false;
    currentShotSeq = 0;
    baseSnapshot = null;
    balls = [];
    geometry = null;
    timeAccumulator = 0;
    pendingSettledRoom = null;
    hasPostShotRoomUpdate = false;
    pendingOpponentPreview = undefined;
    pendingInitialEvents = [];
  };

  return {
    isActive(): boolean {
      return active;
    },
    getShotSeq(): number {
      return currentShotSeq;
    },
    start(shotSeq: number, preShotSnapshot: MatchSnapshot, shot: StrikeInput): PhysicsEvent | null {
      baseSnapshot = preShotSnapshot;
      currentShotSeq = shotSeq;
      geometry = buildTableGeometry(preShotSnapshot.table);
      balls = preShotSnapshot.balls.map((b) => ({
        ...b,
        quat: { ...b.quat },
      }));
      timeAccumulator = 0;
      pendingSettledRoom = null;
      hasPostShotRoomUpdate = false;
      pendingOpponentPreview = undefined;

      const cue = balls.find((b) => b.kind === "cue" && !b.potted);
      if (!cue) {
        resetAll();
        return null;
      }

      const strikeEvent = applyCueStrike(
        cue,
        shot.angleRad,
        shot.power,
        shot.tipOffset,
        preShotSnapshot.table,
        preShotSnapshot.physics,
      );
      active = true;
      pendingInitialEvents = [strikeEvent];
      return strikeEvent;
    },
    setSettledRoom(shotSeq: number, room: RoomStatePayload): void {
      if (!active || shotSeq !== currentShotSeq) {
        return;
      }
      // Do not allow an older shot_settled to overwrite a newer post-shot room_updated
      if (!hasPostShotRoomUpdate) {
        pendingSettledRoom = room;
      }
    },
    reconcileRoomUpdate(room: RoomStatePayload): ReplayRoomUpdateAction {
      if (!active) {
        return "abort-and-apply";
      }
      if (room.shotSeq < currentShotSeq) {
        return "ignore-stale";
      }
      if (room.shotSeq > currentShotSeq) {
        resetAll();
        return "abort-and-apply";
      }

      const nextSnap = room.snapshot;
      const frameChanged =
        Boolean(nextSnap && baseSnapshot) &&
        nextSnap!.match.frameNumber !== baseSnapshot!.match.frameNumber;
      const concededNow =
        nextSnap?.match.lastFrameSummary?.reason === "conceded" &&
        baseSnapshot?.match.lastFrameSummary?.reason !== "conceded";

      if (frameChanged || concededNow || room.status === "waiting") {
        resetAll();
        return "abort-and-apply";
      }

      // Same shotSeq (e.g. opponent fast-forwarded & made a foul decision, placed cue ball, or reconnected):
      // update the deferred authoritative target so replay finishes cleanly onto the latest server state.
      pendingSettledRoom = room;
      hasPostShotRoomUpdate = true;
      return "deferred";
    },
    deferOpponentPreview(preview: OpponentPreviewMessage): boolean {
      if (!active) {
        return false;
      }
      pendingOpponentPreview = preview;
      return true;
    },
    step(dtSeconds: number, timeScale = 1): OnlineReplayStepResult | null {
      if (!active || !baseSnapshot || !geometry) {
        return null;
      }

      const safeScale = Number.isFinite(timeScale) && timeScale > 0 ? timeScale : 1;
      const stepEvents: PhysicsEvent[] = pendingInitialEvents;
      pendingInitialEvents = [];

      let stillMoving = true;
      if (Number.isFinite(dtSeconds) && dtSeconds > 0) {
        timeAccumulator += dtSeconds * safeScale;
        const fixedDt = baseSnapshot.physics.fixedStepSeconds;
        while (stillMoving && timeAccumulator + 1e-12 >= fixedDt) {
          timeAccumulator = Math.max(0, timeAccumulator - fixedDt);
          stillMoving = stepPhysicsFixed(
            balls,
            fixedDt,
            baseSnapshot.table,
            geometry,
            baseSnapshot.physics,
            stepEvents,
          );
        }
      }

      const visualSnapshot: MatchSnapshot = {
        ...baseSnapshot,
        phase: "SIMULATING",
        balls: balls.map((b) => ({ ...b, quat: { ...b.quat } })),
        recentEvents: stepEvents,
        lastShotTrail: [],
      };

      if (!stillMoving) {
        const settled = pendingSettledRoom;
        const opponentPreview = pendingOpponentPreview;
        resetAll();
        return {
          snapshot: visualSnapshot,
          events: stepEvents,
          finished: true,
          settledRoom: settled,
          opponentPreview,
        };
      }

      return {
        snapshot: visualSnapshot,
        events: stepEvents,
        finished: false,
        settledRoom: null,
      };
    },
    clear(): void {
      resetAll();
    },
  };
}
