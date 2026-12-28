// B324 / B227: 実データは使わず、隣接する面の頂点の項目数を実データ近くまで増やす。実行: npx vite-node
// scripts/measure-unshared-seam-notices.ts。1 つのプロセスでウォームアップ後、「修復の検査のみ」「通知を含む
// 検査」「区切りながら数える通知」の順で交互に計測する。開くときに実行されるのは「修復の検査のみ」で、通知は
// 開いた後に区切りながら数える（区切りごとの時間と合計を出力する）。実機や元の実データとの絶対時間比較ではない。
// ファイルの読み書きもない。
import { createAnchor, createAnchorSnapshot } from '../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { PRESET_BASEMAP_ID, FULL_WORLD_META } from '../src/domain/basemap/preset';
import { createLeafFeature } from '../src/domain/feature';
import { quantizeCoordinate } from '../src/domain/geometry/quantize';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { checkConsistency, checkRepairConsistency, detectUnsharedSeamInconsistencySteps } from '../src/domain/persistence';
import type { DomainProject } from '../src/domain/persistence';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../src/domain/vertex';
import { BACKGROUND_SLICE_MS } from '../src/ui/shell/process-progress';
import { DEFAULT_UI_SETTINGS } from '../src/domain/persistence/fixtures';

const CAL = getCalendar('gregorian');
const STYLE = createColorInfo(true, '#102030', '#405060', '#708090');

function build(count: number, anchors: number, segments: number): DomainProject {
  const histories = Array.from({ length: count }, (_, i) => {
    const id = `tile-${i}`, x = -175 + (i % 31) * 10, y = -75 + Math.floor(i / 31) * 5;
    const steps = Array.from({ length: segments }, (_, j) => j / segments);
    const coords = [
      ...steps.map(t => ({ lon: x + 10 * t, lat: y })),
      ...steps.map(t => ({ lon: x + 10, lat: y + 5 * t })),
      ...steps.map(t => ({ lon: x + 10 - 10 * t, lat: y + 5 })),
      ...steps.map(t => ({ lon: x, lat: y + 5 - 5 * t })),
    ].map(quantizeCoordinate);
    // T字を1か所と、同じ座標を別idにする角を1か所だけ混ぜる。
    if (i === 200) coords.splice(segments + 2, 1);
    const vertices = coords.map((c, j) =>
      createVertex(asVertexId(`${i === 300 && j === 0 ? 'separate' : 'v'}-${c.lon},${c.lat}`), c));
    const feature = createLeafFeature(
      asFeatureId(id), createBasicAttributes(`Tile ${i}`, 0, 1), STYLE,
      createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map(v => v.id))]),
    );
    return {
      featureId: feature.id,
      series: normalizeSeries(Array.from({ length: anchors }, (_, j) => createAnchorEntry(
        createAnchor(asAnchorId(`${id}-${j}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
        timePointYear(j * 100), j + 1 === anchors ? null : timePointYear((j + 1) * 100),
      )), CAL),
    };
  });
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function measure<T>(f: () => T): { ms: number; result: T } {
  const t = performance.now();
  const result = f();
  return { ms: performance.now() - t, result };
}
function summary(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1), values };
}

/** 開いた後と同じ区切り方（指定した時間を超えたら制御を譲る）で最後まで数え、区切りごとの時間を返す。 */
function measureSlices(project: DomainProject): { slices: number[]; rows: unknown } {
  const steps = detectUnsharedSeamInconsistencySteps(project.histories, CAL);
  const slices: number[] = [];
  for (;;) {
    const started = performance.now();
    let step = steps.next();
    while (step.done !== true && performance.now() - started < BACKGROUND_SLICE_MS) step = steps.next();
    slices.push(performance.now() - started);
    if (step.done === true) return { slices, rows: step.value };
  }
}

for (const [count, anchors, segments] of [[775, 1, 21], [689, 3, 8]] as const) {
  const project = build(count, anchors, segments);
  const baseline = () => checkRepairConsistency(project, CAL);
  const full = () => checkConsistency(project, CAL);
  const firstBase = measure(baseline), firstFull = measure(full);
  const expected = firstFull.result.notices;
  if (firstBase.result.inconsistencies.length !== 0 || expected?.length !== 4 ||
    JSON.stringify(firstBase.result.inconsistencies) !== JSON.stringify(firstFull.result.inconsistencies)) {
    throw new Error('計測材料の検査結果が期待と違います');
  }
  const baseMs: number[] = [], fullMs: number[] = [];
  const sliceMedianMs: number[] = [], sliceMaxMs: number[] = [], steppedTotalMs: number[] = [], sliceCount: number[] = [];
  const runSlices = () => {
    const got = measureSlices(project);
    if (JSON.stringify(got.rows) !== JSON.stringify(expected)) throw new Error('区切りながら数えた報告が違います');
    const s = summary(got.slices);
    sliceMedianMs.push(s.median!); sliceMaxMs.push(s.max!); sliceCount.push(got.slices.length);
    steppedTotalMs.push(got.slices.reduce((a, b) => a + b, 0));
  };
  for (let i = 0; i < 7; i++) {
    // ABBA相当：前後の計測順をひっくり返す。最良値ではなく中央値で比較。
    const runBase = () => baseMs.push(measure(baseline).ms);
    const runFull = () => {
      const got = measure(full);
      if (JSON.stringify(got.result.notices) !== JSON.stringify(expected)) throw new Error('報告が変わりました');
      fullMs.push(got.ms);
    };
    if (i % 2 === 0) { runBase(); runFull(); runSlices(); }
    else { runSlices(); runFull(); runBase(); }
  }
  console.log(JSON.stringify({
    features: count, anchors, segments,
    vertices: project.histories.flatMap(h => h.series.entries).reduce((n, e) => n + e.anchor.snapshot.vertices.byId.size, 0),
    notices: expected, firstMs: { base: firstBase.ms, full: firstFull.ms },
    baseMs: summary(baseMs), fullMs: summary(fullMs),
    sliceBudgetMs: BACKGROUND_SLICE_MS, slicesPerRun: summary(sliceCount),
    sliceMedianMs: summary(sliceMedianMs), sliceMaxMs: summary(sliceMaxMs), steppedTotalMs: summary(steppedTotalMs),
  }));
}
