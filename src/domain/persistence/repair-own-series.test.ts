// B58 の検出と修復（B58-1 の 6）。
//
// 固定すること:
//   - 決まり「錨には、その系列の持ち主の地物だけが載る」の違反を、系列ごとに 1 件ずつ拾う（実データの形
//     で 3 件）。揃えた後は 0 件。
//   - 直し方は「下位領域ごとの歴史の錨へ移す」1 つで既定。開く流れが確かめずに当てる選択肢に入っている。
//   - 修復を当てても、`checkConsistency` に新しい食い違いが出ない（`repairAndRecheck`）。
//   - 同じ年に食い違う記録を捨てた件数を、修復の報告に返す（`applyRepairWithReport`）。
//   - 読み込みの検査（`checkConsistency`）が同じ検出を言う（B58 の段階 2 の後半で入れた）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../attributes';
import { featurePresence } from '../affiliation/series-intervals';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { resolveAt } from '../anchor-series';
import { withAttributes, type Feature } from '../feature';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import { checkConsistency, detectRecordsOutsideOwnSeries, INCONSISTENCY, type Inconsistency } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { PERSISTENCE_MESSAGES } from './messages';
import {
  applyRepairWithReport,
  AUTO_APPLY_REPAIR_OPTIONS,
  autoRepairOnLoad,
  repairOptionsFor,
  REPAIR_OPTION,
} from './repair';
import { repairAndRecheck } from './fixtures-repair';
import type { DomainProject, FeatureHistory } from './serialize';

const CAL = getCalendar('gregorian');

function entry(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[]) {
  return { anchor: anchorOf(id, features, vertices), start: timePointYear(year), end: null };
}

/**
 * 実データの形: 集約地物 3 件（A・B・C）が、それぞれ自分の歴史の錨に下位領域 3 件を書いている。A は
 * 歴史の錨が 2 つ（1200 年に下位領域の名前が 1 つ変わる）。ほかに最上位の末端地物 Z がある。
 */
