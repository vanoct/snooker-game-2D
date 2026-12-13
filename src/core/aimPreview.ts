import { solveMovingPointToCircleTOI, solveMovingPointToSegmentTOI } from "./physics";
import type { TableGeometry } from "./pockets";
import type { AimHit, AimPreview, BallState, TableDimensions } from "./types";

const MAX_RAY_DISTANCE_METERS = 10;

export function computeAimPreview(
  balls: readonly BallState[],
  angleRad: number,
  table: TableDimensions,
  geometry: TableGeometry,
): AimPreview | null {
  if (!Number.isFinite(angleRad)) {
    return null;
  }

  const cue = balls.find((b) => b.kind === "cue" && !b.potted);
  if (!cue) {
    return null;
  }

  const dirX = Math.cos(angleRad);
  const dirY = Math.sin(angleRad);
  const r = table.ballRadius;
  const diameter = 2 * r;

  let bestDist = MAX_RAY_DISTANCE_METERS;
  let bestHit: AimHit | null = null;

  // 1. Check all non-potted target balls along swept cue-ball corridor (radius = 2R)
  for (const ball of balls) {
    if (ball.potted || ball.id === cue.id) {
      continue;
    }
    const dist = solveMovingPointToCircleTOI(
      cue.x - ball.x,
      cue.y - ball.y,
      dirX,
      dirY,
      diameter,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      const ghostX = cue.x + dirX * dist;
      const ghostY = cue.y + dirY * dist;
      const ox = ball.x - ghostX;
      const oy = ball.y - ghostY;
      const oLen = Math.hypot(ox, oy);
      const objectDirX = oLen > 1e-9 ? ox / oLen : dirX;
      const objectDirY = oLen > 1e-9 ? oy / oLen : dirY;

      // Two perpendicular unit tangents to objectDir; choose the one aligned with incoming cue direction
      const cand1X = -objectDirY;
      const cand1Y = objectDirX;
      const dot1 = cand1X * dirX + cand1Y * dirY;
      const cueTangentDirX = dot1 >= 0 ? cand1X : -cand1X;
      const cueTangentDirY = dot1 >= 0 ? cand1Y : -cand1Y;

      bestHit = {
        kind: "ball",
        ballId: ball.id,
        ballKind: ball.kind,
        ballX: ball.x,
        ballY: ball.y,
        objectDirX,
        objectDirY,
        cueTangentDirX,
        cueTangentDirY,
      };
    }
  }

  // 2. Check straight cushion segments
  for (const seg of geometry.segments) {
    const dist = solveMovingPointToSegmentTOI(cue.x, cue.y, dirX, dirY, seg, r, bestDist);
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      const ghostX = cue.x + dirX * dist;
      const ghostY = cue.y + dirY * dist;
      const vn = dirX * seg.nx + dirY * seg.ny;
      bestHit = {
        kind: "cushion",
        contactX: ghostX - seg.nx * r,
        contactY: ghostY - seg.ny * r,
        nx: seg.nx,
        ny: seg.ny,
        reflectDirX: dirX - 2 * vn * seg.nx,
        reflectDirY: dirY - 2 * vn * seg.ny,
        isJaw: false,
      };
    }
  }

  // 3. Check 12 circular pocket jaws
  for (const jaw of geometry.jaws) {
    const dist = solveMovingPointToCircleTOI(
      cue.x - jaw.x,
      cue.y - jaw.y,
      dirX,
      dirY,
      r + jaw.radius,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      const ghostX = cue.x + dirX * dist;
      const ghostY = cue.y + dirY * dist;
      const dx = ghostX - jaw.x;
      const dy = ghostY - jaw.y;
      const len = Math.hypot(dx, dy);
      const nx = len > 1e-9 ? dx / len : 1;
      const ny = len > 1e-9 ? dy / len : 0;
      const vn = dirX * nx + dirY * ny;
      bestHit = {
        kind: "cushion",
        contactX: jaw.x + nx * jaw.radius,
        contactY: jaw.y + ny * jaw.radius,
        nx,
        ny,
        reflectDirX: dirX - 2 * vn * nx,
        reflectDirY: dirY - 2 * vn * ny,
        isJaw: true,
      };
    }
  }

  // 4. Check 6 pocket drop circles
  for (const pocket of geometry.pockets) {
    const dist = solveMovingPointToCircleTOI(
      cue.x - pocket.x,
      cue.y - pocket.y,
      dirX,
      dirY,
      pocket.dropRadius,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestHit = {
        kind: "pocket",
        pocketId: pocket.id,
      };
    }
  }

  if (!bestHit) {
    return null;
  }

  return {
    cueX: cue.x,
    cueY: cue.y,
    ghostX: cue.x + dirX * bestDist,
    ghostY: cue.y + dirY * bestDist,
    travelDistance: bestDist,
    hit: bestHit,
  };
}
