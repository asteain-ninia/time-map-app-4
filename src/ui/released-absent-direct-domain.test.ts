// 重なりの解決で削った面が引かなくなった頂点を直轄領から落とす処理（`promotion/direct-domain-released.ts`）は、その年に
// 存在しない直轄領を対象にしない（B1040）。上位領域がまだ始まっていない年の直轄領の記録から落とすと、同じ歴史の錨が続く
// 後の年の、編集していない直轄領の形から頂点が消える。
//
//   npx vitest run src/ui/released-absent-direct-domain.test.ts

import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { detectUnsharedSeamInconsistencies } from '../domain/persistence/index';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { applyToEnd } from '../test-support/apply-to-end';

import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { aggOf, calendar, existing, F, hist, issues, leafOf, project, verts, Y } from './fixtures-vanish-shape';
import { featureByIdAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Point = readonly [string, number, number];
const A: Point = ['a', 10, 0];
const M: Point = ['m', 10, 5];
const B: Point = ['b', 10, 10];

const face = (id: string, year: number, points: readonly Point[], opts: Parameters<typeof leafOf>[2] = {}, end?: number): FeatureHistory =>
  hist(id, [{ year, ...(end === undefined ? {} : { end }), features: [leafOf(id, points.map(([v]) => v), opts)], vertices: verts(points) }]);

/**
 * D は P の直轄領で、記録は 200 年から。P は `parentFrom` 年から存在する。X（`xFrom`〜300 年）は D の西の辺の途中の
 * 頂点 m を参照する三角形。K（100〜`kEnd` 年）は D の西側に離れた四角形。
 */
function world({ parentFrom = 300, xFrom = 250, kEnd = 300, others = [] }: {
  readonly parentFrom?: number;
  readonly xFrom?: number;
  readonly kEnd?: number | null;
  readonly others?: readonly FeatureHistory[];
}): DomainRoot {
  return project([
    hist('P', [{ year: parentFrom, features: [aggOf('P')], vertices: [] }]),
    face('C', parentFrom, [['c0', 20, 0], ['c1', 30, 0], ['c2', 30, 10], ['c3', 20, 10]], { parent: 'P' }),
    face('D', 200, [A, ['c0', 20, 0], ['c3', 20, 10], B, M], { parent: 'P', directDomain: true }),
    face('X', xFrom, [['x0', 8.5, 4], M, ['x2', 8.5, 6]], {}, 300),
    face('K', 100, [['k0', 0, 0], ['k1', 8, 0], ['k2', 8, 10], ['k3', 0, 10]], {}, kEnd ?? undefined),
    ...others,
  ]);
}

/** 250 年に K を東へ 2 度動かし、重なりは K を残す。 */
function moveK(root: DomainRoot): DomainRoot {
  let n = 0;
  const binding = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  }, UI_COMMAND_LABEL.VertexMove);
  const proposal = createEditProposal(F('K'), Y(250), {
    feature: featureByIdAt(root, Y(250), F('K'))!,
    vertices: verts([['k0', 2, 0], ['k1', 10, 0], ['k2', 10, 10], ['k3', 2, 10]]),
  });
  const asked = binding.startProcess(proposal);
  if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`重なりを聞かない: ${asked.status}`);
  const done = applyToEnd(binding, proposal)(asked.conflicts.map((c) => ({
    conflictId: c.id,
    priorityFeatureId: F('K'),
    adjustFeatureId: c.a.featureId === F('K') ? c.b.featureId : c.a.featureId,
  })));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${done.status}`);
  return done.state;
}

const cites = (root: DomainRoot, id: string, year: number): boolean => {
  const found = featureByIdAt(root, Y(year), F(id));
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} は ${String(year)} 年に居ない`);
  return referencedVertexIds(found).includes(asVertexId('m'));
};
const historyOf = (root: DomainRoot, id: string): FeatureHistory | undefined => root.histories.find((h) => h.featureId === F(id));
/**
 * D に関わる、境界の途中に片方の面だけが参照する頂点が残る行。K の移動した角と D の角は、吸着していないため
 * 数えない。
 */
