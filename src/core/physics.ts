import type { BallState, PhysicsConfig, TableDimensions } from "./types";

const EPSILON = 1e-12;

type CushionSide = "left" | "right" | "top" | "bottom";

type CollisionEvent =
  | {
      readonly kind: "cushion";
      readonly time: number;
      readonly ballIndex: number;
      readonly side: CushionSide;
    }
  | {
      readonly kind: "ball";
      readonly time: number;
      readonly indexA: number;
      readonly indexB: number;
    };

export function isBallMoving(ball: BallState, physics: PhysicsConfig): boolean {
  const linearSpeed = Math.hypot(ball.vx, ball.vy);
  const angularSpeed = Math.hypot(ball.omegaX, ball.omegaY, ball.omegaZ);
  return (
    linearSpeed >= physics.linearSettleSpeed ||
    angularSpeed >= physics.angularSettleSpeed
  );
}

export function applySmoothSettle(ball: BallState, physics: PhysicsConfig): void {
  if (!isBallMoving(ball, physics)) {
    ball.vx = 0;
    ball.vy = 0;
    ball.omegaX = 0;
    ball.omegaY = 0;
    ball.omegaZ = 0;
  }
}

function syncRollingOmega(ball: BallState, radius: number): void {
  ball.omegaX = -ball.vy / radius;
  ball.omegaY = ball.vx / radius;
}

function applyRollingFriction(
  balls: BallState[],
  dt: number,
  table: TableDimensions,
  physics: PhysicsConfig,
): void {
  const decel = physics.rollingResistance * physics.gravity;
  if (decel <= 0 || dt <= 0) {
    return;
  }

  for (const ball of balls) {
    const speed = Math.hypot(ball.vx, ball.vy);
    if (speed <= 0) {
      continue;
    }
    const nextSpeed = Math.max(0, speed - decel * dt);
    const scale = nextSpeed / speed;
    ball.vx *= scale;
    ball.vy *= scale;
    syncRollingOmega(ball, table.ballRadius);
  }
}

function advanceLinearPositions(balls: BallState[], dt: number): void {
  if (dt <= 0) {
    return;
  }
  for (const ball of balls) {
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
  }
}

function findEarliestCollision(
  balls: BallState[],
  maxTime: number,
  table: TableDimensions,
): CollisionEvent | null {
  const r = table.ballRadius;
  const minX = r;
  const maxX = table.width - r;
  const minY = r;
  const maxY = table.height - r;
  const diameter = 2 * r;
  const diameterSq = diameter * diameter;

  let earliest: CollisionEvent | null = null;
  let bestTime = maxTime;

  const consider = (candidate: CollisionEvent): void => {
    if (candidate.time < -EPSILON || candidate.time > bestTime + EPSILON) {
      return;
    }
    if (earliest === null || candidate.time < bestTime - EPSILON) {
      earliest = candidate;
      bestTime = Math.max(0, candidate.time);
    }
  };

  // 1. Ball vs straight cushions
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.vx < -EPSILON) {
      const t = b.x <= minX ? 0 : (minX - b.x) / b.vx;
      consider({ kind: "cushion", time: t, ballIndex: i, side: "left" });
    } else if (b.vx > EPSILON) {
      const t = b.x >= maxX ? 0 : (maxX - b.x) / b.vx;
      consider({ kind: "cushion", time: t, ballIndex: i, side: "right" });
    }

    if (b.vy < -EPSILON) {
      const t = b.y <= minY ? 0 : (minY - b.y) / b.vy;
      consider({ kind: "cushion", time: t, ballIndex: i, side: "top" });
    } else if (b.vy > EPSILON) {
      const t = b.y >= maxY ? 0 : (maxY - b.y) / b.vy;
      consider({ kind: "cushion", time: t, ballIndex: i, side: "bottom" });
    }
  }

  // 2. Ball vs Ball exact quadratic TOI
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      const dvx = b.vx - a.vx;
      const dvy = b.vy - a.vy;
      const aQuad = dvx * dvx + dvy * dvy;
      if (aQuad <= EPSILON) {
        continue;
      }

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const bHalf = dx * dvx + dy * dvy;
      // Only approaching balls can collide
      if (bHalf >= -EPSILON) {
        continue;
      }

      const cQuad = dx * dx + dy * dy - diameterSq;
      if (cQuad <= 0) {
        consider({ kind: "ball", time: 0, indexA: i, indexB: j });
        continue;
      }

      const disc = bHalf * bHalf - aQuad * cQuad;
      if (disc < 0) {
        continue;
      }

      const t = (-bHalf - Math.sqrt(disc)) / aQuad;
      if (t >= 0 && t <= bestTime) {
        consider({ kind: "ball", time: t, indexA: i, indexB: j });
      }
    }
  }

  return earliest;
}

