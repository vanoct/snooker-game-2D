import { getTableSpots } from "../core/config";
import { buildTableGeometry } from "../core/pockets";
import { createSeededRng } from "../core/prng";
import { rotateVectorByQuat } from "../core/quat";
import { ballKindLabelZh, COLOR_LABELS_ZH, COLOR_POINTS, resolveCuePlacementArea } from "../core/rules";
import type {
  AimPreview,
  BallKind,
  BallSnapshot,
  ColorBallKind,
  CuePlacementPreview,
  CuePostImpactTrail,
  MatchSnapshot,
  PocketId,
  SessionSnapshot,
  TableDimensions,
} from "../core/types";

export type TableRenderSnapshot = SessionSnapshot | MatchSnapshot;
import { applyCameraTransform, type CameraState } from "./camera";
import { type TableViewport, worldToCanvas } from "./tableLayout";

export type CueBallStyle = "classic" | "pro-cup";
export type GuidelineLevel = "beginner" | "practice" | "standard" | "hardcore";
export type MatchGuidelineLevel = Exclude<GuidelineLevel, "beginner">;

export interface CushionImpactVisual {
  readonly ballId: number;
  readonly ballKind: BallKind;
  readonly contactX: number;
  readonly contactY: number;
  readonly nx: number;
  readonly ny: number;
  readonly intensity: number;
  readonly createdAtMs: number;
  readonly durationMs: number;
}

export interface AimVisualState {
  readonly angleRad: number;
  readonly power: number;
  readonly isLocked: boolean;
  readonly guidelineLevel: GuidelineLevel;
  readonly preview: AimPreview | null;
  readonly postImpactCueTrail?: CuePostImpactTrail | null;
  readonly hidden?: boolean;
}

export interface FreeTableDragVisual {
  readonly ballId: number;
  readonly ballKind: BallKind;
  readonly preview: CuePlacementPreview;
}

export interface RuleVisualState {
  readonly placementPreview: CuePlacementPreview | null;
  readonly highlightedColor: {
    readonly color: ColorBallKind;
    readonly source: "auto" | "manual" | "clearance";
  } | null;
  readonly freeBall?: {
    readonly eligibleIds: readonly number[];
    readonly nominatedId: number | null;
    readonly ballOnPoints: number;
  } | null;
  readonly dragPlacement?: FreeTableDragVisual | null;
  readonly showShotTrail?: boolean;
}

const BALL_COLORS: Record<
  BallKind,
  { readonly highlight: string; readonly base: string; readonly shade: string; readonly rim: string }
> = {
  cue: { highlight: "#ffffff", base: "#fbf8f0", shade: "#dcd4c0", rim: "#b6ad98" },
  red: { highlight: "#ff5c66", base: "#dc202c", shade: "#96101a", rim: "#63080f" },
  yellow: { highlight: "#fff080", base: "#f8cb1a", shade: "#c69206", rim: "#8a6200" },
  green: { highlight: "#3ad680", base: "#169c54", shade: "#0c6233", rim: "#073d1f" },
  brown: { highlight: "#cc7a48", base: "#9a4e24", shade: "#632d10", rim: "#3f1a07" },
  blue: { highlight: "#62a0ff", base: "#226ae0", shade: "#12429c", rim: "#0a2863" },
  pink: { highlight: "#ffd9ea", base: "#ff8ab8", shade: "#dc558c", rim: "#ad3568" },
  black: { highlight: "#5a606b", base: "#24272e", shade: "#101216", rim: "#050608" },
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

  // Subtle directional Strachan baize weave lines
  ctx.strokeStyle = "rgba(255, 255, 255, 0.015)";
  ctx.lineWidth = 1;
  for (let y = top; y < top + height; y += 3) {
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + width, y);
    ctx.stroke();
  }

  // Fine deterministic micro-wool fiber speckle for tactile cloth depth
  const rng = createSeededRng(0x2468ace1);
  const speckleCount = Math.min(2600, Math.floor((width * height) / 360));
  for (let i = 0; i < speckleCount; i++) {
    const rx = rng();
    const ry = rng();
    const tone = rng();
    ctx.fillStyle = tone > 0.52 ? "rgba(255, 255, 255, 0.02)" : "rgba(0, 0, 0, 0.028)";
    ctx.fillRect(left + rx * width, top + ry * height, 1.4, 1.4);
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

function drawWoodRailGrain(
  ctx: CanvasRenderingContext2D,
  frameX: number,
  frameY: number,
  frameW: number,
  frameH: number,
  cornerRadius: number,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
): void {
  ctx.save();
  drawRoundedRectPath(ctx, frameX, frameY, frameW, frameH, cornerRadius);
  ctx.rect(innerX + innerW, innerY, -innerW, innerH);
  ctx.clip("evenodd");

  // Rich warm walnut / mahogany wood base gradient
  const woodGrad = ctx.createLinearGradient(frameX, frameY, frameX, frameY + frameH);
  woodGrad.addColorStop(0, "#7c3f22");
  woodGrad.addColorStop(0.18, "#642f17");
  woodGrad.addColorStop(0.5, "#552712");
  woodGrad.addColorStop(0.82, "#4a200e");
  woodGrad.addColorStop(1, "#381609");
  ctx.fillStyle = woodGrad;
  ctx.fillRect(frameX, frameY, frameW, frameH);

  // Subtle horizontal & vertical wood grain streaks
  ctx.strokeStyle = "rgba(26, 9, 3, 0.24)";
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 18; i++) {
    const t = i / 18;
    const yTop = frameY + t * (innerY - frameY);
    ctx.beginPath();
    ctx.moveTo(frameX, yTop);
    ctx.bezierCurveTo(
      frameX + frameW * 0.33,
      yTop + Math.sin(i * 1.7) * 3,
      frameX + frameW * 0.66,
      yTop - Math.cos(i * 1.3) * 3,
      frameX + frameW,
      yTop,
    );
    ctx.stroke();

    const yBot = innerY + innerH + t * (frameY + frameH - (innerY + innerH));
    ctx.beginPath();
    ctx.moveTo(frameX, yBot);
    ctx.bezierCurveTo(
      frameX + frameW * 0.35,
      yBot - Math.sin(i * 1.5) * 3,
      frameX + frameW * 0.7,
      yBot + Math.cos(i * 1.9) * 3,
      frameX + frameW,
      yBot,
    );
    ctx.stroke();
  }

  // Vertical wood grain streaks along left & right mahogany rails
  const leftBandW = innerX - frameX;
  const rightBandX = innerX + innerW;
  const rightBandW = frameX + frameW - rightBandX;
  for (let i = 0; i < 14; i++) {
    const t = i / 14;
    const xLeft = frameX + t * leftBandW;
    ctx.beginPath();
    ctx.moveTo(xLeft, frameY);
    ctx.bezierCurveTo(
      xLeft + Math.sin(i * 1.4) * 2.5,
      frameY + frameH * 0.34,
      xLeft - Math.cos(i * 1.6) * 2.5,
      frameY + frameH * 0.68,
      xLeft,
      frameY + frameH,
    );
    ctx.stroke();

    const xRight = rightBandX + t * rightBandW;
    ctx.beginPath();
    ctx.moveTo(xRight, frameY);
    ctx.bezierCurveTo(
      xRight - Math.sin(i * 1.8) * 2.5,
      frameY + frameH * 0.34,
      xRight + Math.cos(i * 1.2) * 2.5,
      frameY + frameH * 0.68,
      xRight,
      frameY + frameH,
    );
    ctx.stroke();
  }

  // Subtle 45-degree corner miter joint lines on the walnut rail frame
  ctx.strokeStyle = "rgba(22, 8, 2, 0.42)";
  ctx.lineWidth = 1.2;
  const miters: readonly (readonly [number, number, number, number])[] = [
    [frameX, frameY, innerX, innerY],
    [frameX + frameW, frameY, innerX + innerW, innerY],
    [frameX, frameY + frameH, innerX, innerY + innerH],
    [frameX + frameW, frameY + frameH, innerX + innerW, innerY + innerH],
  ];
  for (const [x0, y0, x1, y1] of miters) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // Satin lacquer bevel sheen along outer frame edge
  ctx.strokeStyle = "rgba(255, 214, 170, 0.2)";
  ctx.lineWidth = 1.8;
  drawRoundedRectPath(
    ctx,
    frameX + 2.5,
    frameY + 2.5,
    frameW - 5,
    frameH - 5,
    Math.max(4, cornerRadius - 2),
  );
  ctx.stroke();

  // Warm inner brass-to-walnut bevel ridge framing the baize cushions
  ctx.strokeStyle = "rgba(255, 200, 145, 0.14)";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(innerX - 2, innerY - 2, innerW + 4, innerH + 4);

  // Inner dark lip between wood rail and baize cushion
  ctx.strokeStyle = "rgba(18, 7, 3, 0.72)";
  ctx.lineWidth = 2.6;
  ctx.strokeRect(innerX, innerY, innerW, innerH);

  ctx.restore();
}

