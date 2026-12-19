import { STANDARD_TABLE_DIMENSIONS } from "./config";
import { PLACEMENT_CLEARANCE_GAP_METERS } from "./rules";
import type { ColorBallKind, TableDimensions } from "./types";

interface BallPosition {
  readonly x: number;
  readonly y: number;
}

interface EscapeLayout {
  readonly cue: BallPosition;
  readonly reds: readonly BallPosition[];
  readonly colors?: Readonly<Partial<Record<ColorBallKind, BallPosition>>>;
}

interface EscapeDrillDefinition {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly layout: (table: TableDimensions) => EscapeLayout;
}

function positionFromStandardTable(table: TableDimensions, x: number, y: number): BallPosition {
  return {
    x: x * (table.width / STANDARD_TABLE_DIMENSIONS.width),
    y: y * (table.height / STANDARD_TABLE_DIMENSIONS.height),
  };
}

export const ESCAPE_DRILLS = [
  {
    id: "snooker-escape",
    label: "棕蓝遮挡·一库",
    hint: "上、下长库均可",
    layout: (table): EscapeLayout => ({
      cue: {
        x: table.baulkLineX - 0.20 * (table.baulkLineX / STANDARD_TABLE_DIMENSIONS.baulkLineX),
        y: table.height * 0.5,
      },
      reds: [positionFromStandardTable(table, 2.42, STANDARD_TABLE_DIMENSIONS.height * 0.5)],
    }),
  },
  {
    id: "escape-two-cushions",
    label: "黑球遮挡·两库",
    hint: "上长库 → 右短库",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 2.05, 1.25),
      reds: [positionFromStandardTable(table, 3.16, 0.86)],
      colors: { black: positionFromStandardTable(table, 2.276, 1.17) },
    }),
  },
  {
    id: "escape-cushion-thin",
    label: "近库红球·薄碰",
    hint: "上长库 → 擦碰红球",
    layout: (table): EscapeLayout => {
      const red = positionFromStandardTable(table, 2.55, 0.04);
      return {
        cue: positionFromStandardTable(table, 1.05, 0.22),
        reds: [{ x: red.x, y: Math.max(red.y, table.ballRadius + 0.001) }],
        colors: { blue: positionFromStandardTable(table, 1.70, 0.153) },
      };
    },
  },
  {
    id: "escape-three-cushions",
    label: "粉球遮挡·三库",
    hint: "下长库→左短库→上长库",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 1.15, 0.90),
      reds: [positionFromStandardTable(table, 2.40, 1.25)],
      colors: { pink: positionFromStandardTable(table, 1.45, 0.984) },
    }),
  },
  {
    id: "escape-baulk-yellow",
    label: "开球区黄球遮挡",
    hint: "下长库 → 红球",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 0.60, 1.12),
      reds: [positionFromStandardTable(table, 1.55, 1.55)],
    }),
  },
  {
    id: "escape-baulk-green",
    label: "开球区绿球遮挡",
    hint: "左短库 → 上长库",
    layout: (table): EscapeLayout => {
      const first = positionFromStandardTable(table, 1.48, 0.21);
      const second = positionFromStandardTable(table, 1.55, 0.23);
      const dx = second.x - first.x;
      const dy = second.y - first.y;
      const distance = Math.hypot(dx, dy);
      const minDistance = 2 * table.ballRadius + PLACEMENT_CLEARANCE_GAP_METERS + 0.001;
      const spacedSecond = distance > 0 && distance < minDistance
        ? { x: first.x + dx * (minDistance / distance), y: first.y + dy * (minDistance / distance) }
        : second;
      return {
        cue: positionFromStandardTable(table, 0.62, 0.656),
        reds: [first, spacedSecond],
      };
    },
  },
  {
    id: "escape-black-top-cushion",
    label: "黑球后·顶库反解",
    hint: "右短库 → 红球",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 3.37, 0.72),
      reds: [positionFromStandardTable(table, 2.87, 1.396)],
    }),
  },
  {
    id: "escape-baulk-return",
    label: "棕球后·开球库解",
    hint: "左短库 → 红球",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 0.48, 0.78),
      reds: [positionFromStandardTable(table, 1.508, 1.216)],
    }),
  },
  {
    id: "escape-z-two-cushions",
    label: "蓝球·Z字两库",
    hint: "上长库 → 下长库",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 0.95, 0.62),
      reds: [positionFromStandardTable(table, 2.88, 1.34)],
      colors: { blue: positionFromStandardTable(table, 1.375, 0.778) },
    }),
  },
  {
    id: "escape-middle-jaw-around",
    label: "中袋绕彩·两库",
    hint: "下长库 → 左短库（避中袋）",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 2.06, 1.02),
      reds: [positionFromStandardTable(table, 0.627, 0.339)],
    }),
  },
  {
    id: "escape-pack-cushion-thin",
    label: "粉黑双挡·贴库解",
    hint: "下长库 → 右短库薄碰",
    layout: (table): EscapeLayout => {
      const red = positionFromStandardTable(table, 3.22, 0.08);
      return {
        cue: positionFromStandardTable(table, 2.18, 0.78),
        reds: [{ x: red.x, y: Math.max(red.y, table.ballRadius + 0.001) }],
        colors: {
          pink: positionFromStandardTable(table, 2.492, 0.570),
          black: positionFromStandardTable(table, 2.88, 0.21),
        },
      };
    },
  },
  {
    id: "escape-colors-yellow",
    label: "清彩黄球·解球",
    hint: "清彩阶段 · 下长库 → 黄球",
    layout: (table): EscapeLayout => ({
      cue: positionFromStandardTable(table, 2.10, 0.801),
      reds: [],
    }),
  },
] as const satisfies readonly EscapeDrillDefinition[];

export type EscapeDrill = (typeof ESCAPE_DRILLS)[number];
export type EscapeDrillId = EscapeDrill["id"];

export const ESCAPE_DRILL_LABELS_ZH = Object.fromEntries(
  ESCAPE_DRILLS.map(({ id, label }) => [id, label]),
) as Record<EscapeDrillId, string>;

export function getEscapeDrillById(id: string): EscapeDrill | undefined {
  return ESCAPE_DRILLS.find((drill) => drill.id === id);
}

export function isEscapeDrillId(id: string): id is EscapeDrillId {
  return getEscapeDrillById(id) !== undefined;
}
