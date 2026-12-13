import { solveMovingPointToCircleTOI, solveMovingPointToSegmentTOI } from "./physics";
import type { TableGeometry } from "./pockets";
import type {
  AimHit,
  AimPreview,
  BallState,
  IntendedPocket,
  PocketId,
  TableDimensions,
} from "./types";

const MAX_RAY_DISTANCE_METERS = 10;
/** Max perpendicular miss distance (meters) from a pocket center to still auto-target that pocket in the loupe */
const POCKET_DETECTION_CORRIDOR_METERS = 0.28;

type SweptRayHit =
  | { readonly kind: "ball"; readonly dist: number; readonly ball: BallState }
  | {
      readonly kind: "cushion";
      readonly dist: number;
      readonly contactX: number;
      readonly contactY: number;
      readonly nx: number;
      readonly ny: number;
      readonly reflectDirX: number;
      readonly reflectDirY: number;
      readonly isJaw: boolean;
    }
  | { readonly kind: "pocket"; readonly dist: number; readonly pocketId: PocketId };

function castSweptBallRay(
  startX: number,
  startY: number,
  dirX: number,
  dirY: number,
  balls: readonly BallState[],
  ignoreBallIds: ReadonlySet<number>,
  table: TableDimensions,
  geometry: TableGeometry,
): SweptRayHit | null {
  const r = table.ballRadius;
  const diameter = 2 * r;
  let bestDist = MAX_RAY_DISTANCE_METERS;
  let bestHit: SweptRayHit | null = null;

  // 1. Target balls
  for (const ball of balls) {
    if (ball.potted || ignoreBallIds.has(ball.id)) {
      continue;
    }
    const dist = solveMovingPointToCircleTOI(
      startX - ball.x,
      startY - ball.y,
      dirX,
      dirY,
      diameter,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestHit = { kind: "ball", dist, ball };
    }
  }

  // 2. Straight cushion segments
  for (const seg of geometry.segments) {
    const dist = solveMovingPointToSegmentTOI(startX, startY, dirX, dirY, seg, r, bestDist);
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      const endX = startX + dirX * dist;
      const endY = startY + dirY * dist;
      const vn = dirX * seg.nx + dirY * seg.ny;
      bestHit = {
        kind: "cushion",
        dist,
        contactX: endX - seg.nx * r,
        contactY: endY - seg.ny * r,
        nx: seg.nx,
        ny: seg.ny,
        reflectDirX: dirX - 2 * vn * seg.nx,
        reflectDirY: dirY - 2 * vn * seg.ny,
        isJaw: false,
      };
    }
  }

  // 3. 12 circular pocket jaws
  for (const jaw of geometry.jaws) {
    const dist = solveMovingPointToCircleTOI(
      startX - jaw.x,
      startY - jaw.y,
      dirX,
      dirY,
      r + jaw.radius,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      const endX = startX + dirX * dist;
      const endY = startY + dirY * dist;
      const dx = endX - jaw.x;
      const dy = endY - jaw.y;
      const len = Math.hypot(dx, dy);
      const nx = len > 1e-9 ? dx / len : 1;
      const ny = len > 1e-9 ? dy / len : 0;
      const vn = dirX * nx + dirY * ny;
      bestHit = {
        kind: "cushion",
        dist,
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

  // 4. 6 pocket drop zones
  for (const pocket of geometry.pockets) {
    const dist = solveMovingPointToCircleTOI(
      startX - pocket.x,
      startY - pocket.y,
      dirX,
      dirY,
      pocket.dropRadius,
      bestDist,
    );
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestHit = { kind: "pocket", dist, pocketId: pocket.id };
    }
  }

  return bestHit;
}

function detectIntendedPocket(
  startX: number,
  startY: number,
  dirX: number,
  dirY: number,
  objectRayHit: SweptRayHit | null,
  geometry: TableGeometry,
): IntendedPocket | null {
  // Direct pot hit -> exact pocket with alignedToPot = true
  if (objectRayHit?.kind === "pocket") {
    const pocket = geometry.pockets.find((p) => p.id === objectRayHit.pocketId);
    if (pocket) {
      return { id: pocket.id, x: pocket.x, y: pocket.y, alignedToPot: true };
    }
  }

  // If another ball blocks the path far from any pocket, do not falsely highlight a distant pocket
  const endDist = objectRayHit?.dist ?? MAX_RAY_DISTANCE_METERS;
  let bestPocket: IntendedPocket | null = null;
  let bestPerpDist = POCKET_DETECTION_CORRIDOR_METERS;

  for (const pocket of geometry.pockets) {
    const dx = pocket.x - startX;
    const dy = pocket.y - startY;
    const along = dx * dirX + dy * dirY;
    if (along <= 0) {
      continue;
    }

    // Must reach near the pocket (not blocked well ahead of it by another ball or wrong rail)
    if (endDist < along - POCKET_DETECTION_CORRIDOR_METERS) {
      continue;
    }

    const perp = Math.abs(dx * -dirY + dy * dirX);
    if (perp < bestPerpDist) {
      bestPerpDist = perp;
      bestPocket = {
        id: pocket.id,
        x: pocket.x,
        y: pocket.y,
        alignedToPot: false,
      };
    }
  }

  return bestPocket;
}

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

  const cueRayHit = castSweptBallRay(
    cue.x,
    cue.y,
    dirX,
    dirY,
    balls,
    new Set([cue.id]),
    table,
    geometry,
  );
  if (!cueRayHit) {
    return null;
  }

  const ghostX = cue.x + dirX * cueRayHit.dist;
  const ghostY = cue.y + dirY * cueRayHit.dist;

  let hit: AimHit;

  if (cueRayHit.kind === "ball") {
    const target = cueRayHit.ball;
    const ox = target.x - ghostX;
    const oy = target.y - ghostY;
    const oLen = Math.hypot(ox, oy);
    const objectDirX = oLen > 1e-9 ? ox / oLen : dirX;
    const objectDirY = oLen > 1e-9 ? oy / oLen : dirY;

    const cand1X = -objectDirY;
    const cand1Y = objectDirX;
    const dot1 = cand1X * dirX + cand1Y * dirY;
    const cueTangentDirX = dot1 >= 0 ? cand1X : -cand1X;
    const cueTangentDirY = dot1 >= 0 ? cand1Y : -cand1Y;

    const objectRayHit = castSweptBallRay(
      target.x,
      target.y,
      objectDirX,
      objectDirY,
      balls,
      new Set([cue.id, target.id]),
      table,
      geometry,
    );
    const objectTravelDistance = objectRayHit?.dist ?? 1.2;
    const objectEndX = target.x + objectDirX * objectTravelDistance;
    const objectEndY = target.y + objectDirY * objectTravelDistance;
    const intendedPocket = detectIntendedPocket(
      target.x,
      target.y,
      objectDirX,
      objectDirY,
      objectRayHit,
      geometry,
    );

    hit = {
      kind: "ball",
      ballId: target.id,
      ballKind: target.kind,
      ballX: target.x,
      ballY: target.y,
      objectDirX,
      objectDirY,
      objectEndX,
      objectEndY,
      objectTravelDistance,
      intendedPocket,
      cueTangentDirX,
      cueTangentDirY,
    };
  } else if (cueRayHit.kind === "cushion") {
    hit = {
      kind: "cushion",
      contactX: cueRayHit.contactX,
      contactY: cueRayHit.contactY,
      nx: cueRayHit.nx,
      ny: cueRayHit.ny,
      reflectDirX: cueRayHit.reflectDirX,
      reflectDirY: cueRayHit.reflectDirY,
      isJaw: cueRayHit.isJaw,
    };
  } else {
    hit = {
      kind: "pocket",
      pocketId: cueRayHit.pocketId,
    };
  }

  return {
    cueX: cue.x,
    cueY: cue.y,
    ghostX,
    ghostY,
    travelDistance: cueRayHit.dist,
    hit,
  };
}
