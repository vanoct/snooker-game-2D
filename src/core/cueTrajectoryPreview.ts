import { applyCueStrike, isBallMoving, stepPhysicsFixed } from "./physics";
import type { TableGeometry } from "./pockets";
import type {
  BallSnapshot,
  BallState,
  CuePostImpactEndReason,
  CuePostImpactTrail,
  PhysicsConfig,
  PhysicsEvent,
  StrikeInput,
  TableDimensions,
  TrailPoint,
} from "./types";

export interface CuePostImpactTrailOptions {
  readonly maxPreImpactSteps?: number;
  readonly maxPostImpactSteps?: number;
  readonly maxPostImpactDistanceMeters?: number;
  readonly maxPostCushionDistanceMeters?: number;
  readonly maxPostImpactCushions?: number;
  readonly sampleMinDistMeters?: number;
}

const DEFAULT_MAX_PRE_IMPACT_STEPS = 960;
const DEFAULT_MAX_POST_IMPACT_STEPS = 360;
const DEFAULT_MAX_POST_IMPACT_DISTANCE_METERS = 2.4;
const DEFAULT_MAX_POST_CUSHION_DISTANCE_METERS = 1.0;
const DEFAULT_MAX_POST_IMPACT_CUSHIONS = 2;
const DEFAULT_SAMPLE_MIN_DIST_METERS = 0.014;
// Wait 45 fixed steps (~0.375s at 120Hz) before short-circuiting a stopped cue ball,
// balancing nearby cushion/ball kiss-back detection against real-time preview cost.
const CUE_STATIONARY_SETTLE_STEPS = 45;
const POINT_DEDUP_EPSILON_METERS = 1e-4;
const DIST_EPSILON = 1e-12;

function normalizeLimit(raw: number | undefined, fallback: number): number {
  return raw !== undefined && Number.isFinite(raw) ? Math.max(0, raw) : fallback;
}