/**
 * Draws one seamless sculpted cushion rail whose rounded jaw ends follow the exact
 * physical PocketJaw arcs:
 * - Corner ends sweep 45 deg around the rounded snooker jaw and continue tangentially
 *   at 45 deg directly into the corner pocket well (C1-continuous, zero gap).
 * - Middle ends sweep around the rounded middle jaw directly to the rail backing inside
 *   the middle pocket well.
 */
function buildSculptedCushionPath(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  nx: number,
  ny: number,
  jawARadius: number,
  jawBRadius: number,
  endAIsCorner: boolean,
  endBIsCorner: boolean,
  cushionDepth: number,
): void {
  const len = Math.hypot(bx - ax, by - ay);
  const tx = (bx - ax) / len;
  const ty = (by - ay) / len;
  // Outward normal pointing into the cushion body (away from playing cloth)
  const ox = -nx;
  const oy = -ny;

  const jAx = ax + ox * jawARadius;
  const jAy = ay + oy * jawARadius;
  const jBx = bx + ox * jawBRadius;
  const jBy = by + oy * jawBRadius;

  const angleToNose = Math.atan2(ny, nx);
  const crossNO = nx * ty - ny * tx;
  const ccwB = crossNO < 0;
  const ccwA = !ccwB;

  const computeEndGeometry = (
    jx: number,
    jy: number,
    px: number,
    py: number,
    jawR: number,
    isCorner: boolean,
    ccw: boolean,
  ) => {
    const maxArcSweep = Math.acos(Math.max(-1, Math.min(1, 1 - cushionDepth / jawR)));
    const sweep = isCorner ? Math.min(Math.PI / 4, maxArcSweep) : Math.min(maxArcSweep, (84 * Math.PI) / 180);
    const endAngle = ccw ? angleToNose - sweep : angleToNose + sweep;

    const arcEndX = jx + Math.cos(endAngle) * jawR;
    const arcEndY = jy + Math.sin(endAngle) * jawR;

    // Tangent direction leaving the arc into the pocket mouth
    const tanX = ccw ? Math.sin(endAngle) : -Math.sin(endAngle);
    const tanY = ccw ? -Math.cos(endAngle) : Math.cos(endAngle);

    // Extend along the exact tangent until reaching the cushion back line (depth = cushionDepth + 4px into rail)
    const currentDepth = (arcEndX - px) * ox + (arcEndY - py) * oy;
    const targetDepth = cushionDepth + 2;
    const tanOutRate = tanX * ox + tanY * oy;
    const extendDist =
      tanOutRate > 1e-4 ? Math.max(0, (targetDepth - currentDepth) / tanOutRate) : 0;

    return {
      endAngle,
      backX: arcEndX + tanX * extendDist,
      backY: arcEndY + tanY * extendDist,
    };
  };

  const endB = computeEndGeometry(jBx, jBy, bx, by, jawBRadius, endBIsCorner, ccwB);
  const endA = computeEndGeometry(jAx, jAy, ax, ay, jawARadius, endAIsCorner, ccwA);

  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.arc(jBx, jBy, jawBRadius, angleToNose, endB.endAngle, ccwB);
  ctx.lineTo(endB.backX, endB.backY);
  ctx.lineTo(endA.backX, endA.backY);
  ctx.arc(jAx, jAy, jawARadius, endA.endAngle, angleToNose, !ccwA);
  ctx.closePath();
}

