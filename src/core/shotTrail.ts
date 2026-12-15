import type { BallKind, BallShotTrail, BallState, PhysicsEvent, TrailPoint } from "./types";

const TRAIL_SAMPLE_MIN_DIST_METERS = 0.015;
const TRAIL_MIN_TOTAL_LENGTH_METERS = 0.01;

interface MutableBallTrail {
  readonly ballId: number;
  readonly ballKind: BallKind;
  readonly points: TrailPoint[];
  totalLength: number;
  finished: boolean;
}

export interface ShotTrailRecorder {
  start(balls: readonly BallState[]): void;
  sample(balls: readonly BallState[], tickEvents: readonly PhysicsEvent[]): void;
  commit(balls: readonly BallState[]): BallShotTrail[];
  clear(): void;
}

export function createShotTrailRecorder(): ShotTrailRecorder {
  let activeTrails: Map<number, MutableBallTrail> = new Map();

  return {
    start(balls: readonly BallState[]): void {
      activeTrails = new Map();
      for (const ball of balls) {
        if (ball.potted) {
          continue;
        }
        activeTrails.set(ball.id, {
          ballId: ball.id,
          ballKind: ball.kind,
          points: [{ x: ball.x, y: ball.y }],
          totalLength: 0,
          finished: false,
        });
      }
    },
    sample(balls: readonly BallState[], tickEvents: readonly PhysicsEvent[]): void {
      if (activeTrails.size === 0) {
        return;
      }
      const forceBallIds = new Set<number>();
      const pottedBallIds = new Set<number>();
      for (const ev of tickEvents) {
        if (ev.kind === "ball_ball") {
          forceBallIds.add(ev.ballIdA);
          forceBallIds.add(ev.ballIdB);
        } else if (ev.kind === "cushion") {
          forceBallIds.add(ev.ballId);
        } else if (ev.kind === "pot") {
          forceBallIds.add(ev.ballId);
          pottedBallIds.add(ev.ballId);
        }
      }

      for (const ball of balls) {
        const trail = activeTrails.get(ball.id);
        if (!trail || trail.finished) {
          continue;
        }
        const lastPt = trail.points[trail.points.length - 1];
        const segLen = Math.hypot(ball.x - lastPt.x, ball.y - lastPt.y);
        const isForced = forceBallIds.has(ball.id);
        if (segLen >= TRAIL_SAMPLE_MIN_DIST_METERS || (isForced && segLen > 1e-4)) {
          trail.points.push({ x: ball.x, y: ball.y });
          trail.totalLength += segLen;
        }
        if (pottedBallIds.has(ball.id) || ball.potted) {
          trail.finished = true;
        }
      }
    },
    commit(balls: readonly BallState[]): BallShotTrail[] {
      const finalized: BallShotTrail[] = [];
      for (const ball of balls) {
        const trail = activeTrails.get(ball.id);
        if (!trail) {
          continue;
        }
        if (!trail.finished) {
          const lastPt = trail.points[trail.points.length - 1];
          const segLen = Math.hypot(ball.x - lastPt.x, ball.y - lastPt.y);
          if (segLen > 1e-4) {
            trail.points.push({ x: ball.x, y: ball.y });
            trail.totalLength += segLen;
          }
        }
        if (trail.points.length >= 2 && trail.totalLength >= TRAIL_MIN_TOTAL_LENGTH_METERS) {
          finalized.push({
            ballId: trail.ballId,
            ballKind: trail.ballKind,
            points: trail.points,
          });
        }
      }
      activeTrails = new Map();
      return finalized;
    },
    clear(): void {
      activeTrails = new Map();
    },
  };
}