function normalizePositive(raw: number | undefined, fallback: number): number {
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function computeCuePostImpactTrail(
  balls: readonly BallSnapshot[],
  shot: Pick<StrikeInput, "angleRad" | "power" | "tipOffset">,
  table: TableDimensions,
  geometry: TableGeometry,
  physics: PhysicsConfig,
  options?: CuePostImpactTrailOptions,
): CuePostImpactTrail | null {
  if (
    !Number.isFinite(shot.angleRad) ||
    !Number.isFinite(shot.power) ||
    shot.power <= 0 ||
    !Number.isFinite(physics.fixedStepSeconds) ||
    physics.fixedStepSeconds <= 0
  ) {
    return null;
  }

  const maxPreImpactSteps = normalizeLimit(options?.maxPreImpactSteps, DEFAULT_MAX_PRE_IMPACT_STEPS);
  const maxPostImpactSteps = normalizeLimit(options?.maxPostImpactSteps, DEFAULT_MAX_POST_IMPACT_STEPS);
  const maxPostImpactDistanceMeters = normalizeLimit(
    options?.maxPostImpactDistanceMeters,
    DEFAULT_MAX_POST_IMPACT_DISTANCE_METERS,
  );
  const maxPostCushionDistanceMeters = normalizeLimit(
    options?.maxPostCushionDistanceMeters,
    DEFAULT_MAX_POST_CUSHION_DISTANCE_METERS,
  );
  const maxPostImpactCushions = normalizeLimit(
    options?.maxPostImpactCushions,
    DEFAULT_MAX_POST_IMPACT_CUSHIONS,
  );
  const sampleMinDistMeters = normalizePositive(
    options?.sampleMinDistMeters,
    DEFAULT_SAMPLE_MIN_DIST_METERS,
  );

  const simBalls: BallState[] = [];
  const tickStartPositions = new Map<number, { x: number; y: number }>();
  let simCue: BallState | null = null;

  for (const ball of balls) {
    if (ball.potted) {
      continue;
    }
    const cloned: BallState = {
      ...ball,
      quat: { ...ball.quat },
    };
    simBalls.push(cloned);
    if (cloned.kind === "cue") {
      simCue = cloned;
    } else {
      tickStartPositions.set(cloned.id, { x: cloned.x, y: cloned.y });
    }
  }

  if (!simCue) {
    return null;
  }
  const cueBall = simCue;

  const recordTickStartPositions = (): void => {
    for (const ball of simBalls) {
      if (ball.potted || ball.id === cueBall.id) {
        continue;
      }
      const pos = tickStartPositions.get(ball.id);
      if (pos) {
        pos.x = ball.x;
        pos.y = ball.y;
      }
    }
  };

  const dt = physics.fixedStepSeconds;
  applyCueStrike(cueBall, shot.angleRad, shot.power, shot.tipOffset, table, physics);

  const tickEvents: PhysicsEvent[] = [];
  let impacted = false;
  let firstTargetBallId = -1;
  let impactPoint: TrailPoint = { x: simCue.x, y: simCue.y };
  const points: TrailPoint[] = [];

  let prevX = 0;
  let prevY = 0;
  let totalLengthMeters = 0;
  let postFirstCushionDistance = 0;
  let cushionBounces = 0;
  let hitSecondaryBall = false;
  let cueStationarySteps = 0;
  let endReason: CuePostImpactEndReason | null = null;

  const advanceTo = (
    tx: number,
    ty: number,
    forceSample: boolean,
  ): CuePostImpactEndReason | null => {
    const dx = tx - prevX;
    const dy = ty - prevY;
    const segLen = Math.hypot(dx, dy);
    if (segLen <= DIST_EPSILON) {
      return null;
    }

    const remainingTotal = maxPostImpactDistanceMeters - totalLengthMeters;
    const remainingPostCushion =
      cushionBounces >= 1 ? maxPostCushionDistanceMeters - postFirstCushionDistance : Infinity;
    const allowed = Math.min(remainingTotal, remainingPostCushion);

    if (segLen >= allowed - DIST_EPSILON) {
      const ratio = allowed <= 0 ? 0 : Math.min(1, Math.max(0, allowed / segLen));
      const clampedX = prevX + dx * ratio;
      const clampedY = prevY + dy * ratio;
      const last = points[points.length - 1];
      if (Math.hypot(clampedX - last.x, clampedY - last.y) > POINT_DEDUP_EPSILON_METERS) {
        points.push({ x: clampedX, y: clampedY });
      }
      const clampedLen = segLen * ratio;
      totalLengthMeters += clampedLen;
      if (cushionBounces >= 1) {
        postFirstCushionDistance += clampedLen;
      }
      prevX = clampedX;
      prevY = clampedY;
      return "distance-limit";
    }

    totalLengthMeters += segLen;
    if (cushionBounces >= 1) {
      postFirstCushionDistance += segLen;
    }
    prevX = tx;
    prevY = ty;

    const last = points[points.length - 1];
    const distFromLast = Math.hypot(tx - last.x, ty - last.y);
    if (forceSample ? distFromLast > POINT_DEDUP_EPSILON_METERS : distFromLast >= sampleMinDistMeters) {
      points.push({ x: tx, y: ty });
    }
    return null;
  };

  const processPostImpactEvents = (
    startIndex: number,
  ): { readonly forceSample: boolean; readonly ended: CuePostImpactEndReason | null } => {
    let forceSample = false;
    for (let i = startIndex; i < tickEvents.length; i++) {
      const ev = tickEvents[i];
      if (ev.kind === "cushion" && ev.ballId === cueBall.id) {
        const bounceCenterX = ev.x + ev.nx * table.ballRadius;
        const bounceCenterY = ev.y + ev.ny * table.ballRadius;
        const limitReason = advanceTo(bounceCenterX, bounceCenterY, true);
        if (limitReason !== null) {
          return { forceSample, ended: limitReason };
        }
        if (cushionBounces >= maxPostImpactCushions) {
          return { forceSample, ended: "cushion-limit" };
        }
        cushionBounces += 1;
        forceSample = true;
        if (cushionBounces >= maxPostImpactCushions) {
          return { forceSample, ended: "cushion-limit" };
        }
      } else if (
        ev.kind === "ball_ball" &&
        (ev.ballIdA === cueBall.id || ev.ballIdB === cueBall.id)
      ) {
        hitSecondaryBall = true;
        forceSample = true;
        const otherId = ev.ballIdA === cueBall.id ? ev.ballIdB : ev.ballIdA;
        const otherStart = tickStartPositions.get(otherId);
        if (otherStart) {
          const cornerX = 2 * ev.x - otherStart.x;
          const cornerY = 2 * ev.y - otherStart.y;
          const limitReason = advanceTo(cornerX, cornerY, true);
          if (limitReason !== null) {
            return { forceSample, ended: limitReason };
          }
        }
      } else if (ev.kind === "pot" && ev.ballId === cueBall.id) {
        const limitReason = advanceTo(cueBall.x, cueBall.y, true);
        return { forceSample, ended: limitReason ?? "potted" };
      }
    }
    return { forceSample, ended: null };
  };

  const finishPostImpactStep = (
    stillMoving: boolean,
    forceSample: boolean,
  ): CuePostImpactEndReason | null => {
    const limitReason = advanceTo(cueBall.x, cueBall.y, forceSample);
    if (limitReason !== null) {
      return limitReason;
    }
    if (!stillMoving) {
      return "settled";
    }
    if (!isBallMoving(cueBall, physics)) {
      cueStationarySteps += 1;
      if (cueStationarySteps >= CUE_STATIONARY_SETTLE_STEPS) {
        return "settled";
      }
    } else {
      cueStationarySteps = 0;
    }
    return null;
  };

  // Pre-impact phase
  for (let step = 0; step < maxPreImpactSteps; step++) {
    recordTickStartPositions();
    tickEvents.length = 0;
    const stillMoving = stepPhysicsFixed(simBalls, dt, table, geometry, physics, tickEvents);

    let impactEventIndex = -1;
    for (let i = 0; i < tickEvents.length; i++) {
      const ev = tickEvents[i];
      if (ev.kind === "ball_ball" && (ev.ballIdA === cueBall.id || ev.ballIdB === cueBall.id)) {
        impacted = true;
        firstTargetBallId = ev.ballIdA === cueBall.id ? ev.ballIdB : ev.ballIdA;
        const targetStart = tickStartPositions.get(firstTargetBallId);
        impactPoint = targetStart
          ? { x: 2 * ev.x - targetStart.x, y: 2 * ev.y - targetStart.y }
          : { x: cueBall.x, y: cueBall.y };
        points.push(impactPoint);
        prevX = impactPoint.x;
        prevY = impactPoint.y;
        impactEventIndex = i;
        break;
      }
      if (ev.kind === "cushion" && ev.ballId === cueBall.id) {
        return null;
      }
      if (ev.kind === "pot" && ev.ballId === cueBall.id) {
        return null;
      }
    }

    if (impacted) {
      const { forceSample, ended } = processPostImpactEvents(impactEventIndex + 1);
      endReason = ended ?? finishPostImpactStep(stillMoving, forceSample);
      break;
    }

    if (!stillMoving || !isBallMoving(cueBall, physics)) {
      return null;
    }
  }

  if (!impacted) {
    return null;
  }

  // Post-impact phase
  for (let step = 0; endReason === null && step < maxPostImpactSteps; step++) {
    recordTickStartPositions();
    tickEvents.length = 0;
    const stillMoving = stepPhysicsFixed(simBalls, dt, table, geometry, physics, tickEvents);
    const { forceSample, ended } = processPostImpactEvents(0);
    endReason = ended ?? finishPostImpactStep(stillMoving, forceSample);
  }

  const finalEndReason: CuePostImpactEndReason =
    endReason ?? (isBallMoving(cueBall, physics) ? "step-limit" : "settled");

  const lastPt = points[points.length - 1];
  if (Math.hypot(prevX - lastPt.x, prevY - lastPt.y) > POINT_DEDUP_EPSILON_METERS) {
    points.push({ x: prevX, y: prevY });
  }

  return {
    firstTargetBallId,
    impactPoint,
    points,
    totalLengthMeters,
    cushionBounces,
    hitSecondaryBall,
    endReason: finalEndReason,
  };
}
