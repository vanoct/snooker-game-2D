import type { TableDimensions } from "../core/types";

export interface TableViewport {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly dpr: number;
  readonly scale: number;
  readonly playLeft: number;
  readonly playTop: number;
  readonly playWidth: number;
  readonly playHeight: number;
  readonly cushionThickness: number;
  readonly railThickness: number;
}

const CUSHION_WIDTH_METERS = 0.052;
const RAIL_WIDTH_METERS = 0.125;
const OUTER_FRAME_PAD_METERS = CUSHION_WIDTH_METERS + RAIL_WIDTH_METERS;

export function computeTableViewport(
  canvasWidth: number,
  canvasHeight: number,
  dpr: number,
  table: TableDimensions,
): TableViewport {
  const totalWorldWidth = table.width + OUTER_FRAME_PAD_METERS * 2;
  const totalWorldHeight = table.height + OUTER_FRAME_PAD_METERS * 2;

  // Fill 96% width / 94% height of the stage so the table reliably occupies 80%+ across 1280x720..1920x1080
  const usableWidth = Math.max(320, canvasWidth * 0.96);
  const usableHeight = Math.max(200, canvasHeight * 0.94);

  const scale = Math.min(usableWidth / totalWorldWidth, usableHeight / totalWorldHeight);
  const playWidth = table.width * scale;
  const playHeight = table.height * scale;
  const cushionThickness = CUSHION_WIDTH_METERS * scale;
  const railThickness = RAIL_WIDTH_METERS * scale;
  const outerPad = cushionThickness + railThickness;

  const extraH = Math.max(0, canvasHeight - (playHeight + outerPad * 2));

  return {
    canvasWidth,
    canvasHeight,
    dpr,
    scale,
    playLeft: (canvasWidth - playWidth) * 0.5,
    // Slightly upward center bias gives extra breathing room along the bottom HUD bar without clipping top rail
    playTop: outerPad + extraH * 0.42,
    playWidth,
    playHeight,
    cushionThickness,
    railThickness,
  };
}

export function worldToCanvas(
  x: number,
  y: number,
  vp: TableViewport,
): { readonly x: number; readonly y: number } {
  return {
    x: vp.playLeft + x * vp.scale,
    y: vp.playTop + y * vp.scale,
  };
}

export function canvasToWorld(
  px: number,
  py: number,
  vp: TableViewport,
): { readonly x: number; readonly y: number } {
  return {
    x: (px - vp.playLeft) / vp.scale,
    y: (py - vp.playTop) / vp.scale,
  };
}
