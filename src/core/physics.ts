import type { CushionSegment, PocketDropZone, PocketJaw, TableGeometry } from "./pockets";
import { integrateQuat } from "./quat";
import type {
  BallState,
  CueTipOffset,
  PhysicsConfig,
  PhysicsEvent,
  TableDimensions,
} from "./types";

const EPSILON = 1e-12;
const SLIP_EPSILON = 1e-4;

type CollisionEvent =
  | {
      readonly kind: "pot";
      readonly time: number;
      readonly ballIndex: number;
      readonly pocket: PocketDropZone;
    }
  | {
      readonly kind: "segment";
      readonly time: number;
      readonly ballIndex: number;
      readonly segment: CushionSegment;
    }
  | {
      readonly kind: "jaw";
      readonly time: number;
      readonly ballIndex: number;
      readonly jaw: PocketJaw;
    }
  | {
      readonly kind: "ball";
      readonly time: number;
      readonly indexA: number;
      readonly indexB: number;
    };

export function clampCueTipOffset(offset?: CueTipOffset): CueTipOffset {
  if (!offset) {
    return { x: 0, y: 0 };
  }
  const rawX = Number.isFinite(offset.x) ? offset.x : 0;
  const rawY = Number.isFinite(offset.y) ? offset.y : 0;
  const mag = Math.hypot(rawX, rawY);
  if (mag <= 1) {
    return { x: rawX, y: rawY };
  }
  return { x: rawX / mag, y: rawY / mag };
}

export function computeCueStrikeSpeed(power: number, physics: PhysicsConfig): number {
  const clampedPower = Math.min(1, Math.max(0, power));
  const curvedPower = Math.pow(clampedPower, physics.powerCurveExponent);
  return physics.minCueSpeed + (physics.maxCueSpeed - physics.minCueSpeed) * curvedPower;
}

export function applyCueStrike(
  cueBall: BallState,
  angleRad: number,
  power: number,
  rawTipOffset: CueTipOffset | undefined,
  table: TableDimensions,
  physics: PhysicsConfig,
): PhysicsEvent {
  const speed = computeCueStrikeSpeed(power, physics);
  const tip = clampCueTipOffset(rawTipOffset);

  const dirX = Math.cos(angleRad);
  const dirY = Math.sin(angleRad);
  const r = table.ballRadius;
  const maxOffsetMeters = r * physics.maxTipOffsetRatio;
  const a = tip.x * maxOffsetMeters; // right (+) / left (-)
  const b = tip.y * maxOffsetMeters; // top/follow (+) / bottom/screw (-)

  cueBall.vx = dirX * speed;
  cueBall.vy = dirY * speed;

  // Rigid-body cue-tip impulse for flat cue (elevation = 0):
  // Pure roll along (dirX, dirY) in right-handed (+x right, +y down, +z into table) frame
  // has omega_roll = (+dirY, -dirX) * (speed / r).
  const rollSpinMag = (2.5 * b * speed) / (r * r);
  cueBall.omegaX = dirY * rollSpinMag;
  cueBall.omegaY = -dirX * rollSpinMag;

  // Striking right side (+a) produces counter-clockwise spin viewed from above (omegaZ < 0 in +z-down frame)
  cueBall.omegaZ = -(2.5 * a * speed) / (r * r);

  return {
    kind: "cue_strike",
    speed,
    tipOffset: tip,
  };
}

export function isBallMoving(ball: BallState, physics: PhysicsConfig): boolean {
  if (ball.potted) {
    return false;
  }
  const linearSpeed = Math.hypot(ball.vx, ball.vy);
  const angularSpeed = Math.hypot(ball.omegaX, ball.omegaY, ball.omegaZ);
  return (
    linearSpeed >= physics.linearSettleSpeed ||
    angularSpeed >= physics.angularSettleSpeed
  );
}

