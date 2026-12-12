import { getTableSpots } from "../core/config";
import { buildTableGeometry } from "../core/pockets";
import { rotateVectorByQuat } from "../core/quat";
import type { BallKind, BallSnapshot, SessionSnapshot, TableDimensions } from "../core/types";
import { type TableViewport, worldToCanvas } from "./tableLayout";

export interface AimVisualState {
  readonly angleRad: number;
  readonly power: number;
  readonly isLocked: boolean;
}

const BALL_COLORS: Record<BallKind, { readonly base: string; readonly shade: string }> = {
  cue: { base: "#f8f4e8", shade: "#cfc6ae" },
  red: { base: "#c81e2b", shade: "#6e0c14" },
  yellow: { base: "#f0c419", shade: "#997000" },
  green: { base: "#138a4b", shade: "#084725" },
  brown: { base: "#8b4720", shade: "#47210c" },
  blue: { base: "#1d5fd1", shade: "#0d2f73" },
  pink: { base: "#ec6ea3", shade: "#992c5d" },
  black: { base: "#23252a", shade: "#07080a" },
};

const PRO_CUP_DOT_POLES: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function drawClothGrain(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.018)";
  ctx.lineWidth = 1;
  for (let y = top; y < top + height; y += 3) {
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + width, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function createStaticTableCanvas(
  vp: TableViewport,
  table: TableDimensions,
): HTMLCanvasElement {
  const offscreen = document.createElement("canvas");
  offscreen.width = Math.max(1, Math.round(vp.canvasWidth * vp.dpr));
  offscreen.height = Math.max(1, Math.round(vp.canvasHeight * vp.dpr));

  const ctx = offscreen.getContext("2d");
  if (!ctx) {
    return offscreen;
  }

  ctx.scale(vp.dpr, vp.dpr);

  const geometry = buildTableGeometry(table);
  const outerPad = vp.cushionThickness + vp.railThickness;
  const frameX = vp.playLeft - outerPad;
  const frameY = vp.playTop - outerPad;
  const frameW = vp.playWidth + outerPad * 2;
  const frameH = vp.playHeight + outerPad * 2;
  const cornerRadius = vp.railThickness * 0.55;

  // Ambient drop shadow beneath mahogany wooden frame
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.62)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  const woodGrad = ctx.createLinearGradient(frameX, frameY, frameX, frameY + frameH);
  woodGrad.addColorStop(0, "#5c2c16");
  woodGrad.addColorStop(0.5, "#421e0f");
  woodGrad.addColorStop(1, "#2a1208");
  drawRoundedRectPath(ctx, frameX, frameY, frameW, frameH, cornerRadius);
  ctx.fillStyle = woodGrad;
  ctx.fill();
  ctx.restore();

  // Subtle wood bevel highlight
  drawRoundedRectPath(ctx, frameX + 1.5, frameY + 1.5, frameW - 3, frameH - 3, cornerRadius);
  ctx.strokeStyle = "rgba(255, 214, 165, 0.18)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Cushion bed background (visible inside pocket throats & cushion strips)
  const cushionX = vp.playLeft - vp.cushionThickness;
  const cushionY = vp.playTop - vp.cushionThickness;
  const cushionW = vp.playWidth + vp.cushionThickness * 2;
  const cushionH = vp.playHeight + vp.cushionThickness * 2;
  ctx.fillStyle = "#083a24";
  ctx.fillRect(cushionX, cushionY, cushionW, cushionH);

  // Inner playing cloth with overhead tournament lighting
  const clothGrad = ctx.createRadialGradient(
    vp.playLeft + vp.playWidth * 0.5,
    vp.playTop + vp.playHeight * 0.5,
    vp.playHeight * 0.1,
    vp.playLeft + vp.playWidth * 0.5,
    vp.playTop + vp.playHeight * 0.5,
    vp.playWidth * 0.68,
  );
  clothGrad.addColorStop(0, "#15804f");
  clothGrad.addColorStop(0.72, "#106b42");
  clothGrad.addColorStop(1, "#0b5433");
  ctx.fillStyle = clothGrad;
  ctx.fillRect(vp.playLeft, vp.playTop, vp.playWidth, vp.playHeight);
  drawClothGrain(ctx, vp.playLeft, vp.playTop, vp.playWidth, vp.playHeight);

  // Draw the 6 cushion nose strips + 12 curved pocket jaws (clipped to cushion outer boundary)
  ctx.save();
  ctx.beginPath();
  ctx.rect(cushionX, cushionY, cushionW, cushionH);
  ctx.clip();

  // Raised cushion strips along the 6 straight segments
  const ct = vp.cushionThickness;
  ctx.fillStyle = "#0b5535";
  for (const seg of geometry.segments) {
    const a = worldToCanvas(seg.ax, seg.ay, vp);
    const b = worldToCanvas(seg.bx, seg.by, vp);
    const outX = -seg.nx * ct;
    const outY = -seg.ny * ct;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x + outX, b.y + outY);
    ctx.lineTo(a.x + outX, a.y + outY);
    ctx.closePath();
    ctx.fill();
  }

  // 12 exact circular curved pocket jaws tangent to the straight cushions
  for (const jaw of geometry.jaws) {
    const center = worldToCanvas(jaw.x, jaw.y, vp);
    const rPx = jaw.radius * vp.scale;
    ctx.beginPath();
    ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
    ctx.fillStyle = "#0b5535";
    ctx.fill();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.42)";
    ctx.lineWidth = Math.max(1.2, vp.scale * 0.004);
    ctx.stroke();
  }

  // Crisp inner edge shadow along the 6 straight cushion faces
  ctx.strokeStyle = "rgba(0, 0, 0, 0.42)";
  ctx.lineWidth = Math.max(1.5, vp.scale * 0.006);
  for (const seg of geometry.segments) {
    const a = worldToCanvas(seg.ax, seg.ay, vp);
    const b = worldToCanvas(seg.bx, seg.by, vp);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // 6 brass pocket plates & dark pocket drop wells aligned to exact pocket geometry
  for (const pocket of geometry.pockets) {
    const p = worldToCanvas(pocket.x, pocket.y, vp);
    const visualR = pocket.visualRadius * vp.scale;

    ctx.beginPath();
    ctx.arc(p.x, p.y, visualR * 1.24, 0, Math.PI * 2);
    const brassGrad = ctx.createLinearGradient(
      p.x - visualR,
      p.y - visualR,
      p.x + visualR,
      p.y + visualR,
    );
    brassGrad.addColorStop(0, "#e3c575");
    brassGrad.addColorStop(0.5, "#b38736");
    brassGrad.addColorStop(1, "#6f4f18");
    ctx.fillStyle = brassGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(p.x, p.y, visualR, 0, Math.PI * 2);
    const wellGrad = ctx.createRadialGradient(p.x, p.y, visualR * 0.15, p.x, p.y, visualR);
    wellGrad.addColorStop(0, "#030504");
    wellGrad.addColorStop(0.8, "#0a100d");
    wellGrad.addColorStop(1, "#18211d");
    ctx.fillStyle = wellGrad;
    ctx.fill();
  }

  // Baulk line & D-Zone markings
  const baulkX = vp.playLeft + table.baulkLineX * vp.scale;
  const centerY = vp.playTop + table.height * 0.5 * vp.scale;
  const dRadiusPx = table.dZoneRadius * vp.scale;

  ctx.save();
  ctx.strokeStyle = "rgba(241, 248, 243, 0.72)";
  ctx.lineWidth = Math.max(1, vp.scale * 0.004);

  ctx.beginPath();
  ctx.moveTo(baulkX, vp.playTop);
  ctx.lineTo(baulkX, vp.playTop + vp.playHeight);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(baulkX, centerY, dRadiusPx, Math.PI * 0.5, Math.PI * 1.5, false);
  ctx.stroke();

  // Official spot markers (derived from shared core spot geometry)
  const spots = getTableSpots(table);
  const spotList = [spots.brown, spots.blue, spots.pink, spots.black];
  ctx.fillStyle = "rgba(241, 248, 243, 0.65)";
  for (const spot of spotList) {
    const pos = worldToCanvas(spot.x, spot.y, vp);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, Math.max(1.8, vp.scale * 0.006), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  return offscreen;
}

function drawProCupCueDots(
  ctx: CanvasRenderingContext2D,
  ball: BallSnapshot,
  cx: number,
  cy: number,
  radiusPx: number,
): void {
  const dotRadius = Math.max(1.6, radiusPx * 0.21);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx * 0.96, 0, Math.PI * 2);
  ctx.clip();

  for (const [px, py, pz] of PRO_CUP_DOT_POLES) {
    const rotated = rotateVectorByQuat(ball.quat, px, py, pz);
    // Camera looks from -Z toward +Z (into table); poles with z < 0 lie on visible upper hemisphere
    if (rotated.z >= 0) {
      continue;
    }

    const visibility = -rotated.z; // (0, 1]
    const dotX = cx + rotated.x * radiusPx;
    const dotY = cy + rotated.y * radiusPx;
    const radialAngle = Math.atan2(rotated.y, rotated.x);
    const foreshorten = Math.max(0.24, visibility);

    ctx.save();
    ctx.translate(dotX, dotY);
    ctx.rotate(radialAngle);
    ctx.beginPath();
    ctx.ellipse(0, 0, dotRadius * foreshorten, dotRadius, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(198, 28, 38, ${Math.min(0.95, 0.45 + visibility * 0.55).toFixed(3)})`;
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function drawBall(
  ctx: CanvasRenderingContext2D,
  ball: BallSnapshot,
  radiusPx: number,
  vp: TableViewport,
): void {
  if (ball.potted) {
    return;
  }

  const pos = worldToCanvas(ball.x, ball.y, vp);
  const palette = BALL_COLORS[ball.kind];

  // Soft cloth contact shadow
  ctx.beginPath();
  ctx.arc(pos.x + radiusPx * 0.22, pos.y + radiusPx * 0.28, radiusPx * 1.03, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.34)";
  ctx.fill();

  // Sphere gradient body
  const bodyGrad = ctx.createRadialGradient(
    pos.x - radiusPx * 0.32,
    pos.y - radiusPx * 0.32,
    radiusPx * 0.08,
    pos.x,
    pos.y,
    radiusPx,
  );
  bodyGrad.addColorStop(0, palette.base);
  bodyGrad.addColorStop(0.75, palette.base);
  bodyGrad.addColorStop(1, palette.shade);

  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // 6-red-dot Aramith Pro Cup training cue ball driven by 3D quaternion attitude
  if (ball.kind === "cue") {
    drawProCupCueDots(ctx, ball, pos.x, pos.y, radiusPx);
  }

  // Crisp overhead resin specular highlight
  ctx.beginPath();
  ctx.arc(pos.x - radiusPx * 0.3, pos.y - radiusPx * 0.32, radiusPx * 0.26, 0, Math.PI * 2);
  ctx.fillStyle =
    ball.kind === "black" ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.42)";
  ctx.fill();
}

function drawCueAndAim(
  ctx: CanvasRenderingContext2D,
  cueBall: BallSnapshot,
  radiusPx: number,
  vp: TableViewport,
  aim: AimVisualState,
): void {
  const origin = worldToCanvas(cueBall.x, cueBall.y, vp);
  const dirX = Math.cos(aim.angleRad);
  const dirY = Math.sin(aim.angleRad);

  // Subtle aiming direction line (highlighted in warm gold when direction is locked)
  const guideLength = vp.playWidth * 0.28;
  ctx.save();
  ctx.setLineDash(aim.isLocked ? [8, 4] : [6, 6]);
  ctx.strokeStyle = aim.isLocked
    ? "rgba(250, 204, 21, 0.85)"
    : "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = aim.isLocked ? 1.8 : 1.4;
  ctx.beginPath();
  ctx.moveTo(origin.x + dirX * (radiusPx + 3), origin.y + dirY * (radiusPx + 3));
  ctx.lineTo(origin.x + dirX * guideLength, origin.y + dirY * guideLength);
  ctx.stroke();
  ctx.restore();

  // Cue stick pulling back proportionally to selected power once direction is locked
  const visualPower = aim.isLocked ? aim.power : 0;
  const pullbackPx = visualPower * Math.min(vp.playWidth * 0.12, 110);
  const tipDistancePx = radiusPx + 10 + pullbackPx;
  const cueLength = Math.min(vp.playWidth * 0.36, 360);

  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.rotate(aim.angleRad + Math.PI);

  // Cue shadow
  ctx.beginPath();
  ctx.moveTo(tipDistancePx, 2);
  ctx.lineTo(tipDistancePx + cueLength, 4.5);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.32)";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();

  // Leather tip + brass ferrule
  ctx.beginPath();
  ctx.moveTo(tipDistancePx, 0);
  ctx.lineTo(tipDistancePx + 4, 0);
  ctx.strokeStyle = "#3b82f6";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tipDistancePx + 4, 0);
  ctx.lineTo(tipDistancePx + 10, 0);
  ctx.strokeStyle = "#d9b45a";
  ctx.lineWidth = 3.4;
  ctx.stroke();

  // Ash wood shaft
  ctx.beginPath();
  ctx.moveTo(tipDistancePx + 10, 0);
  ctx.lineTo(tipDistancePx + cueLength * 0.68, 0);
  ctx.strokeStyle = "#e6cfa3";
  ctx.lineWidth = 4.2;
  ctx.stroke();

  // Ebony butt
  ctx.beginPath();
  ctx.moveTo(tipDistancePx + cueLength * 0.68, 0);
  ctx.lineTo(tipDistancePx + cueLength, 0);
  ctx.strokeStyle = "#261c15";
  ctx.lineWidth = 6.2;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.restore();
}

export function renderTableFrame(
  ctx: CanvasRenderingContext2D,
  staticTableCanvas: HTMLCanvasElement,
  vp: TableViewport,
  snapshot: SessionSnapshot,
  aim: AimVisualState,
): void {
  ctx.save();
  ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);

  ctx.drawImage(staticTableCanvas, 0, 0, vp.canvasWidth, vp.canvasHeight);

  const radiusPx = snapshot.table.ballRadius * vp.scale;
  for (const ball of snapshot.balls) {
    drawBall(ctx, ball, radiusPx, vp);
  }

  if (snapshot.phase === "AIMING") {
    const cueBall = snapshot.balls.find((b) => b.kind === "cue" && !b.potted);
    if (cueBall) {
      drawCueAndAim(ctx, cueBall, radiusPx, vp, aim);
    }
  }

  ctx.restore();
}
