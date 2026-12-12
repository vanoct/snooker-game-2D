import type { BallKind, BallSnapshot, SessionSnapshot, TableDimensions } from "../core/types";
import { type TableViewport, worldToCanvas } from "./tableLayout";

export interface AimVisualState {
  readonly angleRad: number;
  readonly power: number;
  readonly isCharging: boolean;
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

  // Subtle horizontal baize weave strokes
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

  const outerPad = vp.cushionThickness + vp.railThickness;
  const frameX = vp.playLeft - outerPad;
  const frameY = vp.playTop - outerPad;
  const frameW = vp.playWidth + outerPad * 2;
  const frameH = vp.playHeight + outerPad * 2;
  const cornerRadius = vp.railThickness * 0.55;

  // Ambient drop shadow beneath table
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

  // Cushion bed (darker baize around inner playing surface)
  const cushionX = vp.playLeft - vp.cushionThickness;
  const cushionY = vp.playTop - vp.cushionThickness;
  const cushionW = vp.playWidth + vp.cushionThickness * 2;
  const cushionH = vp.playHeight + vp.cushionThickness * 2;
  ctx.fillStyle = "#0a4c2f";
  ctx.fillRect(cushionX, cushionY, cushionW, cushionH);

  // Inner playing cloth with subtle overhead tournament lighting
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

  // Inner cushion edge bevel & shadow
  ctx.strokeStyle = "rgba(0, 0, 0, 0.35)";
  ctx.lineWidth = Math.max(2, vp.scale * 0.012);
  ctx.strokeRect(vp.playLeft, vp.playTop, vp.playWidth, vp.playHeight);

  // Brass corner & side pocket plates
  const pocketPoints = [
    { x: vp.playLeft, y: vp.playTop, corner: true },
    { x: vp.playLeft + vp.playWidth * 0.5, y: vp.playTop - vp.cushionThickness * 0.25, corner: false },
    { x: vp.playLeft + vp.playWidth, y: vp.playTop, corner: true },
    { x: vp.playLeft, y: vp.playTop + vp.playHeight, corner: true },
    { x: vp.playLeft + vp.playWidth * 0.5, y: vp.playTop + vp.playHeight + vp.cushionThickness * 0.25, corner: false },
    { x: vp.playLeft + vp.playWidth, y: vp.playTop + vp.playHeight, corner: true },
  ];

  const pocketVisualRadius = table.ballRadius * 1.65 * vp.scale;
  for (const p of pocketPoints) {
    // Brass surround
    ctx.beginPath();
    ctx.arc(p.x, p.y, pocketVisualRadius * 1.28, 0, Math.PI * 2);
    const brassGrad = ctx.createLinearGradient(
      p.x - pocketVisualRadius,
      p.y - pocketVisualRadius,
      p.x + pocketVisualRadius,
      p.y + pocketVisualRadius,
    );
    brassGrad.addColorStop(0, "#e3c575");
    brassGrad.addColorStop(0.5, "#b38736");
    brassGrad.addColorStop(1, "#6f4f18");
    ctx.fillStyle = brassGrad;
    ctx.fill();

    // Dark pocket well
    ctx.beginPath();
    ctx.arc(p.x, p.y, pocketVisualRadius, 0, Math.PI * 2);
    ctx.fillStyle = "#080b0a";
    ctx.fill();
  }

  // Baulk line & D-Zone markings
  const baulkX = vp.playLeft + table.baulkLineX * vp.scale;
  const centerY = vp.playTop + (table.height * 0.5) * vp.scale;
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

  // Official spot markers (blue, pink, black)
  const blueX = table.width * 0.5;
  const pinkX = (blueX + table.width) * 0.5;
  const blackX = table.width - table.blackSpotOffsetFromTop;
  const spots = [
    { x: table.baulkLineX, y: table.height * 0.5 },
    { x: blueX, y: table.height * 0.5 },
    { x: pinkX, y: table.height * 0.5 },
    { x: blackX, y: table.height * 0.5 },
  ];
  ctx.fillStyle = "rgba(241, 248, 243, 0.65)";
  for (const spot of spots) {
    const pos = worldToCanvas(spot.x, spot.y, vp);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, Math.max(1.8, vp.scale * 0.006), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  return offscreen;
}

function drawBall(
  ctx: CanvasRenderingContext2D,
  ball: BallSnapshot,
  radiusPx: number,
  vp: TableViewport,
): void {
  const pos = worldToCanvas(ball.x, ball.y, vp);
  const palette = BALL_COLORS[ball.kind];

  // Soft cloth contact shadow
  ctx.beginPath();
  ctx.arc(pos.x + radiusPx * 0.22, pos.y + radiusPx * 0.28, radiusPx * 1.03, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.32)";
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

  // Crisp top-left specular highlight
  ctx.beginPath();
  ctx.arc(pos.x - radiusPx * 0.3, pos.y - radiusPx * 0.32, radiusPx * 0.26, 0, Math.PI * 2);
  ctx.fillStyle = ball.kind === "black" ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.45)";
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

  // Subtle aiming direction line
  const guideLength = vp.playWidth * 0.28;
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(origin.x + dirX * (radiusPx + 3), origin.y + dirY * (radiusPx + 3));
  ctx.lineTo(origin.x + dirX * guideLength, origin.y + dirY * guideLength);
  ctx.stroke();
  ctx.restore();

  // Cue stick pulling back proportionally to power
  const pullbackPx = aim.power * Math.min(vp.playWidth * 0.12, 110);
  const tipOffset = radiusPx + 10 + pullbackPx;
  const cueLength = Math.min(vp.playWidth * 0.36, 360);

  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.rotate(aim.angleRad + Math.PI);

  // Cue shadow
  ctx.beginPath();
  ctx.moveTo(tipOffset, 2);
  ctx.lineTo(tipOffset + cueLength, 4.5);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.32)";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();

  // Leather tip + brass ferrule
  ctx.beginPath();
  ctx.moveTo(tipOffset, 0);
  ctx.lineTo(tipOffset + 4, 0);
  ctx.strokeStyle = "#3b82f6";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tipOffset + 4, 0);
  ctx.lineTo(tipOffset + 10, 0);
  ctx.strokeStyle = "#d9b45a";
  ctx.lineWidth = 3.4;
  ctx.stroke();

  // Ash wood shaft
  ctx.beginPath();
  ctx.moveTo(tipOffset + 10, 0);
  ctx.lineTo(tipOffset + cueLength * 0.68, 0);
  ctx.strokeStyle = "#e6cfa3";
  ctx.lineWidth = 4.2;
  ctx.stroke();

  // Ebony butt
  ctx.beginPath();
  ctx.moveTo(tipOffset + cueLength * 0.68, 0);
  ctx.lineTo(tipOffset + cueLength, 0);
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

  // Blit cached static table
  ctx.drawImage(staticTableCanvas, 0, 0, vp.canvasWidth, vp.canvasHeight);

  const radiusPx = snapshot.table.ballRadius * vp.scale;
  for (const ball of snapshot.balls) {
    drawBall(ctx, ball, radiusPx, vp);
  }

  if (snapshot.phase === "AIMING") {
    const cueBall = snapshot.balls.find((b) => b.kind === "cue");
    if (cueBall) {
      drawCueAndAim(ctx, cueBall, radiusPx, vp, aim);
    }
  }

  ctx.restore();
}
