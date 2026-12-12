import type { PocketId, TableDimensions } from "./types";

export interface CushionSegment {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  /** Inward unit normal pointing toward the playing cloth */
  readonly nx: number;
  readonly ny: number;
}

export interface PocketJaw {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export interface PocketDropZone {
  readonly id: PocketId;
  readonly x: number;
  readonly y: number;
  readonly dropRadius: number;
  readonly visualRadius: number;
}

export interface TableGeometry {
  readonly segments: readonly CushionSegment[];
  readonly jaws: readonly PocketJaw[];
  readonly pockets: readonly PocketDropZone[];
  readonly cornerTangentOffset: number;
  readonly middleTangentHalfSpan: number;
}

/**
 * Builds water-tight WPBSA curved pocket jaw geometry strictly tangent to all 6 straight cushions.
 * Shared by both collision physics and Canvas rendering so visuals match physics 1:1.
 */
export function buildTableGeometry(table: TableDimensions): TableGeometry {
  const w = table.width;
  const h = table.height;
  const midX = w * 0.5;

  const rCorner = table.cornerJawRadius;
  const rMid = table.middleJawRadius;

  // Solve tangent offset along rail so diagonal gap between adjacent corner jaws equals cornerPocketMouth:
  // sqrt(2) * (offset + rCorner) - 2 * rCorner = cornerPocketMouth
  const cornerOffset = (table.cornerPocketMouth + 2 * rCorner) / Math.SQRT2 - rCorner;
  const midHalfSpan = table.middlePocketMouth * 0.5 + rMid;

  const segments: CushionSegment[] = [
    // Top rail (left and right of top-middle pocket), inward normal (0, +1)
    { ax: cornerOffset, ay: 0, bx: midX - midHalfSpan, by: 0, nx: 0, ny: 1 },
    { ax: midX + midHalfSpan, ay: 0, bx: w - cornerOffset, by: 0, nx: 0, ny: 1 },
    // Bottom rail (left and right of bottom-middle pocket), inward normal (0, -1)
    { ax: cornerOffset, ay: h, bx: midX - midHalfSpan, by: h, nx: 0, ny: -1 },
    { ax: midX + midHalfSpan, ay: h, bx: w - cornerOffset, by: h, nx: 0, ny: -1 },
    // Left (baulk) rail, inward normal (+1, 0)
    { ax: 0, ay: cornerOffset, bx: 0, by: h - cornerOffset, nx: 1, ny: 0 },
    // Right (top) rail, inward normal (-1, 0)
    { ax: w, ay: cornerOffset, bx: w, by: h - cornerOffset, nx: -1, ny: 0 },
  ];

  // 12 circular pocket jaws tangent to the 6 straight cushion segments
  const jaws: PocketJaw[] = [
    // Top-left corner jaws
    { x: cornerOffset, y: -rCorner, radius: rCorner },
    { x: -rCorner, y: cornerOffset, radius: rCorner },
    // Top-middle jaws
    { x: midX - midHalfSpan, y: -rMid, radius: rMid },
    { x: midX + midHalfSpan, y: -rMid, radius: rMid },
    // Top-right corner jaws
    { x: w - cornerOffset, y: -rCorner, radius: rCorner },
    { x: w + rCorner, y: cornerOffset, radius: rCorner },
    // Bottom-left corner jaws
    { x: cornerOffset, y: h + rCorner, radius: rCorner },
    { x: -rCorner, y: h - cornerOffset, radius: rCorner },
    // Bottom-middle jaws
    { x: midX - midHalfSpan, y: h + rMid, radius: rMid },
    { x: midX + midHalfSpan, y: h + rMid, radius: rMid },
    // Bottom-right corner jaws
    { x: w - cornerOffset, y: h + rCorner, radius: rCorner },
    { x: w + rCorner, y: h - cornerOffset, radius: rCorner },
  ];

  // 6 pocket drop zones positioned behind the jaw throats so balls must pass the narrowest jaw gap to pot
  const cornerInset = 0.024;
  const cornerDropRadius = 0.054;
  const cornerVisualRadius = 0.048;

  const midInset = 0.042;
  const midDropRadius = 0.05;
  const midVisualRadius = 0.046;

  const pockets: PocketDropZone[] = [
    {
      id: "top-left",
      x: -cornerInset,
      y: -cornerInset,
      dropRadius: cornerDropRadius,
      visualRadius: cornerVisualRadius,
    },
    {
      id: "top-middle",
      x: midX,
      y: -midInset,
      dropRadius: midDropRadius,
      visualRadius: midVisualRadius,
    },
    {
      id: "top-right",
      x: w + cornerInset,
      y: -cornerInset,
      dropRadius: cornerDropRadius,
      visualRadius: cornerVisualRadius,
    },
    {
      id: "bottom-left",
      x: -cornerInset,
      y: h + cornerInset,
      dropRadius: cornerDropRadius,
      visualRadius: cornerVisualRadius,
    },
    {
      id: "bottom-middle",
      x: midX,
      y: h + midInset,
      dropRadius: midDropRadius,
      visualRadius: midVisualRadius,
    },
    {
      id: "bottom-right",
      x: w + cornerInset,
      y: h + cornerInset,
      dropRadius: cornerDropRadius,
      visualRadius: cornerVisualRadius,
    },
  ];

  return {
    segments,
    jaws,
    pockets,
    cornerTangentOffset: cornerOffset,
    middleTangentHalfSpan: midHalfSpan,
  };
}