function drawBrassPocketCastings(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  frameX: number,
  frameY: number,
  frameW: number,
  frameH: number,
  cornerRadius: number,
): void {
  const plateSpan = vp.railThickness * 1.42;
  const midPlateHalfW = vp.railThickness * 0.85;
  const railT = vp.railThickness;

  const makeBrassGradient = (x0: number, y0: number, x1: number, y1: number) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, "#f9eac0");
    g.addColorStop(0.24, "#e2bf78");
    g.addColorStop(0.48, "#fff2ca");
    g.addColorStop(0.72, "#a97e3b");
    g.addColorStop(1, "#6f4d1b");
    return g;
  };

  const drawBrassPin = (px: number, py: number, radius: number) => {
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(56, 36, 10, 0.6)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(px - radius * 0.25, py - radius * 0.25, radius * 0.55, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 245, 210, 0.65)";
    ctx.fill();
  };

  // Clip brass castings cleanly to the outer rounded table frame
  ctx.save();
  drawRoundedRectPath(ctx, frameX, frameY, frameW, frameH, cornerRadius);
  ctx.clip();

  // 4 Corner L-plates hugging the mahogany frame corners (brushed cast brass with inner bevel & pins)
  const corners = [
    { x: frameX, y: frameY, sx: 1, sy: 1 },
    { x: frameX + frameW, y: frameY, sx: -1, sy: 1 },
    { x: frameX, y: frameY + frameH, sx: 1, sy: -1 },
    { x: frameX + frameW, y: frameY + frameH, sx: -1, sy: -1 },
  ];

  const pinR = Math.max(1.4, railT * 0.065);
  for (const c of corners) {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(c.sx, c.sy);

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(plateSpan, 0);
    ctx.lineTo(plateSpan - railT * 0.14, railT * 1.04);
    ctx.quadraticCurveTo(railT * 0.92, railT * 0.92, railT * 1.04, plateSpan - railT * 0.14);
    ctx.lineTo(0, plateSpan);
    ctx.closePath();

    ctx.fillStyle = makeBrassGradient(0, 0, plateSpan, plateSpan);
    ctx.fill();
    ctx.strokeStyle = "rgba(42, 24, 6, 0.62)";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Inner specular bevel rim along the brass casting
    ctx.beginPath();
    ctx.moveTo(plateSpan - 3, 2.5);
    ctx.lineTo(plateSpan - railT * 0.14 - 2.5, railT * 1.04 - 2);
    ctx.quadraticCurveTo(railT * 0.9, railT * 0.9, railT * 1.04 - 2, plateSpan - railT * 0.14 - 2.5);
    ctx.lineTo(2.5, plateSpan - 3);
    ctx.strokeStyle = "rgba(255, 246, 206, 0.5)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Countersunk brass mounting pins
    drawBrassPin(plateSpan * 0.78, railT * 0.46, pinR);
    drawBrassPin(railT * 0.46, plateSpan * 0.78, pinR);

    ctx.restore();
  }

  // 2 Middle pocket brass saddle plates on top & bottom rails
  const midX = frameX + frameW * 0.5;
  const middlePlates = [
    { y: frameY, sy: 1 },
    { y: frameY + frameH, sy: -1 },
  ];
  for (const mp of middlePlates) {
    ctx.save();
    ctx.translate(midX, mp.y);
    ctx.scale(1, mp.sy);

    ctx.beginPath();
    ctx.moveTo(-midPlateHalfW, 0);
    ctx.lineTo(midPlateHalfW, 0);
    ctx.lineTo(midPlateHalfW * 0.84, railT * 1.02);
    ctx.lineTo(-midPlateHalfW * 0.84, railT * 1.02);
    ctx.closePath();

    ctx.fillStyle = makeBrassGradient(-midPlateHalfW, 0, midPlateHalfW, railT);
    ctx.fill();
    ctx.strokeStyle = "rgba(42, 24, 6, 0.62)";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Top brushed highlight line & mounting pins
    ctx.beginPath();
    ctx.moveTo(-midPlateHalfW + 3, 2.2);
    ctx.lineTo(midPlateHalfW - 3, 2.2);
    ctx.strokeStyle = "rgba(255, 246, 206, 0.52)";
    ctx.lineWidth = 1;
    ctx.stroke();

    drawBrassPin(-midPlateHalfW * 0.64, railT * 0.48, pinR);
    drawBrassPin(midPlateHalfW * 0.64, railT * 0.48, pinR);

    ctx.restore();
  }

  ctx.restore();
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
  const cornerRadius = vp.railThickness * 0.62;

  const cushionX = vp.playLeft - vp.cushionThickness;
  const cushionY = vp.playTop - vp.cushionThickness;
  const cushionW = vp.playWidth + vp.cushionThickness * 2;
  const cushionH = vp.playHeight + vp.cushionThickness * 2;

  // 1. Ambient drop shadow behind the entire snooker table
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 14;
  drawRoundedRectPath(ctx, frameX, frameY, frameW, frameH, cornerRadius);
  ctx.fillStyle = "#3a190a";
  ctx.fill();
  ctx.restore();

  // 2. Playing baize cloth extending cleanly into all 6 pocket mouths
  const clothGrad = ctx.createRadialGradient(
    vp.playLeft + vp.playWidth * 0.5,
    vp.playTop + vp.playHeight * 0.5,
    vp.playHeight * 0.12,
    vp.playLeft + vp.playWidth * 0.5,
    vp.playTop + vp.playHeight * 0.5,
    vp.playWidth * 0.72,
  );
  clothGrad.addColorStop(0, "#1c8a52");
  clothGrad.addColorStop(0.68, "#167646");
  clothGrad.addColorStop(1, "#0f5e36");
  ctx.fillStyle = clothGrad;
  ctx.fillRect(cushionX, cushionY, cushionW, cushionH);
  drawClothGrain(ctx, cushionX, cushionY, cushionW, cushionH);

  // Subtle dark slate-fall shading inside each pocket mouth beneath the cushions
  for (const pocket of geometry.pockets) {
    const p = worldToCanvas(pocket.x, pocket.y, vp);
    const shadeR = pocket.dropRadius * 1.45 * vp.scale;
    const fallShade = ctx.createRadialGradient(p.x, p.y, shadeR * 0.25, p.x, p.y, shadeR);
    fallShade.addColorStop(0, "rgba(2, 6, 4, 0.92)");
    fallShade.addColorStop(0.65, "rgba(4, 18, 11, 0.45)");
    fallShade.addColorStop(1, "rgba(4, 18, 11, 0)");
    ctx.fillStyle = fallShade;
    ctx.beginPath();
    ctx.arc(p.x, p.y, shadeR, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Six seamless sculpted cushions with smooth rounded snooker jaws and cloth drop shadow
  const rCornerPx = table.cornerJawRadius * vp.scale;
  const rMidPx = table.middleJawRadius * vp.scale;

  // Segment jaw radii & corner flags matching buildTableGeometry segment order:
  // [top-left, top-right, bottom-left, bottom-right, left, right]
  const segmentJawSpecs: readonly {
    readonly rA: number;
    readonly rB: number;
    readonly cornerA: boolean;
    readonly cornerB: boolean;
  }[] = [
    { rA: rCornerPx, rB: rMidPx, cornerA: true, cornerB: false },
    { rA: rMidPx, rB: rCornerPx, cornerA: false, cornerB: true },
    { rA: rCornerPx, rB: rMidPx, cornerA: true, cornerB: false },
    { rA: rMidPx, rB: rCornerPx, cornerA: false, cornerB: true },
    { rA: rCornerPx, rB: rCornerPx, cornerA: true, cornerB: true },
    { rA: rCornerPx, rB: rCornerPx, cornerA: true, cornerB: true },
  ];

  ctx.save();
  ctx.beginPath();
  ctx.rect(cushionX, cushionY, cushionW, cushionH);
  ctx.clip();

  geometry.segments.forEach((seg, idx) => {
    const a = worldToCanvas(seg.ax, seg.ay, vp);
    const b = worldToCanvas(seg.bx, seg.by, vp);
    const spec = segmentJawSpecs[idx];

    buildSculptedCushionPath(
      ctx,
      a.x,
      a.y,
      b.x,
      b.y,
      seg.nx,
      seg.ny,
      spec.rA,
      spec.rB,
      spec.cornerA,
      spec.cornerB,
      vp.cushionThickness,
    );

    // Directional 3D cushion slope shading with crisp taut rubber nose edge
    const grad = ctx.createLinearGradient(
      a.x - seg.nx * vp.cushionThickness,
      a.y - seg.ny * vp.cushionThickness,
      a.x,
      a.y,
    );
    grad.addColorStop(0, "#08381f");
    grad.addColorStop(0.55, "#11663b");
    grad.addColorStop(0.9, "#1c8a51");
    grad.addColorStop(1, "#0a3f23");

    // Pass 1: Wide soft ambient occlusion shadow cast onto baize (follows curved jaws seamlessly)
    ctx.save();
    ctx.shadowColor = "rgba(2, 14, 8, 0.38)";
    ctx.shadowBlur = Math.max(8, vp.scale * 0.024);
    ctx.shadowOffsetX = seg.nx * Math.max(2.5, vp.scale * 0.008);
    ctx.shadowOffsetY = seg.ny * Math.max(2.5, vp.scale * 0.008);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Pass 2: Tight crisp contact shadow right under the taut cushion nose
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.52)";
    ctx.shadowBlur = Math.max(3, vp.scale * 0.009);
    ctx.shadowOffsetX = seg.nx * Math.max(1, vp.scale * 0.0035);
    ctx.shadowOffsetY = seg.ny * Math.max(1, vp.scale * 0.0035);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Crisp nose edge line directly along the exact physical collision plane
    ctx.strokeStyle = "rgba(7, 34, 19, 0.72)";
    ctx.lineWidth = Math.max(1, vp.scale * 0.003);
    ctx.stroke();

    // Subtle top ridge specular just behind the cushion nose
    ctx.beginPath();
    ctx.moveTo(a.x - seg.nx * 2, a.y - seg.ny * 2);
    ctx.lineTo(b.x - seg.nx * 2, b.y - seg.ny * 2);
    ctx.strokeStyle = "rgba(185, 255, 215, 0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();
  });
  ctx.restore();

  // 4. Outer mahogany wood-grain rail frame
  drawWoodRailGrain(
    ctx,
    frameX,
    frameY,
    frameW,
    frameH,
    cornerRadius,
    cushionX,
    cushionY,
    cushionW,
    cushionH,
  );

  // 5. Integrated brushed-brass corner & middle pocket castings
  drawBrassPocketCastings(ctx, vp, frameX, frameY, frameW, frameH, cornerRadius);

  // 6. Deep shadowed pocket openings nested cleanly inside the brass castings & curved jaws
  for (const pocket of geometry.pockets) {
    const p = worldToCanvas(pocket.x, pocket.y, vp);
    const wellR = pocket.visualRadius * 1.06 * vp.scale;

    // Dark leather pocket rim
    ctx.beginPath();
    ctx.arc(p.x, p.y, wellR * 1.08, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(24, 15, 8, 0.9)";
    ctx.fill();

    // Deep pocket cavity with soft 3D inner shadow
    ctx.beginPath();
    ctx.arc(p.x, p.y, wellR, 0, Math.PI * 2);
    const wellGrad = ctx.createRadialGradient(
      p.x + wellR * 0.12,
      p.y + wellR * 0.12,
      wellR * 0.1,
      p.x,
      p.y,
      wellR,
    );
    wellGrad.addColorStop(0, "#050706");
    wellGrad.addColorStop(0.75, "#101311");
    wellGrad.addColorStop(1, "#261c14");
    ctx.fillStyle = wellGrad;
    ctx.fill();
  }

  // 7. Baulk line, D-Zone & official spots
  const baulkX = vp.playLeft + table.baulkLineX * vp.scale;
  const centerY = vp.playTop + table.height * 0.5 * vp.scale;
  const dRadiusPx = table.dZoneRadius * vp.scale;

  ctx.save();
  ctx.strokeStyle = "rgba(241, 248, 243, 0.58)";
  ctx.lineWidth = Math.max(1, vp.scale * 0.0038);

  ctx.beginPath();
  ctx.moveTo(baulkX, vp.playTop);
  ctx.lineTo(baulkX, vp.playTop + vp.playHeight);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(baulkX, centerY, dRadiusPx, Math.PI * 0.5, Math.PI * 1.5, false);
  ctx.stroke();

  const spots = getTableSpots(table);
  const spotList = [spots.brown, spots.blue, spots.pink, spots.black];
  ctx.fillStyle = "rgba(241, 248, 243, 0.58)";
  for (const spot of spotList) {
    const pos = worldToCanvas(spot.x, spot.y, vp);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, Math.max(1.8, vp.scale * 0.0055), 0, Math.PI * 2);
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

    const visibility = -rotated.z;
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
  cueBallStyle: CueBallStyle,
): void {
  if (ball.potted) {
    return;
  }

  const pos = worldToCanvas(ball.x, ball.y, vp);
  const palette = BALL_COLORS[ball.kind];

  // Overhead canopy light sits centered above the table; cast shadow drifts softly outward from center
  const tableCenterX = vp.playLeft + vp.playWidth * 0.5;
  const tableCenterY = vp.playTop + vp.playHeight * 0.5;
  const relX = (pos.x - tableCenterX) / (vp.playWidth * 0.5);
  const relY = (pos.y - tableCenterY) / (vp.playHeight * 0.5);
  const castX = pos.x + relX * radiusPx * 0.16;
  const castY = pos.y + relY * radiusPx * 0.16 + radiusPx * 0.06;

  // 1. Soft feathered directional cast shadow (no hard edge -> never looks detached/floating)
  const castRadius = radiusPx * 1.32;
  const castGrad = ctx.createRadialGradient(castX, castY, radiusPx * 0.35, castX, castY, castRadius);
  castGrad.addColorStop(0, "rgba(0, 0, 0, 0.34)");
  castGrad.addColorStop(0.58, "rgba(0, 0, 0, 0.18)");
  castGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.beginPath();
  ctx.arc(castX, castY, castRadius, 0, Math.PI * 2);
  ctx.fillStyle = castGrad;
  ctx.fill();

  // 2. Zero-offset tight contact occlusion shadow directly beneath the ball (grounds ball to cloth)
  const contactRadius = radiusPx * 1.12;
  const contactGrad = ctx.createRadialGradient(
    pos.x,
    pos.y,
    radiusPx * 0.65,
    pos.x,
    pos.y,
    contactRadius,
  );
  contactGrad.addColorStop(0, "rgba(0, 0, 0, 0.62)");
  contactGrad.addColorStop(0.55, "rgba(0, 0, 0, 0.34)");
  contactGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, contactRadius, 0, Math.PI * 2);
  ctx.fillStyle = contactGrad;
  ctx.fill();

  // 3. 3D sphere shading keeping vibrant true ball color across the crown with gentle outer rim shading
  const lightX = pos.x - relX * radiusPx * 0.1 - radiusPx * 0.16;
  const lightY = pos.y - relY * radiusPx * 0.1 - radiusPx * 0.18;
  const bodyGrad = ctx.createRadialGradient(lightX, lightY, radiusPx * 0.08, pos.x, pos.y, radiusPx);
  bodyGrad.addColorStop(0, palette.highlight);
  bodyGrad.addColorStop(0.62, palette.base);
  bodyGrad.addColorStop(0.88, palette.shade);
  bodyGrad.addColorStop(1, palette.rim);

  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // Very subtle green baize bounce light near the lower perimeter without muddying ball hue
  ctx.save();
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
  ctx.clip();
  const bounceGrad = ctx.createRadialGradient(
    pos.x,
    pos.y + radiusPx * 0.72,
    radiusPx * 0.1,
    pos.x,
    pos.y + radiusPx * 0.6,
    radiusPx * 0.75,
  );
  bounceGrad.addColorStop(0, "rgba(26, 132, 76, 0.06)");
  bounceGrad.addColorStop(1, "rgba(26, 132, 76, 0)");
  ctx.fillStyle = bounceGrad;
  ctx.fillRect(pos.x - radiusPx, pos.y - radiusPx, radiusPx * 2, radiusPx * 2);
  ctx.restore();

  // Optional 6-red-dot Aramith Pro Cup training cue ball driven by 3D quaternion attitude
  if (ball.kind === "cue" && cueBallStyle === "pro-cup") {
    drawProCupCueDots(ctx, ball, pos.x, pos.y, radiusPx);
  }

  // 4. Dual-layer phenolic resin overhead lamp highlight (soft canopy reflection + crisp glint)
  const softGlow = ctx.createRadialGradient(
    lightX,
    lightY,
    0,
    lightX,
    lightY,
    radiusPx * 0.42,
  );
  softGlow.addColorStop(0, ball.kind === "black" ? "rgba(255, 255, 255, 0.34)" : "rgba(255, 255, 255, 0.42)");
  softGlow.addColorStop(0.45, "rgba(255, 255, 255, 0.12)");
  softGlow.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.beginPath();
  ctx.arc(lightX, lightY, radiusPx * 0.42, 0, Math.PI * 2);
  ctx.fillStyle = softGlow;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(lightX - radiusPx * 0.04, lightY - radiusPx * 0.04, radiusPx * 0.12, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  ctx.fill();

  // Thin crisp dark contact rim to seat the sphere firmly on the cloth
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radiusPx - 0.3, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.28)";
  ctx.lineWidth = 0.75;
  ctx.stroke();
}

