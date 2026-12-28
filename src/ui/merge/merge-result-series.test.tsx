// 合体（結合）の結果地物の、合体した年より新しい年の歴史の錨（`domain/merge/result-series.ts`）。
//
// 決まり: 結果地物は、主体が合体した年から途切れずに続く間、その時点に続いている主体の形を合わせた形を持つ。主体の形が
// 変わる時点・主体が終わる時点に歴史の錨ができ、最後の主体が終わる時点に結果地物も終わる。形の変わらない時点には錨が
// できない。時間的飛び地の後に戻る主体は元の地物として戻り、結果地物には入らない。
//
//   npx vitest run src/ui/merge/merge-result-series.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { fid } from '../../domain/deletion/fixtures';
import { createAggregateFeature, isDirectDomainLeaf } from '../../domain/feature';
import { manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import {
  area,
  box,
  calendar,
  circling,
  commitMerge,
  endAt,
  hist,
  insertVertex,
  merge,
  move,
  outlines,
  problems,
  project,
  recordAt,
  reparent,
  snap,
  timeOf,
  tryMerge,
  unsharedPoints,
  vertexAt,
  type Corner,
  type Drawn,
} from './fixtures-merge-result-series';
import { alignOpenedProject } from '../file-ops/align-opened-project';
import { mergeLaterNotice } from './merge-later-anchors-notice';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';

const one = (...drawn: readonly ReturnType<typeof box>[]): DomainProject =>
  project(drawn.map((d) => hist(String(d.feature.id), [[1800, d]])));

/** 計画の例: 1900 年に B の東の境を 20 度から 15 度へ動かし、1918 年に A が、1946 年に B が終わる。N は B の東の隣。 */
function plannedExample(): DomainProject {
  const start = one(box('A', 0), box('B', 10), box('N', 20));
  const moved = move(start, 'B', 1900, [[[20, 0], [15, 0]], [[20, 10], [15, 10]]]);
  return endAt(endAt(moved, 'A', 1918), 'B', 1946);
}
const PLANNED = [
  '1867→1900 [0,0 0,10 10,10 20,10 20,0 10,0]',
  '1900→1918 [0,0 0,10 10,10 15,10 15,0 10,0]',
  '1918→1946 [10,0 10,10 15,10 15,0]',
];

describe('結果地物は、主体のより新しい年の変化を引き継ぐ', () => {
  it('計画の例: 境の移動・A の終わり・B の終わりが、1900・1918・1946 年の結果地物に出る', () => {
    const next = merge(plannedExample(), 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(PLANNED);
    expect(problems(next)).toEqual([]);
    for (const year of [1867, 1900, 1918, 1930, 1950]) expect(unsharedPoints(next, year)).toEqual([]);
  });

  it('隣と、主体の合体した年より古い記録は変わらない', () => {
    const before = plannedExample();
    const next = merge(before, 1867, ['A', 'B']);
    expect(next.histories.find((h) => String(h.featureId) === 'N')).toBe(before.histories.find((h) => String(h.featureId) === 'N'));
    expect(outlines(next, 'A')).toEqual(['1800→1867 [0,0 0,10 10,10 10,0]']);
    expect(outlines(next, 'B')).toEqual(['1800→1867 [10,0 10,10 20,10 20,0]']);
  });

  it('より新しい年の形は、主体の記録の頂点の番号のまま引き、隣の記録に触らない（後の錨にも出てくる頂点でも作り直さない）', () => {
    const start = one(box('A', 0), box('B', 10), box('N', 20));
    const twice = move(move(start, 'B', 1900, [[[20, 0], [15, 0]]]), 'B', 1930, [[[15, 0], [12, 0]]]);
    const next = merge(twice, 1867, ['A', 'B']);
    expect(vertexAt(next, 'RES1', 1900, 15, 0)).toBe(vertexAt(twice, 'B', 1900, 15, 0));
    expect(vertexAt(next, 'RES1', 1900, 20, 10)).toBe(vertexAt(next, 'RES1', 1867, 20, 10));
    expect(vertexAt(next, 'RES1', 1930, 12, 0)).toBe(vertexAt(twice, 'B', 1930, 12, 0));
    expect(next.histories.find((h) => String(h.featureId) === 'N')).toBe(twice.histories.find((h) => String(h.featureId) === 'N'));
  });

  it('続いている輪は、どの年の歴史の錨でも同じ輪の番号を持つ（選んでいる角が年をまたいで外れない）', () => {
    const next = merge(plannedExample(), 1867, ['A', 'B']);
    const ringIds = [1867, 1900, 1918].map((year) => {
      const feature = recordAt(next, 'RES1', year)?.feature;
      return feature?.kind === 'leaf' ? feature.shape.rings.map((r) => r.id) : [];
    });
    expect(ringIds[0]).toHaveLength(1);
    expect(ringIds[1]).toEqual(ringIds[0]);
    expect(ringIds[2]).toEqual(ringIds[0]);
  });

  it('取り消すと合体の前の記録に戻り、やり直すと同じ記録になる', () => {
    const before = plannedExample();
    const done = commitMerge(before, 1867, ['A', 'B']);
    const undone = done.command.undo(done.state).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(done.command.execute(undone).state, done.state)).toBe(true);
  });

  it('同じ時点の A の終わりと B の境の移動は、結果地物の 1 本の歴史の錨になる', () => {
    const moved = move(one(box('A', 0), box('B', 10)), 'B', 1900, [[[20, 0], [15, 0]], [[20, 10], [15, 10]]]);
    const next = merge(endAt(moved, 'A', 1900), 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(['1867→1900 [0,0 0,10 10,10 20,10 20,0 10,0]', '1900→∞ [10,0 10,10 15,10 15,0]']);
    expect(problems(next)).toEqual([]);
  });

  it('名前だけの歴史の錨と、主体どうしの境の中だけの変化からは、結果地物の歴史の錨ができない', () => {
    const named = project([
      hist('A', [[1800, box('A', 0)]]),
      hist('B', [[1800, box('B', 10)], [1880, box('B', 10, 10, 0, '', 'B 改')]]),
    ]);
    expect(outlines(merge(named, 1867, ['A', 'B']), 'RES1')).toEqual(['1867→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
    const pulled = insertVertex(one(box('A', 0), box('B', 10)), 'A', 1900, [10, 0], [10, 10], [12, 5]);
    expect(outlines(merge(pulled, 1867, ['A', 'B']), 'RES1')).toEqual(['1867→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
  });

  it('月日つきの時点でも、その月日から引き継ぐ', () => {
    const start = one(box('A', 0), box('B', 10), box('N', 20));
    const moved = move(start, 'B', timePointYearMonthDay(1900, 5, 3), [[[20, 0], [15, 0]], [[20, 10], [15, 10]]]);
    const ended = endAt(moved, 'A', timePointYearMonthDay(1918, 11, 11));
    const next = merge(ended, timePointYearMonthDay(1867, 2, 1), ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual([
      '1867/2/1→1900/5/3 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '1900/5/3→1918/11/11 [0,0 0,10 10,10 15,10 15,0 10,0]',
      '1918/11/11→∞ [10,0 10,10 15,10 15,0]',
    ]);
    expect(problems(next)).toEqual([]);
  });
});

describe('角の移動でない形の変化', () => {
  it('B512: より新しい年に主体の角が欠けた形になると、その年から結果地物も欠ける', () => {
    const cut: readonly Corner[] = [['p10_0', 10, 0], ['p20_0', 20, 0], ['t1', 20, 5], ['t2', 15, 5], ['t3', 15, 10], ['p10_10', 10, 10]];
    const root = project([hist('A', [[1800, box('A', 0)]]), hist('B', [[1800, box('B', 10)], [1900, area('B', [cut])]])]);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1900 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '1900→∞ [0,0 0,10 10,10 15,10 15,5 20,5 20,0 10,0]',
    ]);
    expect(vertexAt(next, 'RES1', 1900, 15, 5)).toBe('t2');
    expect(problems(next)).toEqual([]);
  });

  for (const at of [[12, 5], [10, 5]] as const) {
    it(`より新しい年に隣と共有する辺へ足した頂点 (${at.join(',')}) は、前の年の合体の結果にも入る`, () => {
      const start = one(box('B', 0), box('C', 10), box('D', 20));
      const added = insertVertex(start, 'B', 3000, [10, 0], [10, 10], at);
      const next = merge(added, 2000, ['C', 'D']);
      expect(vertexAt(next, 'B', 3000, at[0], at[1])).toBeDefined();
      expect(vertexAt(next, 'RES1', 3000, at[0], at[1])).toBe(vertexAt(next, 'B', 3000, at[0], at[1]));
      expect(outlines(next, 'RES1')).toEqual([
        '2000→3000 [10,0 10,10 20,10 30,10 30,0 20,0]',
        `3000→∞ [10,0 ${at.join(',')} 10,10 20,10 30,10 30,0 20,0]`,
      ]);
      expect(unsharedPoints(next, 3000)).toEqual([]);
      expect(problems(next)).toEqual([]);
    });
  }
});

describe('続きの終わりと、後に戻る主体', () => {
  it('時間的飛び地の後に戻る主体は、終わった年に結果地物から外れ、元の地物として戻る', () => {
    const root = project([hist('A', [[1800, box('A', 0), 1918], [1950, box('A', 0)]]), hist('B', [[1800, box('B', 10)]])]);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(['1867→1918 [0,0 0,10 10,10 20,10 20,0 10,0]', '1918→∞ [10,0 10,10 20,10 20,0]']);
    expect(outlines(next, 'A')).toEqual(['1800→1867 [0,0 0,10 10,10 10,0]', '1950→∞ [0,0 0,10 10,10 10,0]']);
    expect(problems(next)).toEqual([]);
  });

  it('B504: 中身の無い歴史の錨で居なくなった主体も、同じく外れて、元の地物として戻る', () => {
    const root = project([
      hist('A', [[1800, box('A', 0)], [1918, null], [1950, box('A', 0)]]),
      hist('B', [[1800, box('B', 10)]]),
    ]);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(['1867→1918 [0,0 0,10 10,10 20,10 20,0 10,0]', '1918→∞ [10,0 10,10 20,10 20,0]']);
    expect(recordAt(next, 'A', 1930)).toBeUndefined();
    expect(recordAt(next, 'A', 1950)).toBeDefined();
    expect(problems(next)).toEqual([]);
  });

  it('B504: 主体が全部、中身の無い歴史の錨で居なくなると、結果地物も最後の主体の居なくなる年に終わる', () => {
    const root = project([
      hist('A', [[1800, box('A', 0)], [1918, null], [1950, box('A', 0)]]),
      hist('B', [[1800, box('B', 10)], [1930, null], [1950, box('B', 10)]]),
    ]);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(['1867→1918 [0,0 0,10 10,10 20,10 20,0 10,0]', '1918→1930 [10,0 10,10 20,10 20,0]']);
    expect(problems(next)).toEqual([]);
  });

  it('B516: 1500 年と 1000 年に合体した後、1000 年の結果を隣と合体しても、重ならずに確定する', () => {
    const start = project([hist('A', [[500, box('A', 0)]]), hist('B', [[500, box('B', 10)]]), hist('K', [[500, box('K', 20)]])]);
    const next = merge(merge(merge(start, 1500, ['A', 'B'], 'P'), 1000, ['A', 'B'], 'Q'), 1000, ['Q1', 'K'], 'S');
    expect(outlines(next, 'S1')).toEqual([
      '1000→1500 [0,0 0,10 10,10 20,10 30,10 30,0 20,0 10,0]',
      '1500→∞ [20,0 20,10 30,10 30,0]',
    ]);
    expect(outlines(next, 'P1')).toEqual(['1500→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
    expect(problems(next)).toEqual([]);
  });
});

describe('同じ点に別々の頂点で接する主体と、隣の番号', () => {
  it('合体した年に 1 つにまとめた角は、片方の主体が終わった後も隣と同じ番号で引く', () => {
    // A と B は同じ点に別々の角を持つ。S は B の南の隣で、B と角を共有する。
    const root = endAt(one(box('A', 0), box('B', 10, 10, 0, 'b'), box('S', 10, 10, -10, 'b')), 'A', 1918);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual(['1867→1918 [0,0 0,10 10,10 20,10 20,0 10,0]', '1918→∞ [10,0 10,10 20,10 20,0]']);
    for (const year of [1867, 1918, 1950]) expect(unsharedPoints(next, year)).toEqual([]);
    expect(problems(next)).toEqual([]);
  });

  it('より新しい年に初めて同じ点に重なる角も、その年から隣と同じ番号で引く', () => {
    // B は A から離れていて、1880 年に A の東の角と同じ点まで動く（吸着ではない）。S は B の南の隣。
    const start = one(box('A', 0), box('B', 12, 10, 0, 'b'), box('S', 12, 10, -10, 'b'));
    const root = move(start, 'B', 1880, [[[12, 0], [10, 0]], [[12, 10], [10, 10]]]);
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1880 [0,0 0,10 10,10 10,0][12,0 12,10 22,10 22,0]',
      '1880→∞ [0,0 0,10 10,10 22,10 22,0 10,0]',
    ]);
    for (const year of [1867, 1880, 1950]) expect(unsharedPoints(next, year)).toEqual([]);
    expect(problems(next)).toEqual([]);
    // その後で片方の主体が終わっても、残った主体の角を隣と同じ番号で引く。
    for (const ended of ['A', 'B']) {
      const later = merge(endAt(root, ended, 1918), 1867, ['A', 'B']);
      for (const year of [1880, 1918, 1950]) expect(unsharedPoints(later, year)).toEqual([]);
      expect(problems(later)).toEqual([]);
    }
  });
});

describe('合体の後に、結果地物の辺へ足した頂点', () => {
  it('より新しい年に初めて 1 つにまとめた角の辺でも、その年の歴史の錨に入る', () => {
    // A は B から離れていて、1900 年に東の境が B の西の角と同じ点まで動く。合わせた形の角は、1900 年から 1 つの番号になる。
    const root = move(one(box('A', 0), box('B', 13, 10, 0, 'b')), 'A', 1900, [[[10, 0], [13, 0]], [[10, 10], [13, 10]]]);
    const next = insertVertex(merge(root, 1867, ['A', 'B']), 'RES1', 1880, [13, 0], [23, 0], [18, -1]);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1880 [0,0 0,10 10,10 10,0][13,0 13,10 23,10 23,0]',
      '1880→1900 [0,0 0,10 10,10 10,0][13,0 13,10 23,10 23,0 18,-1]',
      '1900→∞ [0,0 0,10 13,10 23,10 23,0 18,-1 13,0]',
    ]);
    expect(problems(next)).toEqual([]);
  });
});

describe('同じ点の別々の角の片方だけが、より新しい年に動く主体（B513 に似た形）', () => {
  for (const [id, to, moved] of [
    ['A', 9, '[0,0 0,10 10,10 9,0][10,0 10,10 20,10 30,10 30,0 20,0]'],
    ['B', 11, '[0,0 0,10 10,10 10,0][10,10 11,0 20,0 30,0 30,10 20,10]'],
  ] as const) {
    it(`${id} の角だけが動く形: 合体を重ねても、動いた角と動かない角が、主体の記録のとおりに分かれる`, () => {
      const start = one(box('A', 0), box('B', 10, 10, 0, 'b'), box('K', 20, 10, 0, 'b'));
      const root = move(start, id, 1900, [[[10, 0], [to, 0]]]);
      const next = merge(merge(root, 1867, ['A', 'B'], 'P'), 1867, ['P1', 'K'], 'Q');
      expect(outlines(next, 'Q1')).toEqual(['1867→1900 [0,0 0,10 10,10 20,10 30,10 30,0 20,0 10,0]', `1900→∞ ${moved}`]);
      expect(problems(next)).toEqual([]);
    });
  }

  // A と B は同じ点 (10,0) に別々の角を持ち、1900 年に片方だけが動く。N は離れていて、合体の後に (10,0) へ吸着する。
  // A の 1880 年の名前の錨は、動く前の角の番号を合体より新しい年にも残し、まとめた角を新しい番号にする。
  for (const [id, to] of [['B', 11], ['A', 9]] as const) {
    it(`${id} の角だけが動く形: 1 つにまとめた角へ合体の後に吸着した地物は、動く側に付いて行かない`, () => {
      const n: readonly Corner[] = [['n1', 8, -10], ['n2', 12, -10], ['n3', 10, -5]];
      const start = project([
        hist('A', [[1800, box('A', 0)], [1880, box('A', 0, 10, 0, '', 'A 改')]]),
        hist('B', [[1800, box('B', 10, 10, 0, 'b')]]),
        hist('N', [[1800, area('N', [n])]]),
      ]);
      const root = move(start, id, 1900, [[[10, 0], [to, 0]]]);
      const next = snap(merge(root, 1867, ['A', 'B']), 'N', 1870, [10, -5], 'RES1', [10, 0]);
      expect(outlines(next, 'N')).toEqual(['1800→1870 [10,-5 12,-10 8,-10]', '1870→∞ [10,0 12,-10 8,-10]']);
      expect(problems(next)).toEqual([]);
    });
  }

  it('より新しい年に初めて 1 つにまとめる角は、さらに新しい年の記録が同じ番号を別の座標で持つなら、新しい番号にする', () => {
    // B は 1880 年に A の角と同じ点に接する。その B の角 c1 は、1950 年の記録が番号を替えずに (11,0) に持つ。c1 を合わせた形に
    // 使い回すと、1950 年に同じ番号の角が 2 つの座標を持ち、B の変化が結果地物から消える。
    const touching = (lon: number): readonly Corner[] => [['c1', lon, 0], ['bp22_0', 22, 0], ['bp22_10', 22, 10], ['c2', 10, 10]];
    const root = project([
      hist('A', [[1800, box('A', 0)]]),
      hist('B', [[1800, box('B', 12, 10, 0, 'b')], [1880, area('B', [touching(10)])], [1950, area('B', [touching(11)])]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1867, ['B', 'A']);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1880 [0,0 0,10 10,10 10,0][12,0 12,10 22,10 22,0]',
      '1880→1950 [0,0 0,10 10,10 22,10 22,0 10,0]',
      '1950→∞ [0,0 0,10 10,10 10,0][10,10 11,0 22,0 22,10]',
    ]);
    expect(problems(next)).toEqual([]);
  });
});

describe('穴・飛び地・経度 180 度をまたぐ主体', () => {
  it('主体が 1 つになった後の輪も、1 つの形の中で輪の番号が重ならない', () => {
    // A は 1918 年に終わる。B は同じ年に離れた領土 i を、1930 年にもう 1 つ j を得る。1930 年の B の記録では、輪の
    // 番号が i と j で入れ替わっている（輪の番号は並び順に付くので、1918 年の i と 1930 年の j が同じ番号）。
    const main: readonly Corner[] = [['p10_0', 10, 0], ['p20_0', 20, 0], ['p20_10', 20, 10], ['p10_10', 10, 10]];
    const isle = (n: string, x: number): readonly Corner[] => [[`${n}1`, x, 0], [`${n}2`, x + 5, 0], [`${n}3`, x + 5, 5], [`${n}4`, x, 5]];
    const root = project([
      hist('A', [[1800, box('A', 0), 1918]]),
      hist('B', [[1800, area('B', [main])], [1918, area('B', [main, isle('i', 40)])], [1930, area('B', [main, isle('j', 60), isle('i', 40)])]]),
    ]);
    const next = merge(root, 1867, ['A', 'B']);
    const feature = recordAt(next, 'RES1', 1930)?.feature;
    const ids = feature?.kind === 'leaf' ? feature.shape.rings.map((r) => r.id) : [];
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('穴と離れた領土を持つ主体の変化を引き継ぎ、主体が 1 つになった後も穴と離れた領土が残る', () => {
    const hole: readonly Corner[] = [['h1', 13, 3], ['h2', 17, 3], ['h3', 17, 7], ['h4', 13, 7]];
    const main: readonly Corner[] = [['p10_0', 10, 0], ['p20_0', 20, 0], ['p20_10', 20, 10], ['p10_10', 10, 10]];
    const isle: readonly Corner[] = [['i1', 40, 0], ['i2', 45, 0], ['i3', 45, 5], ['i4', 40, 5]];
    const start = one(box('A', 0), area('B', [main, isle], [hole]));
    const moved = move(start, 'B', 1900, [[[17, 7], [18, 8]], [[45, 5], [46, 6]]]);
    const next = merge(endAt(moved, 'A', 1918), 1867, ['A', 'B']);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1900 [0,0 0,10 10,10 20,10 20,0 10,0][40,0 40,5 45,5 45,0]穴[13,3 13,7 17,7 17,3]',
      '1900→1918 [0,0 0,10 10,10 20,10 20,0 10,0][40,0 40,5 46,6 45,0]穴[13,3 13,7 18,8 17,3]',
      '1918→∞ [10,0 10,10 20,10 20,0][40,0 40,5 46,6 45,0]穴[13,3 13,7 18,8 17,3]',
    ]);
    expect(problems(next)).toEqual([]);
  });

  it('経度 180 度をまたぐ主体の変化を引き継ぐ', () => {
    const west: readonly Corner[] = [['a', 165, 0], ['b', 175, 0], ['c', 175, 10], ['d', 165, 10]];
    const east: readonly Corner[] = [['b', 175, 0], ['e', -175, 0], ['f', -175, 10], ['c', 175, 10]];
    const start = one(area('A', [west]), area('B', [east]));
    const moved = move(start, 'B', 1900, [[[-175, 0], [-170, 0]], [[-175, 10], [-170, 10]]]);
    const next = merge(endAt(moved, 'A', 1918), 1867, ['A', 'B']);
    const corners = (year: number): readonly string[] => {
      const shape = outlines(next, 'RES1').find((line) => line.startsWith(String(year)));
      return (shape ?? '').replace(/^\S+ \[|\]$/g, '').split(' ').sort();
    };
    expect(corners(1867)).toEqual(['-175,0', '-175,10', '165,0', '165,10', '175,0', '175,10']);
    expect(corners(1900)).toEqual(['-170,0', '-170,10', '165,0', '165,10', '175,0', '175,10']);
    expect(corners(1918)).toEqual(['-170,0', '-170,10', '175,0', '175,10']);
    expect(problems(next)).toEqual([]);
  });
});

describe('続きの中で集約地物になる主体（仮決定 33）', () => {
  /** 2000 年に X が C の下へ入り（C は 2000 年から集約地物と直轄領）、2300 年に X の東の境が 50 度から 55 度へ動く。 */
  const withLaterParent = (): DomainProject => {
    const start = one(box('C', 0), box('D', 10), box('X', 40));
    return move(reparent(start, 2000, ['X'], 'C'), 'X', 2300, [[[50, 0], [55, 0]], [[50, 10], [55, 10]]]);
  };
  /** その年の `parent` の下位領域のうち、直轄領。 */
  const directDomains = (root: DomainProject, year: number, parent: string): readonly string[] =>
    effectiveStateAt(root, timeOf(year), calendar)
      .features.filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === parent)
      .map((f) => String(f.id));

  /** その年に描かれる土地の広さ（度の 2 乗。角の並びから。穴の無い面だけの材料に使う）。 */
  const landAt = (root: DomainProject, year: number): number => {
    const { features, store } = effectiveStateAt(root, timeOf(year), calendar);
    return features.flatMap((f) => (f.kind === 'leaf' ? f.shape.rings : [])).reduce((sum, ring) => {
      const at = ring.vertexIds.map((id) => store.byId.get(id)!.coordinate);
      return sum + Math.abs(at.reduce((a, p, i) => a + p.lon * at[(i + 1) % at.length]!.lat - at[(i + 1) % at.length]!.lon * p.lat, 0)) / 2;
    }, 0);
  };

  it('B829: 別の国へ移り、州として戻る直轄領は、直轄領だった年だけ結果地物の直轄領にまとめる', () => {
    const start = project(['A', 'B', 'C', 'N'].map((id, i) => hist(id, [[0, box(id, i * 10)]])));
    const country = reparent(start, 300, ['C'], 'A');
    const domain = directDomains(country, 300, 'A')[0]!;
    const away = reparent(country, 500, [domain], 'N');
    const before = reparent(away, 700, [domain], 'A');
    const { state, command } = commitMerge(before, 100, ['A', 'B']);

    expect(directDomains(state, 300, 'RES1')).toHaveLength(1);
    expect(recordAt(state, domain, 500)?.feature.parentId).toBe(fid('N'));
    const returned = recordAt(state, domain, 700)?.feature;
    expect(returned?.parentId).toBe(fid('RES1'));
    expect(returned && isDirectDomainLeaf(returned)).toBe(false);
    expect(directDomains(state, 700, 'RES1')).toHaveLength(1);
    expect(problems(state)).toEqual([]);
    for (const year of [50, 100, 300, 500, 700]) expect([year, landAt(state, year)]).toEqual([year, 400]);
    // 結合に関わらない国と州の土地は変わらない。
    expect(outlines(state, 'C')).toEqual(outlines(before, 'C'));
    for (const year of [0, 300, 500]) expect(recordAt(state, 'N', year)).toEqual(recordAt(before, 'N', year));
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(state))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    const opened = alignOpenedProject(manifestToProject(parsed.manifest), calendar);
    expect(opened.rewritten).toBe(false);
    expect(projectsEqual(opened.project, state)).toBe(true);
    const undone = command.undo(state).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(command.redo(undone).state, state)).toBe(true);
  });

  it('その年から結果地物が下位領域と直轄領を持つ集約地物になり、直轄領は主体の土地のまま、下位領域の変化で動かない', () => {
    const next = merge(withLaterParent(), 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(recordAt(next, 'RES1', 1999)?.feature.kind).toBe('leaf');
    const result = recordAt(next, 'RES1', 2000)?.feature;
    expect(result?.kind).toBe('aggregate');
    const own = directDomains(next, 2000, 'RES1');
    expect(own).toHaveLength(1);
    expect(childIdsIn(effectiveStateAt(next, timeOf(2000), calendar).features, fid('RES1')).map(String).sort()).toEqual([own[0], 'X'].sort());
    expect(outlines(next, own[0]!)).toEqual(['2000→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
    // 結果地物の歴史の錨は、末端地物の間と集約地物の間の 2 本だけ（下位領域の形の変化は、下位領域の記録にある）。
    expect(outlines(next, 'RES1').map((line) => line.split(' ')[0])).toEqual(['1867→2000', '2000→∞']);
    expect(directDomains(next, 2000, 'C')).toEqual([]);
  });

  it('主体と頂点を共有していない下位領域の番号も、その隣の番号も付け替えない', () => {
    // B の角は A・C・P と別の番号（同じ点）。A は 2000 年に C の下へ入る。P は A の南の隣。
    const start = one(box('A', 0), box('B', 10, 10, 0, 'b'), box('C', 20), box('P', 0, 10, -10));
    const before = reparent(start, 2000, ['A'], 'C');
    const next = merge(before, 1867, ['B', 'C']);
    expect(problems(next)).toEqual([]);
    expect(next.histories.find((h) => String(h.featureId) === 'P')).toBe(before.histories.find((h) => String(h.featureId) === 'P'));
    expect(vertexAt(next, 'A', 2000, 10, 0)).toBe(vertexAt(before, 'A', 2000, 10, 0));
    expect(vertexAt(next, 'A', 2000, 10, 10)).toBe(vertexAt(before, 'A', 2000, 10, 10));
  });

  it('直轄領を持たない集約地物になる主体だけが続く間も、結果地物は下位領域を持って続き、直轄領はできない', () => {
    const under = (id: string, x: number, w: number) => {
      const drawn = box(id, x, w);
      return { ...drawn, feature: { ...drawn.feature, parentId: fid('C') } };
    };
    const country = { feature: createAggregateFeature(fid('C'), box('C', 0).feature.attributes, box('C', 0).feature.color), vertices: [] };
    const root = project([
      hist('C', [[1800, box('C', 0)], [2000, country]]),
      hist('D', [[1800, box('D', 10), 1950]]),
      hist('X', [[2000, under('X', 0, 5)], [2300, under('X', 0, 4)]]),
      hist('Y', [[2000, under('Y', 5, 5)], [2300, under('Y', 4, 6)]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, 'RES1').slice(0, 2)).toEqual(['1867→1950 [0,0 0,10 10,10 20,10 20,0 10,0]', '1950→2000 [0,0 0,10 10,10 10,0]']);
    for (const year of [2000, 2300]) {
      expect(recordAt(next, 'RES1', year)?.feature.kind).toBe('aggregate');
      expect(childIdsIn(effectiveStateAt(next, timeOf(year), calendar).features, fid('RES1')).map(String).sort()).toEqual(['X', 'Y']);
      expect(directDomains(next, year, 'RES1')).toEqual([]);
    }
  });

  it('直轄領を持たない集約地物になった主体に下位領域が居ない間は、結果地物も居ない', () => {
    // C は 2000 年から下位領域 X だけを持つ。X は 2100 年に一度終わり、2200 年に戻る。D は 1950 年に終わる。
    const x = box('X', 40);
    const under = { ...x, feature: { ...x.feature, parentId: fid('C') } };
    const { attributes, color } = box('C', 0).feature;
    const country = () => ({
      feature: createAggregateFeature(fid('C'), attributes, color),
      vertices: [],
    });
    const root = project([
      hist('C', [[1800, box('C', 0)], [2000, country()], [2100, country()], [2200, country()]]),
      hist('D', [[1800, box('D', 10), 1950]]),
      hist('X', [[2000, under, 2100], [2200, under]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, 'RES1')).toEqual([
      '1867→1950 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '1950→2000 [0,0 0,10 10,10 10,0]',
      '2000→2100 aggregate',
      '2200→∞ aggregate',
    ]);
  });

  it('集約地物の間に下位領域が縮んでも、縮んだ所は直轄領に入らない', () => {
    const start = reparent(one(box('C', 0), box('D', 10), box('X', 40)), 2000, ['X'], 'C');
    const next = merge(move(start, 'X', 2300, [[[50, 0], [45, 0]], [[50, 10], [45, 10]]]), 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    const own = directDomains(next, 2300, 'RES1');
    expect(own).toHaveLength(1);
    expect(outlines(next, own[0]!)).toEqual(['2000→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
  });

  it('集約地物の間にもう 1 つの主体が終わると、直轄領からその土地が外れる', () => {
    const next = merge(endAt(withLaterParent(), 'D', 2100), 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    const own = directDomains(next, 2050, 'RES1');
    expect(own).toHaveLength(1);
    expect(outlines(next, own[0]!)).toEqual([
      '2000→2100 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '2100→∞ [0,0 0,10 10,10 10,0]',
    ]);
    // 下位領域の並びが変わらない 2100 年に、結果地物自身の歴史の錨は増えない。
    expect(outlines(next, 'RES1').map((line) => line.split(' ')[0])).toEqual(['1867→2000', '2000→∞']);
  });

  it('集約地物の間に主体の直轄領の形が変わると、その年から結果地物の直轄領も変わる', () => {
    const root = withLaterParent();
    const own = directDomains(root, 2000, 'C')[0]!;
    const next = merge(move(root, own, 2200, [[[0, 0], [1, 1]]]), 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, directDomains(next, 2050, 'RES1')[0]!)).toEqual([
      '2000→2200 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '2200→∞ [0,10 1,1 10,0 20,0 20,10 10,10]',
    ]);
  });

  it('集約地物になった主体が後の年に終わると、その年から主体の土地も下位領域も結果地物に無い', () => {
    const next = merge(endAt(withLaterParent(), 'C', 2200), 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(recordAt(next, 'X', 2250)?.feature.parentId === undefined || String(recordAt(next, 'X', 2250)?.feature.parentId) !== 'RES1').toBe(true);
    const land = effectiveStateAt(next, timeOf(2250), calendar).features.filter((f) => f.kind === 'leaf').map((f) => String(f.id));
    const at2250 = recordAt(next, 'RES1', 2250)?.feature;
    expect(at2250?.kind).toBe('leaf');
    expect(land).toEqual(expect.arrayContaining(['RES1', 'X']));
    expect(outlines(next, 'RES1').at(-1)).toBe('2200→∞ [10,0 10,10 20,10 20,0]');
  });

  it('主体の下へもう 1 つの主体が入っても、土地は 1 回だけ数え、歴史の錨は増えない', () => {
    const nested = reparent(one(box('C', 0), box('D', 10), box('E', 40)), 2000, ['D'], 'C');
    const next = merge(nested, 1867, ['C', 'D']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, 'RES1')).toEqual(['1867→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
  });
});

describe('結合のダイアログの予告（確定と同じ計画から言う）', () => {
  const noticeOf = (root: DomainProject, year: number, targets: readonly string[]) =>
    mergeLaterNotice(root.histories, effectiveStateAt(root, timeOf(year), calendar).features, targets.map(fid), timeOf(year), calendar);

  it('計画の例: 形が変わる年・主体が終わる年・結果地物が終わる年を、1 年 1 行で言う', () => {
    expect(noticeOf(plannedExample(), 1867, ['A', 'B'])).toEqual({
      inheritedLines: [
        '1900年: 「B」の形の変化を引き継ぎます。',
        '1918年: 「A」が終了し、結合後の地物から「A」の部分が外れます。',
        '1946年: 結合後の地物が終了します。',
      ],
      laterAnchorLines: [],
    });
  });

  it('合体した年と、より新しい年の両方で角を作り直す形でも、確定と同じ年を言う', () => {
    // A と B の境の角は、同じ点の別々の番号。C は 1900 年に B の東の角と同じ点まで動く。B・C はより新しい年の
    // 歴史の錨でも同じ番号を参照する。
    const start = one(box('A', 0), box('B', 10, 10, 0, 'b'), box('C', 22, 10, 0, 'c'));
    const touching = move(start, 'C', 1900, [[[22, 0], [20, 0]], [[22, 10], [20, 10]]]);
    const root = move(move(touching, 'C', 1950, [[[32, 0], [33, 0]]]), 'B', 1950, [[[10, 0], [11, 1]]]);
    const next = merge(root, 1867, ['A', 'B', 'C']);
    const years = outlines(next, 'RES1').slice(1).map((line) => line.split('→')[0]);
    expect(years).toEqual(['1900', '1950']);
    expect(noticeOf(root, 1867, ['A', 'B', 'C']).inheritedLines.map((line) => line.split('年')[0])).toEqual(years);
  });

  it('同じ時点の変化は 1 行にまとめ、後に戻る主体と、引き継がない名前だけの錨も言う', () => {
    const root = project([
      hist('A', [[1800, box('A', 0), 1900], [1950, box('A', 0)]]),
      hist('B', [[1800, box('B', 10)], [1880, box('B', 10, 10, 0, '', 'B 改')], [1900, box('B', 10, 5, 0, '', 'B 改')]]),
    ]);
    expect(noticeOf(root, 1867, ['A', 'B'])).toEqual({
      inheritedLines: [
        '1900年: 「B」の形の変化を引き継ぎます。「A」が終了し、結合後の地物から「A」の部分が外れます。',
        '「A」は1950年の記録から再び存在します（結合後の地物には含まれません）。',
      ],
      laterAnchorLines: ['「B」には、1880年からの歴史の錨があります。'],
    });
  });

  it('形と一緒に名前・作業メモも変わる年は、形の変化のほかは引き継がないことを言う。形だけの年は言わず、名前だけの年は無くなる錨として言う', () => {
    const a = (y: number, name: string, memo?: string): Drawn => {
      const drawn = area('A', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], [`p0_${String(y)}`, 0, y]]], [], name);
      return memo === undefined ? drawn : { ...drawn, feature: { ...drawn.feature, detailDocument: memo } };
    };
    // A は 1880 年に名前だけ、1900 年に形と名前と作業メモ、1950 年に形だけが変わる。
    const root = project([
      hist('A', [[1800, a(10, 'A')], [1880, a(10, 'A 改')], [1900, a(13, 'A 新', 'メモ')], [1950, a(15, 'A 新', 'メモ')]]),
      hist('B', [[1800, box('B', 10)]]),
    ]);
    expect(problems(root)).toEqual([]);
    expect(noticeOf(root, 1867, ['A', 'B'])).toEqual({
      inheritedLines: ['1900年: 「A」の形の変化を引き継ぎます。', '1950年: 「A」の形の変化を引き継ぎます。'],
      laterAnchorLines: ['「A」には、1880年からの歴史の錨があります。', '「A」の1900年からの歴史の錨のうち、引き継がれるのは形の変化だけです。'],
    });
    // 確定した結果地物は、形だけを引き継ぐ（名前と作業メモは合体した年のまま）。
    const next = merge(root, 1867, ['A', 'B']);
    expect(outlines(next, 'RES1').map((line) => line.split(' ')[0])).toEqual(['1867→1900', '1900→1950', '1950→∞']);
    expect(recordAt(next, 'RES1', 1900)?.feature.attributes.name).toBe(recordAt(next, 'RES1', 1867)?.feature.attributes.name);
    expect(recordAt(next, 'RES1', 1900)?.feature.detailDocument).toBeUndefined();
  });

  describe('頂点の番号だけが替わった年', () => {
    /** X と Y は同じ点に別々の番号の角で接する。Z は Y の北の隣で Y と角を共有し、W は Z の東の隣。1900 年の X と Y の合体で、Z の角の番号だけが替わる。 */
    const renumbered = (start: DomainProject): DomainProject => {
      const root = merge(start, 1900, ['X', 'Y']);
      expect(vertexAt(root, 'Z', 1900, 10, 10)).not.toBe(vertexAt(root, 'Z', 1899, 10, 10));
      return root;
    };
    const start = one(box('X', 0), box('Y', 10, 10, 0, 'y'), box('Z', 10, 10, 10, 'y'), box('W', 20, 10, 10, 'y'));
    const SAME_SHAPE_TWICE = ['1850→1900', '1900→∞'];

    it('歴史の錨は作るが、画面は何も言わない', () => {
      const root = renumbered(start);
      expect(noticeOf(root, 1850, ['Z', 'W'])).toEqual({ inheritedLines: [], laterAnchorLines: [] });
      expect(outlines(merge(root, 1850, ['Z', 'W'], 'M'), 'M1').map((line) => line.split(' ')[0])).toEqual(SAME_SHAPE_TWICE);
    });

    it('主体どうしの境の中が同じ年に変わっていても、合わせた形が同じなら、引き継ぐ変化とは言わず、無くなる錨として言う', () => {
      const root = renumbered(insertVertex(start, 'Z', 1900, [20, 10], [20, 20], [22, 15]));
      const [first, second] = outlines(merge(root, 1850, ['Z', 'W'], 'M'), 'M1');
      expect(second?.split(' [')[1]).toBe(first?.split(' [')[1]);
      expect(noticeOf(root, 1850, ['Z', 'W'])).toEqual({
        inheritedLines: [],
        laterAnchorLines: ['「Z」には、1900年からの歴史の錨があります。', '「W」には、1900年からの歴史の錨があります。'],
      });
    });

    it('同じ年に主体が終わるなら、終わりだけを言う', () => {
      expect(noticeOf(renumbered(endAt(start, 'W', 1900)), 1850, ['Z', 'W']).inheritedLines).toEqual([
        '1900年: 「W」が終了し、結合後の地物から「W」の部分が外れます。',
      ]);
    });
  });
});

describe('合わせた形を作れない時点', () => {
  const REFUSED = '1900年の「A」と「B」を合わせた形を作成できないため、結合できません。';
  it('その年と主体の名前を言って、合体を断る', () => {
    // 1900 年の B は、経度の同じ 2 点を一周の輪と書いた、読めない形である。
    const at = (n: string, lon: number, lat: number): Corner => [n, lon, lat];
    const coast = [at('a0', 0, 40), at('a1', 120, 40), at('a2', -120, 40)];
    const bRing = [at('a0', 0, 40), at('b1', 0, 10), at('b2', 80, 10)];
    const root = project([
      hist('A', [[1800, circling(area('A', [coast]), 'north')]]),
      hist('B', [[1800, area('B', [bRing])], [1900, circling(area('B', [[at('c0', 0, 10), at('c1', 0, 20)]]), 'south')]]),
    ]);
    const result = tryMerge(root, 1867, ['A', 'B']);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    expect(result.status === PROCESS_STATUS.Rejected ? result.message : '').toBe(REFUSED);
    // ダイアログも、確定する前に同じ文を断りとして出し、進む前提の行は出さない。
    const { features } = effectiveStateAt(root, timeOf(1867), calendar);
    expect(mergeLaterNotice(root.histories, features, [fid('A'), fid('B')], timeOf(1867), calendar)).toEqual({
      refusal: REFUSED,
      inheritedLines: [],
      laterAnchorLines: [],
    });
  });
});