export function applySmoothSettle(ball: BallState, physics: PhysicsConfig): void {
  if (!ball.potted && !isBallMoving(ball, physics)) {
    ball.vx = 0;
    ball.vy = 0;
    ball.omegaX = 0;
    ball.omegaY = 0;
    ball.omegaZ = 0;
  }
}

function potBall(ball: BallState, pocket: PocketDropZone, events: PhysicsEvent[]): void {
  const speed = Math.hypot(ball.vx, ball.vy);
  ball.potted = true;
  ball.vx = 0;
  ball.vy = 0;
  ball.omegaX = 0;
  ball.omegaY = 0;
  ball.omegaZ = 0;
  events.push({
    kind: "pot",
    ballId: ball.id,
    pocketId: pocket.id,
    speed,
  });
}

function applyPocketFallSlope(
  ball: BallState,
  dt: number,
  geometry: TableGeometry,
  physics: PhysicsConfig,
): void {
  if (ball.potted || dt <= 0 || physics.pocketFallAcceleration <= 0) {
    return;
  }

  for (const pocket of geometry.pockets) {
    const dx = pocket.x - ball.x;
    const dy = pocket.y - ball.y;
    const dist = Math.hypot(dx, dy);
    const pullLimit = pocket.dropRadius + physics.pocketFallPullMargin;
    if (dist > EPSILON && dist < pullLimit) {
      // Chamfered slate fall slope inside pocket mouth gently pulls slow balls into the drop zone,
      // while fast off-angle jaw rebounds retain enough momentum to rattle back out onto the cloth.
      const proximity = 1 - Math.max(0, dist - pocket.dropRadius) / physics.pocketFallPullMargin;
      const accel = physics.pocketFallAcceleration * Math.min(1, Math.max(0, proximity));
      ball.vx += (dx / dist) * accel * dt;
      ball.vy += (dy / dist) * accel * dt;
      break;
    }
  }
}

function applyClothDynamicsToBall(
  ball: BallState,
  dt: number,
  table: TableDimensions,
  geometry: TableGeometry,
  physics: PhysicsConfig,
): void {
  if (ball.potted || dt <= 0) {
    return;
  }

  const r = table.ballRadius;
  const g = physics.gravity;

  // Bottom contact point relative slip velocity in (+x right, +y down, +z into table) frame:
  // u = v + omega x (0, 0, +r) = (vx + r*omegaY, vy - r*omegaX)
  const ux = ball.vx + r * ball.omegaY;
  const uy = ball.vy - r * ball.omegaX;
  const uMag = Math.hypot(ux, uy);

  let remainingRollDt = dt;

  if (uMag > SLIP_EPSILON) {
    const muS = physics.slidingFriction;
    const tToRoll = (2 * uMag) / (7 * muS * g);
    const slideDt = Math.min(dt, tToRoll);
    const uHatX = ux / uMag;
    const uHatY = uy / uMag;

    ball.vx -= muS * g * uHatX * slideDt;
    ball.vy -= muS * g * uHatY * slideDt;

    const alpha = (2.5 * muS * g) / r;
    ball.omegaX += alpha * uHatY * slideDt;
    ball.omegaY -= alpha * uHatX * slideDt;

    remainingRollDt = dt - slideDt;
    if (remainingRollDt > EPSILON) {
      ball.omegaX = ball.vy / r;
      ball.omegaY = -ball.vx / r;
    }
  }

  if (remainingRollDt > EPSILON) {
    const speed = Math.hypot(ball.vx, ball.vy);
    if (speed > 0) {
      const decel = physics.rollingResistance * g;
      const nextSpeed = Math.max(0, speed - decel * remainingRollDt);
      const scale = nextSpeed / speed;
      ball.vx *= scale;
      ball.vy *= scale;
    }
    ball.omegaX = ball.vy / r;
    ball.omegaY = -ball.vx / r;
  }

  // Independent horizontal side-spin (omegaZ) decay
  if (Math.abs(ball.omegaZ) > 0) {
    const spinDecel = (2.5 * physics.spinFriction * g) / r;
    const deltaSpin = spinDecel * dt;
    if (Math.abs(ball.omegaZ) <= deltaSpin) {
      ball.omegaZ = 0;
    } else {
      ball.omegaZ -= Math.sign(ball.omegaZ) * deltaSpin;
    }
  }

  applyPocketFallSlope(ball, dt, geometry, physics);
}

