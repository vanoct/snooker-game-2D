import type { AimPreview, BallSnapshot, TableDimensions } from "../core/types";
import { type TableViewport, worldToCanvas } from "./tableLayout";

export interface CameraState {
  zoom: number;
  focusX: number;
  focusY: number;
}

export const LOUPE_TARGET_ZOOM = 2.8;
const ZOOM_SMOOTH_RATE = 16;

export function createDefaultCamera(table: TableDimensions): CameraState {
  return {
    zoom: 1,
    focusX: table.width * 0.5,
    focusY: table.height * 0.5,
  };
}

export function resolveLoupeFocus(
  preview: AimPreview | null,
  cueBall: BallSnapshot | undefined,
  table: TableDimensions,
): { readonly x: number; readonly y: number } {
  let rawX = table.width * 0.5;
  let rawY = table.height * 0.5;

  if (preview) {
    if (preview.hit.kind === "ball") {
      // Center on the exact contact zone between ghost ball and target object ball
      rawX = preview.ghostX * 0.45 + preview.hit.ballX * 0.55;
      rawY = preview.ghostY * 0.45 + preview.hit.ballY * 0.55;
    } else if (preview.hit.kind === "cushion") {
      rawX = preview.hit.contactX;
      rawY = preview.hit.contactY;
    } else {
      rawX = preview.ghostX;
      rawY = preview.ghostY;
    }
  } else if (cueBall) {
    rawX = cueBall.x;
    rawY = cueBall.y;
  }

  return {
    x: Math.min(table.width, Math.max(0, rawX)),
    y: Math.min(table.height, Math.max(0, rawY)),
  };
}

export function stepCamera(
  camera: CameraState,
  targetZoom: number,
  targetFocusX: number,
  targetFocusY: number,
  dtSeconds: number,
): void {
  const alpha = 1 - Math.exp(-ZOOM_SMOOTH_RATE * Math.max(0, dtSeconds));
  camera.zoom += (targetZoom - camera.zoom) * alpha;
  camera.focusX += (targetFocusX - camera.focusX) * alpha;
  camera.focusY += (targetFocusY - camera.focusY) * alpha;

  if (Math.abs(camera.zoom - targetZoom) < 0.002) {
    camera.zoom = targetZoom;
  }
}

export function applyCameraTransform(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  camera: Readonly<CameraState>,
): void {
  if (camera.zoom <= 1.001) {
    return;
  }
  const focusCanvas = worldToCanvas(camera.focusX, camera.focusY, vp);
  const centerX = vp.canvasWidth * 0.5;
  const centerY = vp.canvasHeight * 0.5;

  ctx.translate(centerX, centerY);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-focusCanvas.x, -focusCanvas.y);
}

export function screenToWorldWithCamera(
  px: number,
  py: number,
  vp: TableViewport,
  camera: Readonly<CameraState>,
): { readonly x: number; readonly y: number } {
  let canvasX = px;
  let canvasY = py;

  if (camera.zoom > 1.001) {
    const focusCanvas = worldToCanvas(camera.focusX, camera.focusY, vp);
    const centerX = vp.canvasWidth * 0.5;
    const centerY = vp.canvasHeight * 0.5;
    canvasX = (px - centerX) / camera.zoom + focusCanvas.x;
    canvasY = (py - centerY) / camera.zoom + focusCanvas.y;
  }

  return {
    x: (canvasX - vp.playLeft) / vp.scale,
    y: (canvasY - vp.playTop) / vp.scale,
  };
}