const STANDARD_GUIDE_MAX_METERS = 0.45;
const CUE_TANGENT_LINE_METERS = 0.36;
const CUSHION_REFLECT_LINE_METERS = 0.34;
const POCKET_LOUPE_SIZE_PX = 224;
const POCKET_LOUPE_ZOOM = 3.2;

const POCKET_LABELS: Record<PocketId, string> = {
  "top-left": "左上底袋",
  "top-middle": "上中袋",
  "top-right": "右上底袋",
  "bottom-left": "左下底袋",
  "bottom-middle": "下中袋",
  "bottom-right": "右下底袋",
};

function hasFullObjectGuideline(level: GuidelineLevel): boolean {
  return level === "beginner" || level === "practice";
}

function drawPostImpactCueTrail(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  trail: CuePostImpactTrail,
  radiusPx: number,
  invZoom: number,
  ballRadiusMeters: number,
): void {
  if (trail.points.length === 0) {
    return;
  }

  const canvasPts = trail.points.map((pt) => worldToCanvas(pt.x, pt.y, vp));
  const cumLen: number[] = [0];
  let totalArcLen = 0;
  for (let i = 1; i < canvasPts.length; i++) {
    const segLen = Math.hypot(
      canvasPts[i].x - canvasPts[i - 1].x,
      canvasPts[i].y - canvasPts[i - 1].y,
    );
    totalArcLen += segLen;
    cumLen.push(totalArcLen);
  }

  const isTruncated =
    trail.endReason === "cushion-limit" ||
    trail.endReason === "distance-limit" ||
    trail.endReason === "step-limit";

  ctx.save();
  ctx.setLineDash([]);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (canvasPts.length >= 2 && totalArcLen > 1e-6) {
    if (isTruncated) {
      // Truncated preview: fade under-glow and main curve synchronously along arc length
      const computeFade = (i: number): number => {
        const midRatio = (cumLen[i] + cumLen[i + 1]) * 0.5 / totalArcLen;
        return midRatio <= 0.55 ? 1 : 1 - ((midRatio - 0.55) / 0.45) * (1 - 0.1 / 0.86);
      };

      ctx.lineWidth = 4.6 * invZoom;
      for (let i = 0; i < canvasPts.length - 1; i++) {
        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.22 * computeFade(i)).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(canvasPts[i].x, canvasPts[i].y);
        ctx.lineTo(canvasPts[i + 1].x, canvasPts[i + 1].y);
        ctx.stroke();
      }

      ctx.lineWidth = 2.0 * invZoom;
      for (let i = 0; i < canvasPts.length - 1; i++) {
        ctx.strokeStyle = `rgba(125, 211, 252, ${(0.86 * computeFade(i)).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(canvasPts[i].x, canvasPts[i].y);
        ctx.lineTo(canvasPts[i + 1].x, canvasPts[i + 1].y);
        ctx.stroke();
      }
    } else {
      // Soft sky-cyan under-glow for readability over the green baize
      ctx.beginPath();
      ctx.moveTo(canvasPts[0].x, canvasPts[0].y);
      for (let i = 1; i < canvasPts.length; i++) {
        ctx.lineTo(canvasPts[i].x, canvasPts[i].y);
      }
      ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
      ctx.lineWidth = 4.6 * invZoom;
      ctx.stroke();

      // Arc-length fading main trajectory curve
      ctx.lineWidth = 2.0 * invZoom;
      for (let i = 0; i < canvasPts.length - 1; i++) {
        const midRatio = (cumLen[i] + cumLen[i + 1]) * 0.5 / totalArcLen;
        const alpha = 0.9 - midRatio * (0.9 - 0.58);
        ctx.strokeStyle = `rgba(125, 211, 252, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(canvasPts[i].x, canvasPts[i].y);
        ctx.lineTo(canvasPts[i + 1].x, canvasPts[i + 1].y);
        ctx.stroke();
      }
    }
  }

  const endPt = canvasPts[canvasPts.length - 1];
  if (trail.endReason === "settled") {
    if (trail.totalLengthMeters < ballRadiusMeters * 0.6) {
      // In-place stun stop: compact cyan inner ring + center dot
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, radiusPx * 0.62, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.94)";
      ctx.lineWidth = 1.9 * invZoom;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, Math.max(1.5, 2.4 * invZoom), 0, Math.PI * 2);
      ctx.fillStyle = "#e0f2fe";
      ctx.fill();
    } else {
      // Normal settled cue-ball rest position: ball-sized dashed outline + center dot
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, radiusPx, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(56, 189, 248, 0.1)";
      ctx.fill();
      ctx.setLineDash([3.5 * invZoom, 2.5 * invZoom]);
      ctx.strokeStyle = "rgba(125, 211, 252, 0.88)";
      ctx.lineWidth = 1.55 * invZoom;
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, Math.max(1.5, 2.2 * invZoom), 0, Math.PI * 2);
      ctx.fillStyle = "#e0f2fe";
      ctx.fill();
    }
  } else if (trail.endReason === "potted") {
    // Scratch warning ring + small × marker
    ctx.beginPath();
    ctx.arc(endPt.x, endPt.y, radiusPx * 0.78, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(248, 113, 113, 0.14)";
    ctx.fill();
    ctx.strokeStyle = "rgba(248, 113, 113, 0.95)";
    ctx.lineWidth = 1.9 * invZoom;
    ctx.stroke();

    const half = radiusPx * 0.34;
    ctx.beginPath();
    ctx.moveTo(endPt.x - half, endPt.y - half);
    ctx.lineTo(endPt.x + half, endPt.y + half);
    ctx.moveTo(endPt.x + half, endPt.y - half);
    ctx.lineTo(endPt.x - half, endPt.y + half);
    ctx.strokeStyle = "#fecaca";
    ctx.lineWidth = 1.7 * invZoom;
    ctx.stroke();
  }

  ctx.restore();
}