function advanceLinearAndQuat(balls: BallState[], dt: number): void {
  if (dt <= 0) {
    return;
  }
  for (const ball of balls) {
    if (ball.potted) {
      continue;
    }
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    ball.quat = integrateQuat(ball.quat, ball.omegaX, ball.omegaY, ball.omegaZ, dt);
  }
}

export function solveMovingPointToCircleTOI(
  dx: number,
  dy: number,
  vx: number,
  vy: number,
  targetRadius: number,
  maxTime: number,
): number | null {
  const aQuad = vx * vx + vy * vy;
  if (aQuad <= EPSILON) {
    return null;
  }

  const bHalf = dx * vx + dy * vy;
  if (bHalf >= -EPSILON) {
    return null;
  }

  const cQuad = dx * dx + dy * dy - targetRadius * targetRadius;
  if (cQuad <= 0) {
    return 0;
  }

  const disc = bHalf * bHalf - aQuad * cQuad;
  if (disc < 0) {
    return null;
  }

  const t = (-bHalf - Math.sqrt(disc)) / aQuad;
  if (t >= 0 && t <= maxTime) {
    return t;
  }
  return null;
}

export function solveMovingPointToSegmentTOI(
  x: number,
  y: number,
  vx: number,
  vy: number,
  seg: CushionSegment,
  ballRadius: number,
  maxTime: number,
): number | null {
  const vn = vx * seg.nx + vy * seg.ny;
  if (vn >= -EPSILON) {
    return null;
  }

  const signedDist = (x - seg.ax) * seg.nx + (y - seg.ay) * seg.ny;
  const clearance = signedDist - ballRadius;
  let tSeg: number;
  if (clearance <= 0) {
    if (signedDist < -ballRadius) {
      return null;
    }
    tSeg = 0;
  } else {
    tSeg = clearance / -vn;
    if (tSeg > maxTime) {
      return null;
    }
  }

  const hitX = x + vx * tSeg;
  const hitY = y + vy * tSeg;
  const segDx = seg.bx - seg.ax;
  const segDy = seg.by - seg.ay;
  const segLenSq = segDx * segDx + segDy * segDy;
  const proj = ((hitX - seg.ax) * segDx + (hitY - seg.ay) * segDy) / segLenSq;
  if (proj >= -1e-6 && proj <= 1 + 1e-6) {
    return tSeg;
  }
  return null;
}

function findEarliestCollision(
  balls: BallState[],
  maxTime: number,
  table: TableDimensions,
  geometry: TableGeometry,
): CollisionEvent | null {
  const r = table.ballRadius;
  const diameter = 2 * r;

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

  for (let i = 0; i < balls.length; i++) {
    const ball = balls[i];
    if (ball.potted) {
      continue;
    }

    // 1. Pocket drop trigger check
    for (const pocket of geometry.pockets) {
      const dx = ball.x - pocket.x;
      const dy = ball.y - pocket.y;
      if (dx * dx + dy * dy <= pocket.dropRadius * pocket.dropRadius) {
        consider({ kind: "pot", time: 0, ballIndex: i, pocket });
        continue;
      }
      const tPot = solveMovingPointToCircleTOI(
        dx,
        dy,
        ball.vx,
        ball.vy,
        pocket.dropRadius,
        bestTime,
      );
      if (tPot !== null) {
        consider({ kind: "pot", time: tPot, ballIndex: i, pocket });
      }
    }

    // 2. Ball vs 6 straight cushion segments
    for (const seg of geometry.segments) {
      const tSeg = solveMovingPointToSegmentTOI(ball.x, ball.y, ball.vx, ball.vy, seg, r, bestTime);
      if (tSeg !== null) {
        consider({ kind: "segment", time: tSeg, ballIndex: i, segment: seg });
      }
    }

    // 3. Ball vs 12 circular pocket jaws
    for (const jaw of geometry.jaws) {
      const tJaw = solveMovingPointToCircleTOI(
        ball.x - jaw.x,
        ball.y - jaw.y,
        ball.vx,
        ball.vy,
        r + jaw.radius,
        bestTime,
      );
      if (tJaw !== null) {
        consider({ kind: "jaw", time: tJaw, ballIndex: i, jaw });
      }
    }
  }

  // 4. Ball vs Ball exact quadratic TOI
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.potted) {
      continue;
    }
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (b.potted) {
        continue;
      }
      const tBall = solveMovingPointToCircleTOI(
        b.x - a.x,
        b.y - a.y,
        b.vx - a.vx,
        b.vy - a.vy,
        diameter,
        bestTime,
      );
      if (tBall !== null) {
        consider({ kind: "ball", time: tBall, indexA: i, indexB: j });
      }
    }
  }

  return earliest;
}

