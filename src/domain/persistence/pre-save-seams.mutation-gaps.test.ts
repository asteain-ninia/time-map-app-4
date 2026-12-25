// 保存の前の検査（pre-save.ts）と境の継ぎ目の検査（consistency-seams.ts）の境目を直接固定する。
// 変異検査（M19）で、既存の検査では判定の境目が守られていなかった所だけを足した。
//
//   npx vitest run src/domain/persistence/pre-save-seams.mutation-gaps.test.ts

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { fid } from '../deletion/fixtures';
import { createLeafFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { detectUnsharedSeams, tJunctionKeys, UNSHARED_SEAM_DETAIL } from './consistency-seams';
import { CAL, singleAnchorHistory } from './fixtures';
import {
  PRE_SAVE_PROBLEM,
  preSaveBlockMessage,
  preSaveConfirmLines,
  type PreSaveProblem,
} from './pre-save';
import type { FeatureHistory } from './serialize';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

type Corner = readonly [id: string, lon: number, lat: number];
const bodies = (corners: readonly Corner[]): Vertex[] =>
  corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

const area = (id: string, name: string, corners: readonly Corner[]): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r0`), corners.map(([v]) => asVertexId(v)))]),
  );

const standing = (
  id: string,
  feature: Feature,
  corners: readonly Corner[],
  year = 0,
  bodyCorners: readonly Corner[] = corners,
): FeatureHistory => singleAnchorHistory(id, [feature], createVertexStore(bodies(bodyCorners)), year);

const seams = (histories: FeatureHistory[]): string[] =>
  detectUnsharedSeams(histories, [timePointYear(0), timePointYear(300)], calendar).map(
    (f) => `${f.detail}:${f.featureIds.map(String).join(',')}:${f.featureNames.join(',')}:${String(f.atTime.year)}`,
  );

// 甲（A）は (0,0)〜(10,10)、乙（B）は (10,0)〜(20,10)。境は経度 10 度の線。
const A: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]];
const B_SHARED: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]];
const B_OWN_IDS: readonly Corner[] = [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]];

describe('preSaveBlockMessage — 止める理由の内訳', () => {
  const nameOf = (id: ReturnType<typeof fid>): string => `名前-${String(id)}`;

  it('持ち主のない歴史だけが 1 件なら、その 1 件として言う（存在しない上位領域の話は出さない）', () => {
    const problems: PreSaveProblem[] = [{ kind: PRE_SAVE_PROBLEM.OrphanHistory, featureId: fid('gone') }];
    const message = preSaveBlockMessage(problems, nameOf);
    expect(message).toContain('持ち主のない歴史が 1 件あります（名前-gone）');
    expect(message).not.toContain('存在しない上位領域');
    expect(message).not.toContain('ほか');
  });

  it('持ち主のない歴史が 2 件と、存在しない上位領域を指す地物が 1 件なら、それぞれの件数で言う', () => {
    const problems: PreSaveProblem[] = [
      { kind: PRE_SAVE_PROBLEM.OrphanHistory, featureId: fid('gone1') },
      { kind: PRE_SAVE_PROBLEM.OrphanHistory, featureId: fid('gone2') },
      { kind: PRE_SAVE_PROBLEM.DanglingParent, featureId: fid('child'), parentId: fid('gone-parent') },
    ];
    const message = preSaveBlockMessage(problems, nameOf);
    expect(message).toContain('持ち主のない歴史が 2 件あります（名前-gone1 ほか）');
    expect(message).toContain('存在しない上位領域を参照している地物が 1 件あります（名前-child）');
  });
});

describe('preSaveConfirmLines — 下位領域の一覧の食い違い', () => {
  it('食い違っている下位領域が居れば名前を並べ、居なければ並べない', () => {
    const base: PreSaveProblem = {
      kind: PRE_SAVE_PROBLEM.ChildListMismatch,
      featureId: fid('agg'),
      atTime: timePointYear(1200),
    };
    const nameOf = (id: ReturnType<typeof fid>): string => `名前-${String(id)}`;
    const yearLabel = (at: { year: number }): string => `${String(at.year)}年`;
    const withRelated = preSaveConfirmLines([{ ...base, relatedIds: [fid('a'), fid('b')] }], nameOf, yearLabel);
    expect(withRelated).toEqual([
      '「名前-agg」の下位領域の一覧が、1200年の実際の所属と一致していません（名前-a・名前-b）' +
        ' → 次回開くときに、一覧を各年の実際の所属に合わせます',
    ]);
    const withoutRelated = preSaveConfirmLines([{ ...base, relatedIds: [] }], nameOf, yearLabel);
    expect(withoutRelated).toEqual([
      '「名前-agg」の下位領域の一覧が、1200年の実際の所属と一致していません' +
        ' → 次回開くときに、一覧を各年の実際の所属に合わせます',
    ]);
  });
});

describe('detectUnsharedSeams — 報告の並びと名前', () => {
  it('同じ年の組は、地物 id の順に並べる（見つけた順ではない）', () => {
    const m: readonly Corner[] = [['m0', 0, 0], ['m1', 10, 0], ['m2', 10, 10], ['m3', 0, 10]];
    const n: readonly Corner[] = [['n0', 10, 0], ['n1', 20, 0], ['n2', 20, 10], ['n3', 10, 10]];
    const a: readonly Corner[] = [['a0', 50, 0], ['a1', 60, 0], ['a2', 60, 10], ['a3', 50, 10]];
    const b: readonly Corner[] = [['b0', 60, 0], ['b1', 70, 0], ['b2', 70, 10], ['b3', 60, 10]];
    const histories = [
      standing('M', area('M', '丙国', m), m),
      standing('N', area('N', '丁国', n), n),
      standing('A', area('A', '甲国', a), a),
      standing('Z', area('Z', '乙国', b), b),
    ];
    expect(seams(histories)).toEqual([
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:A,Z:甲国,乙国:0`,
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:M,N:丙国,丁国:0`,
    ]);
  });

  it('年の違う組は、最初に見つかった年の順に並べる（見つけた順ではない）', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]];
    const b: readonly Corner[] = [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]];
    const c: readonly Corner[] = [['c0', 50, 0], ['c1', 60, 0], ['c2', 60, 10], ['c3', 50, 10]];
    const d: readonly Corner[] = [['d0', 60, 0], ['d1', 70, 0], ['d2', 70, 10], ['d3', 60, 10]];
    const histories = [
      standing('A', area('A', '甲国', a), a, 300),
      standing('B', area('B', '乙国', b), b, 300),
      standing('C', area('C', '丙国', c), c),
      standing('D', area('D', '丁国', d), d),
    ];
    expect(seams(histories)).toEqual([
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:C,D:丙国,丁国:0`,
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:A,B:甲国,乙国:300`,
    ]);
  });

  it('同じ年に同じ組が別の記録でも見つかるなら、最初に見つけた記録の名前で言う', () => {
    // 甲の歴史の錨には甲（旧名）と乙が載り、乙の歴史の錨には乙と甲（新名）が載る。
    const histories = [
      singleAnchorHistory(
        'A',
        [area('A', '甲国', A), area('B', '乙国', B_OWN_IDS)],
        createVertexStore(bodies([...A, ...B_OWN_IDS])),
      ),
      singleAnchorHistory(
        'B',
        [area('B', '乙国', B_OWN_IDS), area('A', '甲新国', A)],
        createVertexStore(bodies([...B_OWN_IDS, ...A])),
      ),
    ];
    expect(seams(histories)).toEqual([
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:A,B:甲国,乙国:0`,
    ]);
  });
});