function drawGuidelines(
  ctx: CanvasRenderingContext2D,
  cueBall: BallSnapshot,
  radiusPx: number,
  ballRadiusMeters: number,
  vp: TableViewport,
  aim: AimVisualState,
  zoom: number,
): void {
  if (aim.guidelineLevel === "hardcore") {
    return;
  }

  const origin = worldToCanvas(cueBall.x, cueBall.y, vp);
  const dirX = Math.cos(aim.angleRad);
  const dirY = Math.sin(aim.angleRad);
  const preview = aim.preview;
  const invZoom = 1 / Math.max(1, zoom);

  const primaryColor = aim.isLocked ? "rgba(250, 204, 21, 0.88)" : "rgba(255, 255, 255, 0.68)";
  const ghostStroke = aim.isLocked ? "rgba(250, 204, 21, 0.9)" : "rgba(255, 255, 255, 0.76)";

  // 1. Primary cue line
  const maxMeters =
    aim.guidelineLevel === "standard"
      ? Math.min(STANDARD_GUIDE_MAX_METERS, preview?.travelDistance ?? STANDARD_GUIDE_MAX_METERS)
      : (preview?.travelDistance ?? 2.5);
  const lineEndWorldX = cueBall.x + dirX * maxMeters;
  const lineEndWorldY = cueBall.y + dirY * maxMeters;
  const lineEnd = worldToCanvas(lineEndWorldX, lineEndWorldY, vp);

  ctx.save();
  ctx.setLineDash(aim.isLocked ? [7 * invZoom, 4 * invZoom] : [5 * invZoom, 5 * invZoom]);
  ctx.strokeStyle = primaryColor;
  ctx.lineWidth = (aim.isLocked ? 1.7 : 1.35) * invZoom;
  ctx.beginPath();
  ctx.moveTo(origin.x + dirX * (radiusPx + 2 * invZoom), origin.y + dirY * (radiusPx + 2 * invZoom));
  ctx.lineTo(lineEnd.x, lineEnd.y);
  ctx.stroke();

  if (!preview) {
    ctx.restore();
    return;
  }

  // 2. Ghost Ball circle (shown in both practice and standard tiers)
  const ghost = worldToCanvas(preview.ghostX, preview.ghostY, vp);
  ctx.setLineDash([4 * invZoom, 3 * invZoom]);
  ctx.strokeStyle = ghostStroke;
  ctx.lineWidth = 1.35 * invZoom;
  ctx.beginPath();
  ctx.arc(ghost.x, ghost.y, radiusPx, 0, Math.PI * 2);
  ctx.stroke();

  // Tiny center dot inside the Ghost Ball
  ctx.setLineDash([]);
  ctx.fillStyle = ghostStroke;
  ctx.beginPath();
  ctx.arc(ghost.x, ghost.y, Math.max(1.5, 2.2 * invZoom), 0, Math.PI * 2);
  ctx.fill();

  // 3. Beginner / Practice tier extras: object ball separation path + post-impact trail or cue 90-deg tangent (or cushion reflection)
  if (hasFullObjectGuideline(aim.guidelineLevel)) {
    if (preview.hit.kind === "ball") {
      const objStart = worldToCanvas(preview.hit.ballX, preview.hit.ballY, vp);
      const objEnd = worldToCanvas(preview.hit.objectEndX, preview.hit.objectEndY, vp);

      // Full-length object ball separation line extending to its actual pocket/cushion/blocking endpoint
      const isPotAligned = preview.hit.intendedPocket?.alignedToPot ?? false;
      ctx.strokeStyle = isPotAligned
        ? "rgba(74, 222, 128, 0.94)"
        : "rgba(134, 239, 172, 0.85)";
      ctx.lineWidth = (isPotAligned ? 2.0 : 1.7) * invZoom;
      ctx.setLineDash([6 * invZoom, 3 * invZoom]);
      ctx.beginPath();
      ctx.moveTo(objStart.x, objStart.y);
      ctx.lineTo(objEnd.x, objEnd.y);
      ctx.stroke();

      if (aim.guidelineLevel === "beginner") {
        // Beginner tier replaces the ideal 90-deg tangent with real 2.5D post-impact cue trajectory
        if (aim.postImpactCueTrail) {
          drawPostImpactCueTrail(
            ctx,
            vp,
            aim.postImpactCueTrail,
            radiusPx,
            invZoom,
            ballRadiusMeters,
          );
        }
      } else {
        // Practice tier cue ball tangent line (suppress on near-dead-straight hits where cue stops cleanly)
        const alignment = Math.abs(dirX * preview.hit.objectDirX + dirY * preview.hit.objectDirY);
        if (alignment < 0.996) {
          const tanEnd = worldToCanvas(
            preview.ghostX + preview.hit.cueTangentDirX * CUE_TANGENT_LINE_METERS,
            preview.ghostY + preview.hit.cueTangentDirY * CUE_TANGENT_LINE_METERS,
            vp,
          );
          ctx.strokeStyle = "rgba(125, 211, 252, 0.8)";
          ctx.lineWidth = 1.4 * invZoom;
          ctx.setLineDash([4 * invZoom, 4 * invZoom]);
          ctx.beginPath();
          ctx.moveTo(ghost.x, ghost.y);
          ctx.lineTo(tanEnd.x, tanEnd.y);
          ctx.stroke();
        }
      }
    } else if (preview.hit.kind === "cushion") {
      // Geometric cushion reflection guide precomputed by core aim preview
      const refEnd = worldToCanvas(
        preview.ghostX + preview.hit.reflectDirX * CUSHION_REFLECT_LINE_METERS,
        preview.ghostY + preview.hit.reflectDirY * CUSHION_REFLECT_LINE_METERS,
        vp,
      );
      ctx.strokeStyle = "rgba(148, 163, 184, 0.72)";
      ctx.lineWidth = 1.3 * invZoom;
      ctx.setLineDash([4 * invZoom, 4 * invZoom]);
      ctx.beginPath();
      ctx.moveTo(ghost.x, ghost.y);
      ctx.lineTo(refEnd.x, refEnd.y);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawCueAndAim(
  ctx: CanvasRenderingContext2D,
  cueBall: BallSnapshot,
  radiusPx: number,
  ballRadiusMeters: number,
  vp: TableViewport,
  aim: AimVisualState,
  zoom: number,
): void {
  drawGuidelines(ctx, cueBall, radiusPx, ballRadiusMeters, vp, aim, zoom);

  const origin = worldToCanvas(cueBall.x, cueBall.y, vp);
  const visualPower = aim.isLocked ? aim.power : 0;
  const pullbackPx = visualPower * Math.min(vp.playWidth * 0.12, 110);
  const tipDistancePx = radiusPx + 10 + pullbackPx;
  const cueLength = Math.min(vp.playWidth * 0.36, 360);

  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.rotate(aim.angleRad + Math.PI);

  ctx.beginPath();
  ctx.moveTo(tipDistancePx, 2);
  ctx.lineTo(tipDistancePx + cueLength, 4.5);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.32)";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();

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

  ctx.beginPath();
  ctx.moveTo(tipDistancePx + 10, 0);
  ctx.lineTo(tipDistancePx + cueLength * 0.68, 0);
  ctx.strokeStyle = "#e6cfa3";
  ctx.lineWidth = 4.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tipDistancePx + cueLength * 0.68, 0);
  ctx.lineTo(tipDistancePx + cueLength, 0);
  ctx.strokeStyle = "#261c15";
  ctx.lineWidth = 6.2;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.restore();
}

function drawCushionImpacts(
  ctx: CanvasRenderingContext2D,
  impacts: readonly CushionImpactVisual[],
  snapshot: TableRenderSnapshot,
  radiusPx: number,
  vp: TableViewport,
  nowMs: number,
): void {
  const ballR = snapshot.table.ballRadius;

  for (const impact of impacts) {
    const age = nowMs - impact.createdAtMs;
    if (age < 0 || age >= impact.durationMs) {
      continue;
    }

    const life = 1 - age / impact.durationMs;
    const hitCanvas = worldToCanvas(impact.contactX, impact.contactY, vp);

    // 1. Subtle stiff steel-backed rubber micro-compression crease (only noticeable on firm hits;
    // real snooker cushions compress ~1-2mm max and never look like a soft trampoline)
    if (impact.intensity > 0.28) {
      const firmFactor = Math.min(1, (impact.intensity - 0.28) / 0.72);
      const tangentAngle = Math.atan2(impact.nx, -impact.ny);
      const creaseHalfLen = radiusPx * (0.65 + firmFactor * 0.35);
      const creaseDepth = Math.min(2.2, radiusPx * (0.04 + firmFactor * 0.065) * life);

      ctx.save();
      ctx.translate(hitCanvas.x, hitCanvas.y);
      ctx.rotate(tangentAngle);
      ctx.beginPath();
      ctx.rect(-creaseHalfLen - 2, 0, (creaseHalfLen + 2) * 2, creaseDepth + 3);
      ctx.clip();

      ctx.beginPath();
      ctx.moveTo(-creaseHalfLen, 0);
      ctx.quadraticCurveTo(0, creaseDepth * 1.4, creaseHalfLen, 0);
      ctx.strokeStyle = `rgba(3, 18, 9, ${(0.42 * life * firmFactor).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, radiusPx * 0.09);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Single-frame subtle motion trail on very fast impacts only (avoids cartoon ghost-ball bounce)
    if (age <= 18 && impact.intensity > 0.4) {
      const ball = snapshot.balls.find((b) => b.id === impact.ballId && !b.potted);
      if (ball) {
        const tangentCenter = worldToCanvas(
          impact.contactX + impact.nx * ballR,
          impact.contactY + impact.ny * ballR,
          vp,
        );
        const curCenter = worldToCanvas(ball.x, ball.y, vp);
        const gapPx = Math.hypot(curCenter.x - tangentCenter.x, curCenter.y - tangentCenter.y);

        if (gapPx > radiusPx * 0.65 && gapPx < radiusPx * 5) {
          const palette = BALL_COLORS[impact.ballKind];
          const trailAlpha = Math.min(0.16, (1 - age / 18) * 0.16 * impact.intensity);

          ctx.save();
          const blurGrad = ctx.createLinearGradient(
            tangentCenter.x,
            tangentCenter.y,
            curCenter.x,
            curCenter.y,
          );
          blurGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
          blurGrad.addColorStop(0.45, palette.base);
          blurGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
          ctx.globalAlpha = trailAlpha;
          ctx.strokeStyle = blurGrad;
          ctx.lineWidth = radiusPx * 1.45;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(tangentCenter.x, tangentCenter.y);
          ctx.lineTo(curCenter.x, curCenter.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }
}

function drawPocketLoupeInset(
  ctx: CanvasRenderingContext2D,
  staticTableCanvas: HTMLCanvasElement,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  aim: AimVisualState,
  cueBallStyle: CueBallStyle,
): void {
  const hit = aim.preview?.hit;
  if (!hit || hit.kind !== "ball" || !hit.intendedPocket) {
    return;
  }

  const pocket = hit.intendedPocket;
  const size = Math.min(POCKET_LOUPE_SIZE_PX, Math.floor(Math.min(vp.canvasWidth, vp.canvasHeight) * 0.34));
  const margin = 18;
  const boxX = vp.canvasWidth - size - margin;
  const boxY = margin;
  const cornerR = 14;
  const boxCenterX = boxX + size * 0.5;
  const boxCenterY = boxY + size * 0.5;

  // Focus slightly inward from pocket center so both curved jaws and the incoming line fill the inset clearly
  const tableMidX = snapshot.table.width * 0.5;
  const tableMidY = snapshot.table.height * 0.5;
  const toCenterX = tableMidX - pocket.x;
  const toCenterY = tableMidY - pocket.y;
  const toCenterLen = Math.hypot(toCenterX, toCenterY);
  const biasMeters = 0.045;
  const focusWorldX = pocket.x + (toCenterLen > 1e-6 ? (toCenterX / toCenterLen) * biasMeters : 0);
  const focusWorldY = pocket.y + (toCenterLen > 1e-6 ? (toCenterY / toCenterLen) * biasMeters : 0);
  const focusCanvas = worldToCanvas(focusWorldX, focusWorldY, vp);

  // Outer drop shadow behind inset frame
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  drawRoundedRectPath(ctx, boxX, boxY, size, size, cornerR);
  ctx.fillStyle = "#090d10";
  ctx.fill();
  ctx.restore();

  // Clipped magnified pocket viewport
  ctx.save();
  drawRoundedRectPath(ctx, boxX, boxY, size, size, cornerR);
  ctx.clip();

  ctx.fillStyle = "#0a0f13";
  ctx.fillRect(boxX, boxY, size, size);

  ctx.save();
  ctx.translate(boxCenterX, boxCenterY);
  ctx.scale(POCKET_LOUPE_ZOOM, POCKET_LOUPE_ZOOM);
  ctx.translate(-focusCanvas.x, -focusCanvas.y);

  // Render zoomed static table + curved pocket jaws
  ctx.drawImage(staticTableCanvas, 0, 0, vp.canvasWidth, vp.canvasHeight);

  const radiusPx = snapshot.table.ballRadius * vp.scale;
  for (const ball of snapshot.balls) {
    drawBall(ctx, ball, radiusPx, vp, cueBallStyle);
  }

  // In beginner/practice modes, render the incoming object-ball guideline + destination ball outline at the pocket jaws
  if (hasFullObjectGuideline(aim.guidelineLevel)) {
    const invZoom = 1 / POCKET_LOUPE_ZOOM;
    const objStart = worldToCanvas(hit.ballX, hit.ballY, vp);
    const objEnd = worldToCanvas(hit.objectEndX, hit.objectEndY, vp);
    // Extend dashed ray slightly beyond contact so user can clearly see whether line aims left/right of jaws
    const extMeters = hit.objectTravelDistance + 0.25;
    const objExt = worldToCanvas(
      hit.ballX + hit.objectDirX * extMeters,
      hit.ballY + hit.objectDirY * extMeters,
      vp,
    );

    const lineColor = pocket.alignedToPot
      ? "rgba(74, 222, 128, 0.96)"
      : "rgba(250, 204, 21, 0.92)";

    // Extended faint reference ray beyond first jaw/cushion contact
    if (!pocket.alignedToPot) {
      ctx.setLineDash([4 * invZoom, 4 * invZoom]);
      ctx.strokeStyle = "rgba(250, 204, 21, 0.42)";
      ctx.lineWidth = 1.4 * invZoom;
      ctx.beginPath();
      ctx.moveTo(objEnd.x, objEnd.y);
      ctx.lineTo(objExt.x, objExt.y);
      ctx.stroke();
    }

    // Main incoming object ball separation line
    ctx.setLineDash([7 * invZoom, 3.5 * invZoom]);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.1 * invZoom;
    ctx.beginPath();
    ctx.moveTo(objStart.x, objStart.y);
    ctx.lineTo(objEnd.x, objEnd.y);
    ctx.stroke();

    // Dashed arrival ball silhouette showing exact ball clearance against the curved jaws
    ctx.setLineDash([4 * invZoom, 3 * invZoom]);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.6 * invZoom;
    ctx.beginPath();
    ctx.arc(objEnd.x, objEnd.y, radiusPx, 0, Math.PI * 2);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = lineColor;
    ctx.beginPath();
    ctx.arc(objEnd.x, objEnd.y, 2.5 * invZoom, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();

  // Bottom status bar inside the pocket loupe
  const footerH = 28;
  ctx.fillStyle = "rgba(8, 13, 17, 0.84)";
  ctx.fillRect(boxX, boxY + size - footerH, size, footerH);

  ctx.font = '600 12px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const statusText =
    hasFullObjectGuideline(aim.guidelineLevel)
      ? `${POCKET_LABELS[pocket.id]} · ${pocket.alignedToPot ? "线路入袋" : "偏离袋口"}`
      : `${POCKET_LABELS[pocket.id]} · ${POCKET_LOUPE_ZOOM.toFixed(1)}×`;
  ctx.fillStyle =
    hasFullObjectGuideline(aim.guidelineLevel)
      ? pocket.alignedToPot
        ? "#86efac"
        : "#fde047"
      : "#e2e8f0";
  ctx.fillText(statusText, boxCenterX, boxY + size - footerH * 0.5);

  ctx.restore();

  // Crisp glowing border around the inset frame
  ctx.save();
  drawRoundedRectPath(ctx, boxX, boxY, size, size, cornerR);
  ctx.strokeStyle =
    hasFullObjectGuideline(aim.guidelineLevel) && pocket.alignedToPot
      ? "rgba(74, 222, 128, 0.8)"
      : "rgba(250, 204, 21, 0.72)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawPlacementPreviewBall(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  preview: CuePlacementPreview,
  ballId: number,
  ballKind: BallKind,
  radiusPx: number,
  cueBallStyle: CueBallStyle,
): void {
  // Highlight any blocking balls when placement overlaps (< 2R + 0.5mm)
  if (!preview.isValid && preview.blockingBallIds.length > 0) {
    for (const blockId of preview.blockingBallIds) {
      const blocker = snapshot.balls.find((b) => b.id === blockId && !b.potted);
      if (!blocker) continue;
      const bp = worldToCanvas(blocker.x, blocker.y, vp);
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, radiusPx + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(239, 68, 68, 0.88)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  const pos = worldToCanvas(preview.x, preview.y, vp);
  if (preview.isValid) {
    const ghostBall: BallSnapshot = {
      id: ballId,
      kind: ballKind,
      points: 0,
      x: preview.x,
      y: preview.y,
      vx: 0,
      vy: 0,
      omegaX: 0,
      omegaY: 0,
      omegaZ: 0,
      quat: { w: 1, x: 0, y: 0, z: 0 },
      potted: false,
    };
    ctx.globalAlpha = 0.84;
    drawBall(ctx, ghostBall, radiusPx, vp, cueBallStyle);
    ctx.globalAlpha = 1;

    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radiusPx + 4, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(74, 222, 128, 0.92)";
    ctx.lineWidth = 1.9;
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radiusPx + 2, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(239, 68, 68, 0.36)";
    ctx.fill();
    ctx.strokeStyle = "rgba(239, 68, 68, 0.95)";
    ctx.lineWidth = 2.2;
    ctx.stroke();

    const cross = radiusPx * 0.48;
    ctx.beginPath();
    ctx.moveTo(pos.x - cross, pos.y - cross);
    ctx.lineTo(pos.x + cross, pos.y + cross);
    ctx.moveTo(pos.x + cross, pos.y - cross);
    ctx.lineTo(pos.x - cross, pos.y + cross);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawCuePlacementOverlay(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  preview: CuePlacementPreview,
  radiusPx: number,
  cueBallStyle: CueBallStyle,
): void {
  ctx.save();
  if (resolveCuePlacementArea(snapshot) === "d-zone") {
    const baulkCenter = worldToCanvas(snapshot.table.baulkLineX, snapshot.table.height * 0.5, vp);
    const dRadiusPx = snapshot.table.dZoneRadius * vp.scale;

    ctx.beginPath();
    ctx.arc(baulkCenter.x, baulkCenter.y, dRadiusPx, Math.PI * 0.5, Math.PI * 1.5, false);
    ctx.closePath();
    ctx.fillStyle = preview.isValid
      ? "rgba(74, 222, 128, 0.08)"
      : "rgba(239, 68, 68, 0.08)";
    ctx.fill();
    ctx.strokeStyle = preview.isValid
      ? "rgba(74, 222, 128, 0.65)"
      : "rgba(248, 113, 113, 0.72)";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  drawPlacementPreviewBall(ctx, vp, snapshot, preview, 0, "cue", radiusPx, cueBallStyle);
  ctx.restore();
}

function drawBallBadge(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  centerX: number,
  centerY: number,
  ringR: number,
  invZoom: number,
  label: string,
  fillStyle: string,
  strokeStyle: string,
  textColor: string,
): void {
  const fontSize = Math.max(9, 11 * invZoom);
  ctx.font = `600 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 6 * invZoom;
  const boxW = textW + padX * 2;
  const boxH = 18 * invZoom;
  const boxX = centerX - boxW * 0.5;
  const preferAbove = centerY - ringR - boxH - 5 * invZoom >= vp.playTop - vp.cushionThickness;
  const boxY = preferAbove
    ? centerY - ringR - boxH - 5 * invZoom
    : centerY + ringR + 5 * invZoom;

  drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, 5 * invZoom);
  ctx.fillStyle = fillStyle;
  ctx.fill();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 1.15 * invZoom;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, centerX, boxY + boxH * 0.5);
}

function drawColorTargetHighlight(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  highlighted: NonNullable<RuleVisualState["highlightedColor"]>,
  radiusPx: number,
  cameraZoom: number,
): void {
  const ball = snapshot.balls.find((b) => b.kind === highlighted.color && !b.potted);
  if (!ball) {
    return;
  }

  const pos = worldToCanvas(ball.x, ball.y, vp);
  const invZoom = 1 / Math.max(1, cameraZoom);
  const ringR = radiusPx + 5 * invZoom;

  ctx.save();
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, ringR, 0, Math.PI * 2);
  if (highlighted.source === "manual") {
    ctx.strokeStyle = "rgba(250, 204, 21, 0.96)";
    ctx.lineWidth = 2.4 * invZoom;
  } else if (highlighted.source === "auto") {
    ctx.setLineDash([5 * invZoom, 3 * invZoom]);
    ctx.strokeStyle = "rgba(250, 204, 21, 0.85)";
    ctx.lineWidth = 2 * invZoom;
  } else {
    ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ctx.lineWidth = 1.9 * invZoom;
  }
  ctx.stroke();
  ctx.setLineDash([]);

  const prefix =
    highlighted.source === "manual"
      ? "指球"
      : highlighted.source === "auto"
        ? "锁定"
        : "清彩";
  const label = `${prefix} · ${COLOR_LABELS_ZH[highlighted.color]}(${COLOR_POINTS[highlighted.color]})`;
  drawBallBadge(
    ctx,
    vp,
    pos.x,
    pos.y,
    ringR,
    invZoom,
    label,
    "rgba(8, 13, 17, 0.88)",
    highlighted.source === "clearance"
      ? "rgba(56, 189, 248, 0.7)"
      : "rgba(250, 204, 21, 0.75)",
    highlighted.source === "clearance" ? "#bae6fd" : "#fef08a",
  );
  ctx.restore();
}

