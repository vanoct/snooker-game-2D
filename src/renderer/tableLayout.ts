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

const FRAME_MARGIN_METERS = 0.22;
const CUSHION_WIDTH_METERS = 0.052;
const RAIL_WIDTH_METERS = 0.125;

export function computeTableViewport(
  canvasWidth: number,
  canvasHeight: number,
  dpr: number,
  table: TableDimensions,
): TableViewport {
  const totalWorldWidth = table.width + FRAME_MARGIN_METERS * 2;
  const totalWorldHeight = table.height + FRAME_MARGIN_METERS * 2;

  const usableWidth = Math.max(320, canvasWidth * 0.94);
  const usableHeight = Math.max(200, canvasHeight * 0.92);

  const scale = Math.min(usableWidth / totalWorldWidth, usableHeight / totalWorldHeight);
  const playWidth = table.width * scale;
  const playHeight = table.height * scale;

  return {
    canvasWidth,
    canvasHeight,
    dpr,
    scale,
    playLeft: (canvasWidth - playWidth) * 0.5,
    playTop: (canvasHeight - playHeight) * 0.5,
    playWidth,
    playHeight,
    cushionThickness: CUSHION_WIDTH_METERS * scale,
    railThickness: RAIL_WIDTH_METERS * scale,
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