const seams = (root: DomainRoot): string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).filter((i) => i.detail === 't-junction' && i.featureIds.includes(F('D')))
    .map((i) => `${i.featureIds.map(String).sort().join(',')}@${String(i.atTime?.year)}`);

/** 国 Q（300 年から）の直轄領 W。記録は 200 年からで、D と境 a–m–b を共有する。 */
const absentNeighbour = (): FeatureHistory[] => [
  hist('Q', [{ year: 300, features: [aggOf('Q')], vertices: [] }]),
  face('E', 300, [['e0', -20, 0], ['w0', -10, 0], ['w3', -10, 10], ['e3', -20, 10]], { parent: 'Q' }),
  face('W', 200, [['w0', -10, 0], A, M, B, ['w3', -10, 10]], { parent: 'Q', directDomain: true }),
];

describe('その年に存在しない直轄領から、削った面の引かなくなった頂点を落とさない（B1040）', () => {
  it('250 年の解決は、300 年から存在する直轄領の記録を変えない', () => {
    const before = world({});
    expect(existing(before, 250)).not.toContain('D');
    const after = moveK(before);
    expect(historyOf(after, 'D')).toEqual(historyOf(before, 'D'));
    expect(existing(after, 300)).toContain('D');
    expect(cites(after, 'D', 300)).toBe(true);
    // K の辺と D の記録の年が重なるので、K が頂点を引く。
    expect(cites(after, 'K', 250)).toBe(true);
    expect(seams(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
  });

  it('動かした面が、直轄領の存在する年まで続くなら、直轄領の記録を変えずに動かした面が頂点を引く', () => {
    const before = world({ kEnd: null });
    const after = moveK(before);
    expect(historyOf(after, 'D')).toEqual(historyOf(before, 'D'));
    expect(cites(after, 'K', 300)).toBe(true);
    expect(seams(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
  });

  it('隣り合う 2 つの直轄領がどちらも存在しない年なら、両方の記録を変えない', () => {
    const before = world({ others: absentNeighbour() });
    const after = moveK(before);
    for (const id of ['D', 'W']) expect(historyOf(after, id), id).toEqual(historyOf(before, id));
    expect(seams(after)).toEqual([]);
  });

  it('存在する直轄領と存在しない直轄領が頂点を共有していれば、どちらからも落とさず、共有を保つ', () => {
    const before = world({ parentFrom: 200, others: absentNeighbour() });
    expect(existing(before, 250)).toContain('D');
    expect(existing(before, 250)).not.toContain('W');
    const after = moveK(before);
    for (const id of ['D', 'W']) expect(historyOf(after, id), id).toEqual(historyOf(before, id));
    expect(cites(after, 'K', 250)).toBe(true);
    expect(seams(after)).toEqual([]);
  });
});

describe('変わらない形', () => {
  it('250 年に存在する直轄領からは落とす', () => {
    const after = moveK(world({ parentFrom: 200 }));
    for (const year of [200, 250, 300]) expect(cites(after, 'D', year), `${String(year)} 年`).toBe(false);
    expect(seams(after)).toEqual([]);
  });

  it('削った面が 200 年から頂点を引いていれば、直轄領は頂点を保つ', () => {
    const after = moveK(world({ xFrom: 200 }));
    expect(cites(after, 'D', 300)).toBe(true);
    expect(seams(after)).toEqual([]);
  });

  it('300 年からの普通の面が頂点を引いていれば、直轄領も普通の面も頂点を保つ', () => {
    const after = moveK(world({ others: [face('W', 300, [['w0', 0, 0], A, M, B, ['w3', 0, 10]])] }));
    for (const id of ['D', 'W']) expect(cites(after, id, 300), id).toBe(true);
    expect(seams(after)).toEqual([]);
  });
});