function nestedProject(): DomainProject {
  const histories: FeatureHistory[] = [];
  ['A', 'B', 'C'].forEach((agg, k) => {
    const kids = [0, 1, 2].reduce<ReturnType<typeof leafTile>[]>((done, i) => [...done, leafTile(`${agg}${String(i)}`, i * 10, k * 100, 10, 10, agg, done)], []);
    const parent = aggregate(agg);
    const vertices = kids.flatMap((t) => t.vertices);
    const entries = [entry(`${agg}-1000`, 1000, [...kids.map((t) => t.feature), parent], vertices)];
    if (agg === 'A') {
      const renamed = withAttributes(kids[0]!.feature, createBasicAttributes('A0-1200', 0, 1));
      entries.push(entry('A-1200', 1200, [renamed, kids[1]!.feature, kids[2]!.feature, parent], vertices));
    }
    histories.push({ featureId: fid(agg), series: { entries } });
  });
  const z = leafTile('Z', 0, 500, 10, 10);
  histories.push({ featureId: fid('Z'), series: { entries: [entry('Z-1000', 1000, [z.feature], z.vertices)] } });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

describe('記録の置き場の検出（B58）', () => {
  it('揃える前は系列ごとに 1 件（3 件）。featureIds は［持ち主, 載っている地物…］', () => {
    const found = detectRecordsOutsideOwnSeries(nestedProject().histories);
    expect(found.map((i) => i.kind)).toEqual(Array(3).fill(INCONSISTENCY.RecordOutsideOwnSeries));
    expect(found.map((i) => i.featureIds)).toEqual([
      ['A', 'A0', 'A1', 'A2'].map(fid),
      ['B', 'B0', 'B1', 'B2'].map(fid),
      ['C', 'C0', 'C1', 'C2'].map(fid),
    ]);
    expect(found[0]!.featureNames).toEqual(['agg-A', 'A0-1200', 'leaf-A1', 'leaf-A2']);
  });

  it('名前が空白・見えない文字・内部 id だけなら、報告の名前は空にする', () => {
    const project = nestedProject();
    const first = project.histories[0]!;
    const entries = first.series.entries.map((entry) => ({
      ...entry,
      anchor: {
        ...entry.anchor,
        snapshot: {
          ...entry.anchor.snapshot,
          features: entry.anchor.snapshot.features.map((feature) => {
            if (String(feature.id) === 'A1') {
              return withAttributes(feature, createBasicAttributes(' \u200b ', 0, 1));
            }
            if (String(feature.id) === 'A2') {
              return withAttributes(feature, createBasicAttributes('A2', 0, 1));
            }
            return feature;
          }),
        },
      },
    }));
    const histories = [{ ...first, series: { entries } }, ...project.histories.slice(1)];
    expect(detectRecordsOutsideOwnSeries(histories)[0]?.featureNames).toEqual([
      'agg-A', 'A0-1200', '', '',
    ]);
  });

  it('読み込みの検査も同じ 3 件を言い、ほかは言わない', () => {
    const project = nestedProject();
    expect(checkConsistency(project, CAL).inconsistencies).toEqual(detectRecordsOutsideOwnSeries(project.histories));
  });
});

describe('記録の置き場の修復（B58）', () => {
  it('直し方は「下位領域ごとの歴史の錨へ移す」1 つで既定。開くときに確かめずに当てる選択肢に入る', () => {
    const inc = detectRecordsOutsideOwnSeries(nestedProject().histories)[0]!;
    const options = repairOptionsFor(inc);
    expect(options.map((o) => o.id)).toEqual([REPAIR_OPTION.MoveRecordsToOwnSeries]);
    expect(options[0]!.label).toBe(PERSISTENCE_MESSAGES.repairMoveRecordsToOwnSeries);
    expect(AUTO_APPLY_REPAIR_OPTIONS.has(REPAIR_OPTION.MoveRecordsToOwnSeries)).toBe(true);
  });

  it('どの行に当てても全部の系列を揃え、検出は 3 件 → 0 件。新しい食い違いを作らない', () => {
    const project = nestedProject();
    const rows: readonly Inconsistency[] = detectRecordsOutsideOwnSeries(project.histories);
    expect(rows).toHaveLength(3);
    const applied = repairAndRecheck(project, rows[1]!, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(applied.resolved).toBe(true);
    expect(applied.remaining.inconsistencies).toEqual([]);
    expect(detectRecordsOutsideOwnSeries(applied.project.histories)).toEqual([]);
    // 下位領域 9 件が自分の系列を持ち、並びは写し元の直後。
    expect(applied.project.histories.map((h) => String(h.featureId))).toEqual([
      'A', 'A0', 'A1', 'A2', 'B', 'B0', 'B1', 'B2', 'C', 'C0', 'C1', 'C2', 'Z',
    ]);
    // 残りの行に適用しても何も変わらない（ダイアログで行ごとに適用しても、結果は全体を 1
    // 度揃えたものと同じ）。
    for (const inc of [rows[0]!, rows[2]!]) {
      const again = repairAndRecheck(applied.project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
      expect(again.project).toBe(applied.project);
      expect(again.resolved).toBe(true);
    }
  });

  it('同じ年に食い違う記録を捨てた件数を、修復の報告に返す', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const other = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
    const project: DomainProject = {
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              entry('P-100', 100, [p.feature], p.vertices),
              entry('P-150', 150, [p.feature, other], [...p.vertices, ...c.vertices]),
            ],
          },
        },
        { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const inc = detectRecordsOutsideOwnSeries(project.histories)[0]!;
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(done.discardedRecords).toBe(1);
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
  });

  it('ほかの種類の行に当てても何もしない（選択肢と種類が合わない組は拒む）', () => {
    const project = nestedProject();
    const wrong: Inconsistency = { kind: INCONSISTENCY.TimeConflict, featureIds: [fid('A')], featureNames: [] };
    const applied = repairAndRecheck(project, wrong, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(applied.project).toBe(project);
  });
});

/** その年に `id` が載っている錨の、その地物（全部の系列から引く）。 */
function recordAt(project: DomainProject, id: string, year: number): Feature | undefined {
  for (const h of project.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

/**
 * c の自分の系列: 100〜150 年と、300 年からの c が載っていない錨（自分の系列を持たない g が載っている）。
 * `holder` の系列の錨が 150 年から c を載せている（終わりなし）。`orphan` の場合、holder は持ち主のいない
 * 系列。
 */
function shadowedProject(orphan: boolean): DomainProject {
  const p = leafTile('P', 100, 0, 10, 10);
  const c = leafTile('c', 0, 0, 10, 10);
  const g = leafTile('g', 50, 0, 10, 10);
  const holder = orphan ? 'O' : 'P';
  const first = orphan ? [] : [p.feature];
  return {
    histories: [
      {
        featureId: fid(holder),
        series: {
          entries: [
            entry(`${holder}-100`, 100, first, orphan ? [] : p.vertices),
            entry(`${holder}-150`, 150, [...first, c.feature], [...(orphan ? [] : p.vertices), ...c.vertices]),
          ],
        },
      },
      {
        featureId: fid('c'),
        series: {
          entries: [
            { ...entry('c-100', 100, [c.feature], c.vertices), end: timePointYear(150) },
            entry('c-300', 300, [g.feature], g.vertices),
          ],
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('自分の系列の錨に、ほかの地物が載っている形（記録を黙って消さない）', () => {
  it('修復「下位領域ごとの歴史の錨へ移す」: g を起こしてから c の記録を足すので、どちらも 350 年に居る', () => {
    const project = shadowedProject(false);
    const inc = detectRecordsOutsideOwnSeries(project.histories).find((i) => i.featureIds[0] === fid('P'))!;
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(done.discardedRecords).toBe(0);
    expect(recordAt(done.project, 'g', 350)).toBeDefined();
    expect(recordAt(done.project, 'c', 175)).toBeDefined();
    expect(recordAt(done.project, 'c', 350)).toBeDefined();
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
  });

  it('孤立した系列の修復: g の載った錨は置き換えず、その年の c の記録は捨てた件数に数える', () => {
    const project = shadowedProject(true);
    const inc = checkConsistency(project, CAL).inconsistencies.find((i) => i.kind === INCONSISTENCY.OrphanHistory)!;
    expect(inc).toBeDefined();
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MaterializeOrphanHistory, CAL);
    // g は消えない（以前と同じ）。c は 150〜300 年を自分の系列へ足し、300 年からの分は捨てたと数える。
    expect(recordAt(done.project, 'g', 350)).toBeDefined();
    expect(recordAt(done.project, 'c', 175)).toBeDefined();
    expect(recordAt(done.project, 'c', 350)).toBeUndefined();
    expect(done.discardedRecords).toBe(1);
  });
});

/** 持ち主の居ない歴史 O の錨に、自分の系列を持たない a が載っている（孤立した歴史の行の担当）。 */
function orphanCarrierProject(alsoInP: boolean): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  const parent = aggregate('P');
  return {
    histories: [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entry('P-100', 100, [b.feature, ...(alsoInP ? [a.feature] : []), parent], [
              ...b.vertices,
              ...(alsoInP ? a.vertices : []),
            ]),
          ],
        },
      },
      { featureId: fid('O'), series: { entries: [entry('O-200', 200, [a.feature], a.vertices)] } },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('持ち主の居ない歴史は、検出も揃える関数も扱わない（孤立した歴史の行で利用者が選ぶ）', () => {
  it('検出は、持ち主の居ない歴史を拾わない（持ち主の居る P の行だけ）', () => {
    const found = detectRecordsOutsideOwnSeries(orphanCarrierProject(false).histories);
    expect(found.map((i) => i.featureIds)).toEqual([['P', 'b'].map(fid)]);
  });

  it('開くときに当てる修復は、持ち主の居ない歴史に触らない', () => {
    const project = orphanCarrierProject(false);
    const done = autoRepairOnLoad(project, CAL);
    expect(done.createdCount).toBe(1);
    expect(done.project.histories).toContain(project.histories[1]);
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
  });
});

describe('開くときに確かめずに当てる修復（autoRepairOnLoad）', () => {
  it('実データの形を揃え、新しく自分の歴史の錨を持った下位領域の数を返す。読み込みの検査は何も言わない', () => {
    const project = nestedProject();
    const done = autoRepairOnLoad(project, CAL);
    expect(done.createdCount).toBe(9);
    expect(done.mergedCount).toBe(0);
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
    expect(checkConsistency(done.project, CAL).inconsistencies).toEqual([]);
    // 入力の欄（設定・背景地図）はそのまま。
    expect(done.project.settings).toBe(project.settings);
    expect(done.project.baseMap).toBe(project.baseMap);
  });

  it('揃える形が無ければ、入力をそのまま返す', () => {
    const project = nestedProject();
    const once = autoRepairOnLoad(project, CAL).project;
    const twice = autoRepairOnLoad(once, CAL);
    expect(twice.project).toBe(once);
    expect(twice.createdCount + twice.mergedCount).toBe(0);
  });

  it('同じ年に中身の違う記録があり、捨てる記録が出るなら当てない（修復のダイアログで聞く）', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const other = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
    const project: DomainProject = {
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              entry('P-100', 100, [p.feature], p.vertices),
              entry('P-150', 150, [p.feature, other], [...p.vertices, ...c.vertices]),
            ],
          },
        },
        { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const done = autoRepairOnLoad(project, CAL);
    expect(done.project).toBe(project);
    expect(done.createdCount + done.mergedCount).toBe(0);
  });

  it('下位領域の自分の系列の後の年の錨に、自分の系列を持つ別の地物だけが載っている形も揃え、どちらも記録の年に居続ける', () => {
    // P の 180 年からの歴史の錨に c がある。c 自身の履歴は 100〜180 年に c、180 年からの歴史の錨には c がなく g
    // だけがある。g は自身の履歴を 100〜180 年に持つ。これらを揃えると、c は P の歴史の錨の記録を、g は c の
    // 歴史の錨の記録を、それぞれ自身の履歴の 180 年へ追加する。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const project: DomainProject = {
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              { ...entry('P-100', 100, [p.feature], p.vertices), end: timePointYear(180) },
              entry('P-180', 180, [p.feature, c.feature], [...p.vertices, ...c.vertices]),
            ],
          },
        },
        {
          featureId: fid('c'),
          series: {
            entries: [
              { ...entry('c-100', 100, [c.feature], c.vertices), end: timePointYear(180) },
              entry('c-180', 180, [g.feature], g.vertices),
            ],
          },
        },
        { featureId: fid('g'), series: { entries: [{ ...entry('g-100', 100, [g.feature], g.vertices), end: timePointYear(180) }] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const done = autoRepairOnLoad(project, CAL);
    expect(done.project).not.toBe(project);
    const spans = (id: string) =>
      featurePresence(done.project.histories, fid(id), CAL).map((i) => [i.start.year, i.end?.year ?? null]);
    expect(spans('c')).toEqual([[100, null]]);
    expect(spans('g')).toEqual([[100, null]]);
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
    expect(checkConsistency(done.project, CAL).inconsistencies).toEqual([]);
  });

  it('自分の系列を持たない地物が持ち主の居ない歴史にも載っていて、それが変わるなら当てない', () => {
    // a は P の錨と、持ち主の居ない O の錨の両方に載っている。起こすと O の記録も移り、O が消える。
    const project = orphanCarrierProject(true);
    const done = autoRepairOnLoad(project, CAL);
    expect(done.project).toBe(project);
  });
});
