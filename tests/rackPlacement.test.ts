import { describe, expect, it } from "vitest";
import { DEFAULT_PHYSICS_CONFIG, STANDARD_TABLE_DIMENSIONS } from "../src/core/config";
import { ESCAPE_DRILLS } from "../src/core/escapeDrills";
import { createPracticeSession } from "../src/core/practiceSession";
import { createPresetRack } from "../src/core/rack";
import type { RackPresetId } from "../src/core/types";

const compactTable = { width: 2.24, height: 1.12, blackSpotOffsetFromTop: 0.2 };
const smallTable = Object.fromEntries(Object.entries(STANDARD_TABLE_DIMENSIONS).map(([key, value]) =>
  [key, key === "ballRadius" || key === "ballMass" ? value : value * 0.38],
));
const presets: readonly RackPresetId[] = [
  "standard", "snake-clearance", "black-spot-break", "long-pot-screw",
  ...ESCAPE_DRILLS.map((drill) => drill.id),
];

describe("rack placement on configurable tables", () => {
  it.each(presets)("keeps every ball of %s in a legal position on a compact table", (preset) => {
    const session = createPracticeSession({ seed: 2026, mode: "free-table", table: compactTable });
    const snapshot = session.loadPreset(preset);
    const onTable = snapshot.balls.filter((ball) => !ball.potted);
    const radius = snapshot.table.ballRadius;
    expect(onTable).toHaveLength(preset === "standard" || preset === "snake-clearance" ? 22
      : preset === "black-spot-break" ? 15
      : preset === "long-pot-screw" ? 11
      : preset === "escape-baulk-green" ? 9
      : preset === "escape-colors-yellow" ? 7 : 8);
    for (const [index, ball] of onTable.entries()) {
      const preview = session.previewBallPlacement(ball.id, ball.x, ball.y);
      expect(preview.x).toBeCloseTo(ball.x, 9);
      expect(preview.y).toBeCloseTo(ball.y, 9);
      // Standard opening reds use the smaller seeded rack gap from ADR 0003.
      if (preset !== "standard") expect(preview.isValid).toBe(true);
      for (const other of onTable.slice(index + 1)) {
        expect(Math.hypot(ball.x - other.x, ball.y - other.y)).toBeGreaterThanOrEqual(2 * radius - 1e-9);
      }
    }
  });

  it("redistributes all 15 reds when the first snake clearance segment gets shorter", () => {
    const session = createPracticeSession({ seed: 2026, mode: "free-table", table: compactTable });
    const { balls, table } = session.loadPreset("snake-clearance");
    const reds = balls.filter((ball) => ball.kind === "red" && !ball.potted);
    const [brown, blue, pink, black] = ["brown", "blue", "pink", "black"]
      .map((kind) => balls.find((ball) => ball.kind === kind)!.x);
    expect(reds.every((red) => red.y === table.height / 2)).toBe(true);
    expect([[brown, blue], [blue, pink], [pink, black]].map(([start, end]) =>
      reds.filter((red) => red.x > start && red.x < end).length,
    )).toEqual([6, 6, 3]);
  });

  it("reports the preset and dimensions when a snake clearance rack cannot fit", () => {
    const table = { ...STANDARD_TABLE_DIMENSIONS, width: 0.45, height: 0.24, baulkLineX: 0.1 };
    const load = () => createPresetRack("snake-clearance", table, DEFAULT_PHYSICS_CONFIG, 2026);
    expect(load).toThrow(RangeError);
    expect(load).toThrow(/snake-clearance.*0\.45.*0\.24.*0\.02625/);
  });

  it("preserves the active rack and seed when loading an oversized preset fails", () => {
    const session = createPracticeSession({
      seed: 2026, mode: "rule-break",
      table: { width: 1.9, height: 1.12, baulkLineX: 0.87, blackSpotOffsetFromTop: 0.13 },
    });
    const before = session.getSnapshot();
    expect(() => session.loadPreset("snake-clearance", 989)).toThrow(RangeError);
    expect(session.getSnapshot()).toEqual(before);
    expect(session.resetRack()).toEqual(before);
  });

  it("loads a small green-blocking drill directly into AIMING and switches to free table with a legal cue ball", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break", table: smallTable });
    const start = session.loadPreset("escape-baulk-green");
    expect(start.phase).toBe("AIMING");
    expect(start.cuePlacementArea).toBeNull();
    const switched = session.setMode("free-table");
    const cue = switched.balls.find((ball) => ball.kind === "cue")!;
    expect(cue.potted).toBe(false);
    expect(session.previewBallPlacement(cue.id, cue.x, cue.y)).toMatchObject({
      x: cue.x, y: cue.y, isValid: true,
    });
  });

  it("switches a small full-table practice preset to free table with a legal cue ball", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break", table: smallTable });
    const start = session.loadPreset("long-pot-screw");
    expect(start.cuePlacementArea).toBe("full-table");
    const switched = session.setMode("free-table");
    const cue = switched.balls.find((ball) => ball.kind === "cue")!;
    expect(cue.potted).toBe(false);
    expect(session.previewBallPlacement(cue.id, cue.x, cue.y)).toMatchObject({
      x: cue.x, y: cue.y, isValid: true,
    });
  });

  it("finds a legal replacement on the full table when the D-zone is obstructed", () => {
    const { width, height, baulkLineX } = STANDARD_TABLE_DIMENSIONS;
    const cueStart = { x: 3.35, y: 0.22 };
    const session = createPracticeSession({
      seed: 2026, mode: "rule-break", table: { dZoneRadius: 0.033 },
      initialBalls: [
        { id: 0, kind: "cue", points: 0, ...cueStart },
        { id: 1, kind: "red", points: 1, x: baulkLineX, y: height * 0.5 },
      ],
    });
    session.strike({ angleRad: Math.atan2(-cueStart.y, width - cueStart.x), power: 0.55 });
    expect(session.runUntilSettled().phase).toBe("FOUL_DECISION");
    expect(session.resolveFoulDecision("continue")).toBe(true);
    expect(session.previewCueBallPlacement(baulkLineX, height / 2).isValid).toBe(false);

    const cue = session.setMode("free-table").balls.find((ball) => ball.kind === "cue")!;
    expect(cue.potted).toBe(false);
    const preview = session.previewBallPlacement(cue.id, cue.x, cue.y);
    expect(preview.isValid).toBe(true);
    expect(preview.x).toBeCloseTo(cue.x, 9);
    expect(preview.y).toBeCloseTo(cue.y, 9);
  });

  it("leaves a potted cue ball off the cloth when the table is narrower than the ball", () => {
    const width = 0.05;
    const inset = STANDARD_TABLE_DIMENSIONS.cornerPocketInset;
    const session = createPracticeSession({
      seed: 2026, mode: "rule-break", table: { width, baulkLineX: 0.027 },
      initialBalls: [
        { id: 0, kind: "cue", points: 0, x: width + inset, y: -inset },
        { id: 1, kind: "red", points: 1, x: width / 2, y: 0.7 },
      ],
    });
    session.strike({ angleRad: 0, power: 0.1 });
    const settled = session.runUntilSettled();
    expect(settled.balls.find((ball) => ball.kind === "cue")?.potted).toBe(true);
    const switched = session.setMode("free-table");
    expect(switched.rules.mode).toBe("free-table");
    expect(switched.balls.find((ball) => ball.kind === "cue")?.potted).toBe(true);
  });
});
