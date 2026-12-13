import type { AimPreview, BallSnapshot, TableDimensions } from "../core/types";
import { canvasToWorld, type TableViewport, worldToCanvas } from "./tableLayout";

export interface CameraState {
  zoom: number;
  focusX: number;
  focusY: number;
}

export const LOUPE_TARGET_ZOOM = 2.8;
const ZOOM_SMOOTH_RATE = 16;
const MIN_ACTIVE_ZOOM = 1.001;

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

function getCameraPivot(
  vp: TableViewport,
  camera: Readonly<CameraState>,
): {
  readonly focusX: number;
  readonly focusY: number;
  readonly centerX: number;
  readonly centerY: number;
} {
  const focus = worldToCanvas(camera.focusX, camera.focusY, vp);
  return {
    focusX: focus.x,
    focusY: focus.y,
    centerX: vp.canvasWidth * 0.5,
    centerY: vp.canvasHeight * 0.5,
  };
}

export function applyCameraTransform(
  ctx: CanvasRenderingContext2D,
  vp: TableViewport,
  camera: Readonly<CameraState>,
): void {
  if (camera.zoom <= MIN_ACTIVE_ZOOM) {
    return;
  }
  const pivot = getCameraPivot(vp, camera);
  ctx.translate(pivot.centerX, pivot.centerY);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-pivot.focusX, -pivot.focusY);
}

export function screenToWorldWithCamera(
  px: number,
  py: number,
  vp: TableViewport,
  camera: Readonly<CameraState>,
): { readonly x: number; readonly y: number } {
  if (camera.zoom <= MIN_ACTIVE_ZOOM) {
    return canvasToWorld(px, py, vp);
  }
  const pivot = getCameraPivot(vp, camera);
  const canvasX = (px - pivot.centerX) / camera.zoom + pivot.focusX;
  const canvasY = (py - pivot.centerY) / camera.zoom + pivot.focusY;
  return canvasToWorld(canvasX, canvasY, vp);
}