function resolveBoundaryBounce(
  ball: BallState,
  nx: number,
  ny: number,
  isJaw: boolean,
  table: TableDimensions,
  physics: PhysicsConfig,
  events: PhysicsEvent[],
): void {
  const vn = ball.vx * nx + ball.vy * ny;
  if (vn >= 0) {
    return;
  }

  const r = table.ballRadius;
  // Tangent unit vector 90 deg clockwise from inward normal in (+x right, +y down) frame: n x t = +k
  const tx = -ny;
  const ty = nx;

  const impactSpeed = -vn;
  const e = Math.max(
    physics.minCushionRestitution,
    physics.cushionRestitution - physics.cushionSpeedLoss * impactSpeed,
  );

  const jn = (1 + e) * impactSpeed;

  // Plain rail tangential drag on glancing contact (small on Strachan baize cushions)
  const vt = ball.vx * tx + ball.vy * ty;
  const maxDrag = physics.cushionTangentialDrag * jn * 1.5;
  const jtDrag = Math.max(-maxDrag, Math.min(maxDrag, -physics.cushionTangentialDrag * vt));

  // Side-spin (omegaZ) cushion grip: contact velocity along t from spin is -r * omegaZ,
  // so cushion grip applies impulse opposing it (+r * omegaZ along t).
  const maxSpinJt = physics.cushionFriction * jn;
  const jtSpin = Math.max(-maxSpinJt, Math.min(maxSpinJt, (2 / 7) * (r * ball.omegaZ)));

  const prevVx = ball.vx;
  const prevVy = ball.vy;
  const jt = jtDrag + jtSpin;
  ball.vx += jn * nx + jt * tx;
  ball.vy += jn * ny + jt * ty;
  ball.omegaZ -= (2.5 * jtSpin) / r;

  // Cushion nose (~1.3-1.4 R above slate) plus vertical cushion friction realigns the
  // ball's rolling spin with its post-bounce velocity while damping any pre-impact excess
  // top/backspin, preventing both artificial reverse-spin braking and runaway overspin.
  const excessOmegaX = ball.omegaX - prevVy / r;
  const excessOmegaY = ball.omegaY + prevVx / r;
  const retainedExcess = Math.max(0, 1 - physics.cushionNoseTorqueFactor);
  ball.omegaX = ball.vy / r + excessOmegaX * retainedExcess;
  ball.omegaY = -ball.vx / r + excessOmegaY * retainedExcess;

  events.push({
    kind: "cushion",
    ballId: ball.id,
    impulse: table.ballMass * jn,
    isJaw,
    x: ball.x - nx * r,
    y: ball.y - ny * r,
    nx,
    ny,
  });
}

