// E2E の合成データ（`synthetic-project.ts`）が、記録の配置ルール「錨には、その系列の持ち主の地物だけが
// 載る」（技術方針 §6.15）を満たすこと。E2E の投入処理はファイルを開く通常の流れ（開くときの整形処理）を
// 通らずに `reflectLoadedProject` で反映するため、構築時点で条件を満たした形式でなければならない
// （B58-3a）。

import { describe, expect, it } from 'vitest';

import { isOnQuantizeGrid } from '../../domain/geometry/quantize';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { checkBeforeSave, isBlockingPreSaveProblem, preSaveConfirmLines } from '../../domain/persistence/pre-save';
import {
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  serialize, parseManifest, PARSE_OUTCOME, manifestToProject, projectsEqual,
  type DomainProject,
} from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { featuresAt } from '../live-lookup';
import { formatTimePoint } from '../timeline/time-display';

import {
  buildSyntheticAggregateMoveProject,
  buildSyntheticAnchorProject,
  buildSyntheticNestedProject,
  buildSyntheticProject,
  SYNTHETIC_ANCHOR_FEATURE_ID,
  SYNTHETIC_ANCHOR_PARENT_ID,
  SYNTHETIC_NEST_PARENT_ID,
  SYNTHETIC_NEST_PARENT_NAME,
} from './synthetic-project';

const calendar = getCalendar('gregorian');
const base: DomainProject = { histories: [], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };

function seriesOf(project: DomainProject, id: string) {
  return project.histories.find((h) => String(h.featureId) === id)?.series;
}

describe('E2E の合成データは、どの組み立ても揃った形で、読み込みの検査を通る', () => {
  const cases: readonly [string, () => DomainProject][] = [
    ['末端地物の並び', () => buildSyntheticProject(base, 120)],
    ['錨だらけの下位領域', () => buildSyntheticAnchorProject(base, 30)],
    ['錨だらけの最上位の地物', () => buildSyntheticAnchorProject(base, 30, { asAggregateChild: false })],
    ['同じ年に並ぶ錨', () => buildSyntheticAnchorProject(base, 12, { withinOneYear: 12 })],
    ['入れ子', () => buildSyntheticNestedProject(base, 4, [1000, 1200])],
    ['集約地物を動かす', () => buildSyntheticAggregateMoveProject(base)],
  ];
  it.each(cases)('%s', (_name, build) => {
    const project = build();
    expect(detectRecordsOutsideOwnSeries(project.histories)).toEqual([]);
    expect(checkConsistency(project, calendar).inconsistencies).toEqual([]);
    for (const h of project.histories) for (const e of h.series.entries) for (const v of e.anchor.snapshot.vertices.byId.values()) {
      expect(isOnQuantizeGrid(v.coordinate)).toBe(true);
    }
    const parsed = parseManifest(serialize(project));
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome === PARSE_OUTCOME.Ok) expect(projectsEqual(project, manifestToProject(parsed.manifest))).toBe(true);
  });
});

describe('錨だらけの合成データ', () => {
  it('下位領域は自分の系列に全部の錨を持ち、集約地物は自分の系列に錨 1 本だけを持つ', () => {
    const project = buildSyntheticAnchorProject(base, 30);
    expect(seriesOf(project, SYNTHETIC_ANCHOR_FEATURE_ID)?.entries).toHaveLength(30);
    expect(seriesOf(project, SYNTHETIC_ANCHOR_PARENT_ID)?.entries).toHaveLength(1);
    // どの年にも、下位領域とその集約地物の 2 件が存在し、下位領域の上位領域は集約地物になる。
    for (const year of [0, 15, 29, 100]) {
      const ids = featuresAt(project, timePointYear(year)).map((f) => String(f.id));
      expect(ids.sort()).toEqual([SYNTHETIC_ANCHOR_PARENT_ID, SYNTHETIC_ANCHOR_FEATURE_ID].sort());
    }
    const child = featuresAt(project, timePointYear(10)).find(
      (f) => String(f.id) === SYNTHETIC_ANCHOR_FEATURE_ID,
    );
    expect(child?.parentId === undefined ? null : String(child.parentId)).toBe(SYNTHETIC_ANCHOR_PARENT_ID);
  });

  it('最上位にするときは、系列は自分の 1 本だけ', () => {
    const project = buildSyntheticAnchorProject(base, 5, { asAggregateChild: false });
    expect(project.histories.map((h) => String(h.featureId))).toEqual([SYNTHETIC_ANCHOR_FEATURE_ID]);
  });

  it('5 万錨でも組み立ては速い（E2E の待ち時間にならない）', () => {
    const started = performance.now();
    const project = buildSyntheticAnchorProject(base, 50_000);
    const ms = performance.now() - started;
    expect(seriesOf(project, SYNTHETIC_ANCHOR_FEATURE_ID)?.entries).toHaveLength(50_000);
    expect(ms).toBeLessThan(5_000);
  });
});

describe('入れ子の合成データ', () => {
  it('集約地物も下位領域も、年ごとの錨を自分の系列に持つ', () => {
    const project = buildSyntheticNestedProject(base, 3, [1000, 1200]);
    expect(seriesOf(project, SYNTHETIC_NEST_PARENT_ID)?.entries.map((e) => e.start.year)).toEqual([1000, 1200]);
    for (let i = 0; i < 3; i += 1) {
      expect(seriesOf(project, `syn-nest-child-${String(i)}`)?.entries.map((e) => e.start.year)).toEqual([
        1000, 1200,
      ]);
    }
    // 1000 年にも 1200 年にも、集約地物・下位領域 3 件・外の国が居る。
    for (const year of [1000, 1200]) {
      expect(featuresAt(project, timePointYear(year))).toHaveLength(5);
    }
  });
});

describe('入れ子の合成データで、集約地物が 1 枚の面のまま下位領域を持つ年がある形（保存の前の確認の板を開く E2E の材料）', () => {
  it('900〜1000 年は 1 枚の面: 保存の前の確認は止めずに聞き、理由を名前と年で言い、次に開いたときの直し方まで言う', () => {
    const project = buildSyntheticNestedProject(base, 2, [1000], { leafParentFrom: 900 });
    expect(seriesOf(project, SYNTHETIC_NEST_PARENT_ID)?.entries.map((e) => e.start.year)).toEqual([900, 1000]);
    const problems = checkBeforeSave(project, calendar);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.filter(isBlockingPreSaveProblem)).toEqual([]);
    const names = new Map(featuresAt(project, timePointYear(1000)).map((f) => [f.id, f.attributes.name]));
    const lines = preSaveConfirmLines(problems, (id) => names.get(id), formatTimePoint);
    expect(lines[0]).toContain(SYNTHETIC_NEST_PARENT_NAME);
    expect(lines[0]).toContain('900年');
    expect(lines[0]).toContain('次回開くとき');
  });
});