function drawFreeBallOverlay(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  freeBall: NonNullable<RuleVisualState["freeBall"]>,
  radiusPx: number,
  cameraZoom: number,
): void {
  const invZoom = 1 / Math.max(1, cameraZoom);
  const awaitingNomination = freeBall.nominatedId === null;

  ctx.save();
  for (const ballId of freeBall.eligibleIds) {
    const ball = snapshot.balls.find((b) => b.id === ballId && !b.potted);
    if (!ball) {
      continue;
    }

    const pos = worldToCanvas(ball.x, ball.y, vp);
    const isSelected = ball.id === freeBall.nominatedId;
    const ringR = radiusPx + (isSelected ? 5.5 : 4.2) * invZoom;

    ctx.beginPath();
    ctx.arc(pos.x, pos.y, ringR, 0, Math.PI * 2);
    if (isSelected) {
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.96)";
      ctx.lineWidth = 2.6 * invZoom;
    } else if (awaitingNomination) {
      ctx.setLineDash([4.5 * invZoom, 3 * invZoom]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.92)";
      ctx.lineWidth = 2 * invZoom;
    } else {
      ctx.setLineDash([3.5 * invZoom, 3.5 * invZoom]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.42)";
      ctx.lineWidth = 1.4 * invZoom;
    }
    ctx.stroke();

    if (isSelected) {
      ctx.setLineDash([]);
      const label = `自由球 · ${ballKindLabelZh(ball.kind)} (按${freeBall.ballOnPoints}分)`;
      drawBallBadge(
        ctx,
        vp,
        pos.x,
        pos.y,
        ringR,
        invZoom,
        label,
        "rgba(6, 28, 22, 0.92)",
        "rgba(52, 211, 153, 0.85)",
        "#a7f3d0",
      );
    }
  }
  ctx.restore();
}