function resolveCollision(
  balls: BallState[],
  event: CollisionEvent,
  table: TableDimensions,
  physics: PhysicsConfig,
): void {
  const r = table.ballRadius;

  if (event.kind === "cushion") {
    const ball = balls[event.ballIndex];
    const e = physics.cushionRestitution;
    switch (event.side) {
      case "left":
        ball.x = r;
        if (ball.vx < 0) ball.vx = -ball.vx * e;
        break;
      case "right":
        ball.x = table.width - r;
        if (ball.vx > 0) ball.vx = -ball.vx * e;
        break;
      case "top":
        ball.y = r;
        if (ball.vy < 0) ball.vy = -ball.vy * e;
        break;
      case "bottom":
        ball.y = table.height - r;
        if (ball.vy > 0) ball.vy = -ball.vy * e;
        break;
    }
    syncRollingOmega(ball, r);
    return;
  }

  const a = balls[event.indexA];
  const b = balls[event.indexB];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);

  const nx = dist > EPSILON ? dx / dist : 1;
  const ny = dist > EPSILON ? dy / dist : 0;

  const diameter = 2 * r;
  if (dist < diameter) {
    const overlap = (diameter - dist) * 0.5;
    a.x -= nx * overlap;
    a.y -= ny * overlap;
    b.x += nx * overlap;
    b.y += ny * overlap;
  }

  const relVn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (relVn < 0) {
    const impulse = -((1 + physics.ballBallRestitution) * relVn) * 0.5;
    a.vx -= impulse * nx;
    a.vy -= impulse * ny;
    b.vx += impulse * nx;
    b.vy += impulse * ny;
    syncRollingOmega(a, r);
    syncRollingOmega(b, r);
  }
}

function enforceBoundsAndSeparation(
  balls: BallState[],
  table: TableDimensions,
): void {
  const r = table.ballRadius;
  const minX = r;
  const maxX = table.width - r;
  const minY = r;
  const maxY = table.height - r;
  const diameter = 2 * r;

  for (const ball of balls) {
    if (ball.x < minX) ball.x = minX;
    if (ball.x > maxX) ball.x = maxX;
    if (ball.y < minY) ball.y = minY;
    if (ball.y > maxY) ball.y = maxY;
  }

  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < diameter - 1e-9) {
        const nx = dist > EPSILON ? dx / dist : 1;
        const ny = dist > EPSILON ? dy / dist : 0;
        const push = (diameter - dist) * 0.5;
        a.x = Math.min(maxX, Math.max(minX, a.x - nx * push));
        a.y = Math.min(maxY, Math.max(minY, a.y - ny * push));
        b.x = Math.min(maxX, Math.max(minX, b.x + nx * push));
        b.y = Math.min(maxY, Math.max(minY, b.y + ny * push));
      }
    }
  }
}

export function stepPhysicsFixed(
  balls: BallState[],
  dt: number,
  table: TableDimensions,
  physics: PhysicsConfig,
): boolean {
  // Strang operator splitting: half-step friction -> exact linear TOI event sweep -> half-step friction
  applyRollingFriction(balls, dt * 0.5, table, physics);

  let remaining = dt;
  let iterations = 0;

  while (remaining > EPSILON && iterations < physics.maxCollisionIterationsPerStep) {
    const event = findEarliestCollision(balls, remaining, table);
    if (event === null) {
      advanceLinearPositions(balls, remaining);
      remaining = 0;
      break;
    }

    const advanceTime = Math.max(0, Math.min(remaining, event.time));
    advanceLinearPositions(balls, advanceTime);
    resolveCollision(balls, event, table, physics);
    remaining -= advanceTime;
    iterations += 1;
  }

  if (remaining > EPSILON) {
    advanceLinearPositions(balls, remaining);
  }

  applyRollingFriction(balls, dt * 0.5, table, physics);
  enforceBoundsAndSeparation(balls, table);

  for (const ball of balls) {
    applySmoothSettle(ball, physics);
  }

  return balls.some((ball) => isBallMoving(ball, physics));
}