function separatePairIfOverlapping(
  a: BallState,
  b: BallState,
  table: TableDimensions,
): { readonly nx: number; readonly ny: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  const nx = dist > EPSILON ? dx / dist : 1;
  const ny = dist > EPSILON ? dy / dist : 0;

  const diameter = 2 * table.ballRadius;
  if (dist < diameter - 1e-9) {
    const push = (diameter - dist) * 0.5;
    a.x -= nx * push;
    a.y -= ny * push;
    b.x += nx * push;
    b.y += ny * push;
  }

  return { nx, ny };
}

function projectBallOutOfSegment(ball: BallState, seg: CushionSegment, radius: number): void {
  const segDx = seg.bx - seg.ax;
  const segDy = seg.by - seg.ay;
  const segLenSq = segDx * segDx + segDy * segDy;
  const proj = ((ball.x - seg.ax) * segDx + (ball.y - seg.ay) * segDy) / segLenSq;
  if (proj >= 0 && proj <= 1) {
    const signedDist = (ball.x - seg.ax) * seg.nx + (ball.y - seg.ay) * seg.ny;
    if (signedDist < radius - 1e-9 && signedDist > -radius) {
      ball.x += seg.nx * (radius - signedDist);
      ball.y += seg.ny * (radius - signedDist);
    }
  }
}

function projectBallOutOfJaw(
  ball: BallState,
  jaw: PocketJaw,
  radius: number,
): { readonly nx: number; readonly ny: number } {
  const dx = ball.x - jaw.x;
  const dy = ball.y - jaw.y;
  const dist = Math.hypot(dx, dy);
  const nx = dist > EPSILON ? dx / dist : 1;
  const ny = dist > EPSILON ? dy / dist : 0;
  const minDist = radius + jaw.radius;
  if (dist < minDist - 1e-9) {
    ball.x = jaw.x + nx * minDist;
    ball.y = jaw.y + ny * minDist;
  }
  return { nx, ny };
}

function resolveCollision(
  balls: BallState[],
  event: CollisionEvent,
  table: TableDimensions,
  physics: PhysicsConfig,
  events: PhysicsEvent[],
): void {
  const r = table.ballRadius;

  if (event.kind === "pot") {
    potBall(balls[event.ballIndex], event.pocket, events);
    return;
  }

  if (event.kind === "segment") {
    const ball = balls[event.ballIndex];
    projectBallOutOfSegment(ball, event.segment, r);
    resolveBoundaryBounce(ball, event.segment.nx, event.segment.ny, false, table, physics, events);
    return;
  }

  if (event.kind === "jaw") {
    const ball = balls[event.ballIndex];
    const { nx, ny } = projectBallOutOfJaw(ball, event.jaw, r);
    resolveBoundaryBounce(ball, nx, ny, true, table, physics, events);
    return;
  }

  // Ball-Ball collision with normal restitution and Coulomb tangential gear throw (CIT + SIT)
  const a = balls[event.indexA];
  const b = balls[event.indexB];
  const { nx, ny } = separatePairIfOverlapping(a, b, table);

  const relVn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (relVn >= 0) {
    return;
  }

  const jn = -((1 + physics.ballBallRestitution) * relVn) * 0.5;
  a.vx -= jn * nx;
  a.vy -= jn * ny;
  b.vx += jn * nx;
  b.vy += jn * ny;

  const tx = -ny;
  const ty = nx;
  // Horizontal surface slip (B relative to A along t) and vertical rolling slip (B relative to A along +z)
  const relVt = (b.vx - a.vx) * tx + (b.vy - a.vy) * ty - r * (a.omegaZ + b.omegaZ);
  const relVz = -r * ((a.omegaX + b.omegaX) * ny - (a.omegaY + b.omegaY) * nx);
  const slipSpeed = Math.hypot(relVt, relVz);

  let jt = 0;
  let jz = 0;
  if (slipSpeed > EPSILON) {
    // Clean phenolic ball friction decreases at higher sliding speeds, and 3D Coulomb friction
    // splits available tangential grip between horizontal cut/side slip and vertical topspin/backspin slip.
    const effectiveMu =
      physics.ballBallFriction / (1 + physics.ballBallSpeedFrictionDecay * slipSpeed);
    const horizontalShare = Math.abs(relVt) / slipSpeed;
    const maxJt = effectiveMu * jn * horizontalShare;
    const jtStick = -relVt / 7;
    jt = Math.max(-maxJt, Math.min(maxJt, jtStick));

    // Vertical tangential impulse transfers/scrubs rolling spin along the contact normal
    const verticalShare = Math.abs(relVz) / slipSpeed;
    const maxJz = effectiveMu * jn * verticalShare;
    const jzStick = -relVz / 5;
    jz = Math.max(-maxJz, Math.min(maxJz, jzStick));
  }

  a.vx -= jt * tx;
  a.vy -= jt * ty;
  b.vx += jt * tx;
  b.vy += jt * ty;

  const deltaSpin = (2.5 * jt) / r;
  a.omegaZ -= deltaSpin;
  b.omegaZ -= deltaSpin;

  if (jz !== 0) {
    const deltaRollX = -(2.5 * ny * jz) / r;
    const deltaRollY = (2.5 * nx * jz) / r;
    a.omegaX += deltaRollX;
    a.omegaY += deltaRollY;
    b.omegaX += deltaRollX;
    b.omegaY += deltaRollY;
  }

  events.push({
    kind: "ball_ball",
    ballIdA: a.id,
    ballIdB: b.id,
    impulse: table.ballMass * jn,
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
  });
}