function drawShotTrails(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  cameraZoom: number,
): void {
  if (snapshot.lastShotTrail.length === 0) {
    return;
  }

  const invZoom = 1 / Math.max(1, cameraZoom);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const trail of snapshot.lastShotTrail) {
    if (trail.points.length < 2) {
      continue;
    }

    const isCue = trail.ballKind === "cue";
    const palette = BALL_COLORS[trail.ballKind];
    const startCanvas = worldToCanvas(trail.points[0].x, trail.points[0].y, vp);

    ctx.beginPath();
    ctx.moveTo(startCanvas.x, startCanvas.y);
    for (let i = 1; i < trail.points.length; i++) {
      const pt = worldToCanvas(trail.points[i].x, trail.points[i].y, vp);
      ctx.lineTo(pt.x, pt.y);
    }

    ctx.globalAlpha = isCue ? 0.62 : 0.56;
    ctx.strokeStyle = isCue ? "#fef9c3" : palette.highlight;
    ctx.lineWidth = (isCue ? 2.0 : 1.65) * invZoom;
    ctx.setLineDash(isCue ? [6 * invZoom, 4 * invZoom] : [4.5 * invZoom, 3.8 * invZoom]);
    ctx.stroke();

    // Small hollow origin ring showing where the ball stood before the shot
    ctx.setLineDash([]);
    ctx.globalAlpha = isCue ? 0.52 : 0.45;
    ctx.beginPath();
    ctx.arc(startCanvas.x, startCanvas.y, Math.max(2.5, 4.2 * invZoom), 0, Math.PI * 2);
    ctx.lineWidth = 1.2 * invZoom;
    ctx.stroke();
  }

  ctx.restore();
}