describe('detectUnsharedSeams / tJunctionKeys — 体の無い頂点', () => {
  it('輪が体の無い頂点を引いていても、その辺を飛ばして落ちない（範囲を絞る道でも）', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['ghost', 10, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const histories = [
      standing('A', area('A', '甲国', a), a, 0, a.filter(([id]) => id !== 'ghost')),
      standing('B', area('B', '乙国', B_SHARED), B_SHARED),
    ];
    expect(seams(histories)).toEqual([]);
    expect(tJunctionKeys(histories, [timePointYear(0)], CAL, { point: () => true, edge: () => true })).toEqual(
      new Set(),
    );
  });
});

describe('tJunctionKeys — 範囲を絞る道', () => {
  it('相手の辺を囲む四角の中にあっても、辺の上に乗っていない頂点は T 字と言わない', () => {
    // 乙の斜めの辺は (10,0)→(20,10)。甲の角 (12,8) はその辺を囲む四角の中だが、辺からは離れている。
    const a: readonly Corner[] = [['a0', 12, 8], ['a1', 14, 8], ['a2', 14, 9], ['a3', 12, 9]];
    const b: readonly Corner[] = [['b0', 10, 0], ['b1', 20, 10], ['b2', 10, 10]];
    const histories = [standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', b), b)];
    expect(tJunctionKeys(histories, [timePointYear(0)], CAL, { point: () => true, edge: () => true })).toEqual(
      new Set(),
    );
    expect(tJunctionKeys(histories, [timePointYear(0)], CAL)).toEqual(new Set());
  });
});

describe('detectUnsharedSeams — T 字ではない形', () => {
  it('相手が同じ位置に別の id の頂点を持てば、T 字ではなく座標が同じ組としてだけ言う', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 10, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const b: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10], ['bm', 10, 5]];
    const histories = [standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', b), b)];
    expect(seams(histories)).toEqual([
      `${UNSHARED_SEAM_DETAIL.SameCoordinate}:A,B:甲国,乙国:0`,
    ]);
  });

  it('相手が同じ id の頂点を別の位置で引いていれば、共有頂点として T 字と言わない', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 10, 5], ['a2', 10, 10], ['a3', 0, 10]];
    // 乙は am を引くが、乙の頂点表では am は東の辺の途中 (20,5) にある。
    const b: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['am', 20, 5], ['b2', 20, 10], ['a2', 10, 10]];
    const histories = [standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', b), b)];
    expect(seams(histories)).toEqual([]);
  });
});