function enforceSeparationAndPockets(
  balls: BallState[],
  table: TableDimensions,
  geometry: TableGeometry,
  events: PhysicsEvent[],
): void {
  const r = table.ballRadius;

  for (const ball of balls) {
    if (ball.potted) {
      continue;
    }

    for (const pocket of geometry.pockets) {
      const dx = ball.x - pocket.x;
      const dy = ball.y - pocket.y;
      if (dx * dx + dy * dy <= pocket.dropRadius * pocket.dropRadius) {
        potBall(ball, pocket, events);
        break;
      }
    }
    if (ball.potted) {
      continue;
    }

    for (const jaw of geometry.jaws) {
      projectBallOutOfJaw(ball, jaw, r);
    }

    for (const seg of geometry.segments) {
      projectBallOutOfSegment(ball, seg, r);
    }
  }

  for (let i = 0; i < balls.length; i++) {
    if (balls[i].potted) continue;
    for (let j = i + 1; j < balls.length; j++) {
      if (balls[j].potted) continue;
      separatePairIfOverlapping(balls[i], balls[j], table);
    }
  }
}

export function stepPhysicsFixed(
  balls: BallState[],
  dt: number,
  table: TableDimensions,
  geometry: TableGeometry,
  physics: PhysicsConfig,
  events: PhysicsEvent[],
): boolean {
  // Strang operator splitting: half-step 3D cloth dynamics -> exact TOI event sweep -> half-step 3D cloth dynamics
  for (const ball of balls) {
    applyClothDynamicsToBall(ball, dt * 0.5, table, geometry, physics);
  }

  let remaining = dt;
  let iterations = 0;

  while (remaining > EPSILON && iterations < physics.maxCollisionIterationsPerStep) {
    const event = findEarliestCollision(balls, remaining, table, geometry);
    if (event === null) {
      advanceLinearAndQuat(balls, remaining);
      remaining = 0;
      break;
    }

    const advanceTime = Math.max(0, Math.min(remaining, event.time));
    advanceLinearAndQuat(balls, advanceTime);
    resolveCollision(balls, event, table, physics, events);
    remaining -= advanceTime;
    iterations += 1;
  }

  for (const ball of balls) {
    applyClothDynamicsToBall(ball, dt * 0.5, table, geometry, physics);
  }

  enforceSeparationAndPockets(balls, table, geometry, events);

  for (const ball of balls) {
    applySmoothSettle(ball, physics);
  }

  return balls.some((ball) => isBallMoving(ball, physics));
}