function drawFreeTableDragOverlay(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  drag: FreeTableDragVisual,
  radiusPx: number,
  cueBallStyle: CueBallStyle,
): void {
  ctx.save();
  drawPlacementPreviewBall(
    ctx,
    vp,
    snapshot,
    drag.preview,
    drag.ballId,
    drag.ballKind,
    radiusPx,
    cueBallStyle,
  );
  ctx.restore();
}

export function renderTableFrame(
  ctx: CanvasRenderingContext2D,
  staticTableCanvas: HTMLCanvasElement,
  vp: TableViewport,
  snapshot: TableRenderSnapshot,
  aim: AimVisualState,
  cueBallStyle: CueBallStyle = "classic",
  cushionImpacts: readonly CushionImpactVisual[] = [],
  nowMs: number = 0,
  camera?: Readonly<CameraState>,
  ruleVisuals?: RuleVisualState,
): void {
  ctx.save();
  ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);

  ctx.save();
  if (camera) {
    applyCameraTransform(ctx, vp, camera);
  }

  ctx.drawImage(staticTableCanvas, 0, 0, vp.canvasWidth, vp.canvasHeight);

  const radiusPx = snapshot.table.ballRadius * vp.scale;
  if (
    ruleVisuals?.showShotTrail &&
    snapshot.phase !== "SIMULATING" &&
    snapshot.lastShotTrail.length > 0
  ) {
    drawShotTrails(ctx, vp, snapshot, camera?.zoom ?? 1);
  }

  if (cushionImpacts.length > 0) {
    drawCushionImpacts(ctx, cushionImpacts, snapshot, radiusPx, vp, nowMs);
  }

  const draggingBallId = ruleVisuals?.dragPlacement?.ballId ?? null;
  for (const ball of snapshot.balls) {
    if (draggingBallId !== null && ball.id === draggingBallId && !ball.potted) {
      // Draw subtle original-position anchor ring while dragging this ball in free-table mode
      const origPos = worldToCanvas(ball.x, ball.y, vp);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(origPos.x, origPos.y, radiusPx, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
      continue;
    }
    drawBall(ctx, ball, radiusPx, vp, cueBallStyle);
  }

  if (snapshot.phase === "PLACING_CUE_BALL" && ruleVisuals?.placementPreview) {
    drawCuePlacementOverlay(
      ctx,
      vp,
      snapshot,
      ruleVisuals.placementPreview,
      radiusPx,
      cueBallStyle,
    );
  }

  if (snapshot.phase === "AIMING" && ruleVisuals?.dragPlacement) {
    drawFreeTableDragOverlay(
      ctx,
      vp,
      snapshot,
      ruleVisuals.dragPlacement,
      radiusPx,
      cueBallStyle,
    );
  }

  const awaitingFreeBallNomination =
    "rules" in snapshot
      ? snapshot.rules.isFreeBallActive && snapshot.rules.freeBallBallId === null
      : snapshot.match.isFreeBallActive && snapshot.match.freeBallBallId === null;
  const isDraggingBall = Boolean(ruleVisuals?.dragPlacement);

  if (snapshot.phase === "AIMING" && !isDraggingBall && ruleVisuals?.freeBall) {
    drawFreeBallOverlay(
      ctx,
      vp,
      snapshot,
      ruleVisuals.freeBall,
      radiusPx,
      camera?.zoom ?? 1,
    );
  } else if (snapshot.phase === "AIMING" && !isDraggingBall && ruleVisuals?.highlightedColor) {
    drawColorTargetHighlight(
      ctx,
      vp,
      snapshot,
      ruleVisuals.highlightedColor,
      radiusPx,
      camera?.zoom ?? 1,
    );
  }

  if (snapshot.phase === "AIMING" && !awaitingFreeBallNomination && !isDraggingBall && !aim.hidden) {
    const cueBall = snapshot.balls.find((b) => b.kind === "cue" && !b.potted);
    if (cueBall) {
      drawCueAndAim(ctx, cueBall, radiusPx, snapshot.table.ballRadius, vp, aim, camera?.zoom ?? 1);
    }
  }
  ctx.restore();

  // Synced magnified target pocket inset while Z-loupe is active during AIMING
  if (
    snapshot.phase === "AIMING" &&
    !awaitingFreeBallNomination &&
    !isDraggingBall &&
    !aim.hidden &&
    camera &&
    camera.zoom > 1.15
  ) {
    drawPocketLoupeInset(ctx, staticTableCanvas, vp, snapshot, aim, cueBallStyle);
  }

  ctx.restore();
}
