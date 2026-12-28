// B58: 診断関数の呼び出し回数ではなく、修復中に本当に走った U06 の交差演算を数える。
import { expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { deriveAnchorId } from '../../domain/anchor-id';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, CAL } from '../../domain/persistence/fixtures';
import { INCONSISTENCY, REPAIR_OPTION, checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { REPAIR_OUTCOME, applyChosenRepairs, buildRepairRows } from './repair-flow';

const work = vi.hoisted(() => ({ enabled: false, intersections: 0 }));
vi.mock(import('../../domain/geometry/boolean-ops'), async (importOriginal) => {
  const geometry = await importOriginal();
  return {
    ...geometry,
    settledIntersection: (...args: Parameters<typeof geometry.settledIntersection>) => {
      if (work.enabled) work.intersections += 1;
      return geometry.settledIntersection(...args);
    },
  };
});

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const BACKGROUND_PAIRS = 20;
const REPAIR_GROUPS = 8;

function history(id: string, lon: number, lat: number, start: number): FeatureHistory {
  const featureId = asFeatureId(id);
  const vertices = [[lon, lat], [lon + 1, lat], [lon + 1, lat + 1], [lon, lat + 1]].map(([x, y], i) =>
    createVertex(asVertexId(`${id}-${i}`), createCoordinate(x!, y!)));
  const shape = createShape([createTerritoryRing(asRingId(`${id}-outer`), vertices.map((v) => v.id))]);
  const feature = createLeafFeature(featureId, createBasicAttributes(id, start, start), COLOR, shape);
  const t = timePointYear(start);
  return {
    featureId,
    series: { entries: [createAnchorEntry(createAnchor(deriveAnchorId(featureId, t),
      createAnchorSnapshot([feature], createVertexStore(vertices))), t, null)] },
  };
}

function fixture(manyDates: boolean) {
  // 互いに離れた組。背景の重なりを残す選択にし、修復で次の行に進んでも処理負荷の高い組が
  // 残るようにする。
  const background = Array.from({ length: BACKGROUND_PAIRS }, (_, i) => [
    history(`keep-${i}-a`, -80 + i * 4, -8, 0),
    history(`keep-${i}-b`, -79.5 + i * 4, -7.7, 0),
  ]).flat();
  const groups = Array.from({ length: REPAIR_GROUPS }, (_, i) => {
    const day = manyDates ? i * 3 : 0;
    const x = -70 + 5 * i;
    return {
      a: history(`repair-${i}-a`, x - 0.6, 5.4, day + 1),
      b: history(`repair-${i}-b`, x, 5, day),
      c: history(`repair-${i}-c`, x + 0.5, 4.6, day),
    };
  });
  const project: DomainProject = {
    histories: [...background, ...groups.flatMap(({ a, b, c }) => [a, b, c])],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  return { project, after: [...background, ...groups.flatMap(({ a, c }) => [a, c])] };
}

it.each([false, true])('B58: 修復で関係のない重なりを照合し直さない (時点を分ける=%s)', (manyDates) => {
  const { project, after } = fixture(manyDates);
  const rows = buildRepairRows(checkConsistency(project, CAL));
  const isBackground = (ids: readonly string[]) => ids.every((id) => id.startsWith('keep-'));
  expect(rows.map((row) => row.inconsistency.kind).every((k) =>
    k === INCONSISTENCY.AnchorSpatialOverlap || k === INCONSISTENCY.TerminalExclusion)).toBe(true);
  const changedRows = rows.filter(({ inconsistency }) => !isBackground(inconsistency.featureIds));
  for (let i = 0; i < REPAIR_GROUPS; i += 1) {
    const pairOrder = changedRows.filter(({ inconsistency }) => inconsistency.featureIds[0]?.startsWith(`repair-${i}-`));
    expect(pairOrder[0]?.inconsistency.featureIds).toEqual([`repair-${i}-b`, `repair-${i}-c`]);
    expect(pairOrder.some(({ inconsistency }) =>
      inconsistency.featureIds.join(',') === `repair-${i}-a,repair-${i}-b`)).toBe(true);
  }
  const choices = new Map(rows.map(({ index, inconsistency }) => [index, isBackground(inconsistency.featureIds)
    ? REPAIR_OPTION.KeepOverlap : REPAIR_OPTION.DropOverlappingFeature]));
  // 入力と期待する結果は地物の記録を共有するので、修復を呼ぶ前に両方の値を控える。
  const expected = serialize({ ...project, histories: after });
  const before = serialize(project);
  work.intersections = 0;
  work.enabled = true;
  const result = (() => {
    try { return applyChosenRepairs(project, rows, choices, CAL); }
    finally { work.enabled = false; }
  })();
  expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (result.outcome !== REPAIR_OUTCOME.Applied) return;
  // B だけを除いた別のプロジェクトを比べる。次の日の古い行で A が消えてはいけない。
  expect(serialize(result.project)).toEqual(expected);
  expect(serialize(project)).toEqual(before);
  expect(result.kept).toEqual(rows.filter(({ inconsistency }) => isBackground(inconsistency.featureIds)).map((r) => r.inconsistency));
  expect(work.intersections).toBeGreaterThan(0);
  // 実測は、最初の診断を流用したあとの再検査 7 回 + 最後の全体検査の背景 20 組で 27 回。
  // 最初の組にも 1 回を許す上限 28 回とし、日・組ごとの再検査で背景を掛け直す実装は通さない。
  expect(work.intersections).toBeLessThanOrEqual(BACKGROUND_PAIRS + REPAIR_GROUPS);
});
