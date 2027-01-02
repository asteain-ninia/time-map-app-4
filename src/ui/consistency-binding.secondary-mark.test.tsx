// 確定の出口でも、二次錨の印は勝手に変わらない（B1520）。
//
// 見本: 国 P（1000〜1700 年、1900 年に戻る）の下に、州 H と直轄領 D。D の右隣に最上位の面 W。
// 1800 年（P が終わっている年）に D の角を動かすと、確定は「P の戻る 1900 年からの記録を、確定の前の
// とおりに戻す」（`keptFrom`）。戻す処理は、記録を割り、切り、確定の前の記録を写し直す。
// 前からある二次錨の印が残ることを、手で印を付けた記録で確かめる。この確定が足す記録は、隣の 1800 年の
// 記録（動かした共有頂点。二次錨）と、1900 年で割ってできる記録（直轄領がまた存在する年。歴史の錨）。

import { describe, expect, it } from 'vitest';

import { withEntrySecondary } from '../domain/anchor-series';
import { withName } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { withAttributes, type Feature, type LeafFeature } from '../domain/feature';
import { projectsEqual } from '../domain/persistence/serialize';
import { defaultDirectDomainName } from '../domain/promotion/direct-domain';
import { asRingId, asVertexId } from '../domain/ids';
import { getVertex } from '../domain/vertex';
import { createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { sameRecords } from './same-records';

const V = verts([
  ['h0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['h3', 0, 10],
  ['d1', 20, 0], ['d2', 20, 10], ['w1', 30, 0], ['w2', 30, 10],
]);
const RINGS = { H: ['h0', 'q', 'p', 'h3'], D: ['q', 'd1', 'd2', 'p'], W: ['d1', 'w1', 'w2', 'd2'] } as const;
const held = (ids: readonly string[]) => V.filter((v) => ids.includes(String(v.id)));
/** `name` を付けると、その名前の記録（前の記録と中身が違う）。 */
const state = (id: 'H' | 'D' | 'W', opts: { readonly parent?: string; readonly directDomain?: boolean; readonly name?: string } = {}) => {
  const leaf = leafOf(id, RINGS[id], opts);
  return {
    features: [opts.name === undefined ? leaf : withAttributes(leaf, withName(leaf.attributes, opts.name))],
    vertices: held(RINGS[id]),
  };
};
const country = () => ({ features: [aggOf('P')], vertices: [] });

/** [地物, 記録の始まる年] の記録を二次錨にした見本。 */
function world(secondary: ReadonlyArray<readonly [string, number]>): DomainRoot {
  const root = project([
    hist('P', [{ year: 1000, end: 1700, ...country() }, { year: 1900, ...country() }]),
    hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }, { year: 1500, ...state('H', { parent: 'P', name: '西州' }) }]),
    hist('D', [{ year: 1000, ...state('D', { parent: 'P', directDomain: true, name: defaultDirectDomainName('Pの名') }) }]),
    hist('W', [
      { year: 0, ...state('W') },
      { year: 1750, ...state('W', { name: '東国' }) },
      { year: 2000, ...state('W', { name: '東方国' }) },
    ]),
  ]);
  return {
    ...root,
    histories: root.histories.map((h) => ({
      featureId: h.featureId,
      series: {
        entries: h.series.entries.map((e) =>
          withEntrySecondary(e, secondary.some(([id, year]) => F(id) === h.featureId && e.start.year === year))),
      },
    })),
  };
}
// 編集する D には印を付けない（二次錨の年にユーザーが書き込むと歴史の錨に変わる。
// `consistency-binding.secondary-writers.test.tsx`）。
const MARKED: ReadonlyArray<readonly [string, number]> = [['H', 1500], ['W', 1750], ['W', 2000]];

let n = 0;
const accessOf = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
  nextRingId: () => asRingId(`nr${String((n += 1))}`),
});
/** 1800 年に、D の右上の角（W と共有）と左上の角（H と共有）を動かす。 */
function moveCorners(root: DomainRoot): DomainRoot {
  const d = featuresAt(root, Y(1800)).find((f): f is LeafFeature => f.id === F('D') && f.kind === 'leaf')!;
  const proposal = createEditProposal(F('D'), Y(1800), { feature: d as Feature, vertices: verts([['d2', 22, 12], ['p', 11, 11]]) });
  const result = createLiveEditBinding(accessOf(root)).startProcess(proposal);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  expect(projectsEqual(result.command.undo(result.state).state, root)).toBe(true);
  return result.state;
}
/** 地物 `id` の記録を「始まる年＋歴（歴史の錨）か二（二次錨）」で並べる。 */
const marksOf = (root: DomainRoot, id: string): string =>
  root.histories.find((h) => h.featureId === F(id))!.series.entries
    .map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}`).join(' ');
const lonOf = (root: DomainRoot, year: number, vertex: string): number | undefined =>
  getVertex(verticesAt(root, Y(year)), asVertexId(vertex))?.coordinate.lon;

describe('確定の出口（確定の前の記録へ戻す経路）で、二次錨の印が残る', () => {
  it('見本の確定は、1900 年からの記録を確定の前へ戻している', () => {
    const done = moveCorners(world([]));
    expect([1850, 1950, 2050].map((year) => lonOf(done, year, 'd2'))).toEqual([22, 20, 20]);
    expect([1850, 1950].map((year) => lonOf(done, year, 'p'))).toEqual([11, 10]);
    // 隣の H と W の 1800 年の記録は、動かした共有頂点を入れるために足した二次錨。1900 年で分割した記録は
    // 歴史の錨。
    expect(['P', 'H', 'D', 'W'].map((id) => marksOf(done, id))).toEqual([
      '1000歴 1900歴', '0歴 1500歴 1800二 1900歴', '1000歴 1800歴 1900歴', '0歴 1750歴 1800二 1900歴 2000歴',
    ]);
    expect(issues(done)).toEqual([]);
    expect(preSave(done)).toEqual([]);
  });

  it('手で二次錨にした記録の印は、触っていない記録・割った記録・戻した記録で残り、足した記録の印は理由で決まる', () => {
    const before = world(MARKED);
    const done = moveCorners(before);
    // P: 触っていない。
    expect(marksOf(done, 'P')).toBe('1000歴 1900歴');
    // H: 1500 年の二次錨は残る。1800 年は隣として足した二次錨。1900 年は、1500 年の二次錨を分割した
    // 続きだが、印は元の記録ではなく、分割した理由（直轄領がまた存在する年）で決まるので歴史の錨。
    expect(marksOf(done, 'H')).toBe('0歴 1500二 1800二 1900歴');
    // D（編集した地物）: 1800 年はユーザーの編集、1900 年は割った続き。
    expect(marksOf(done, 'D')).toBe('1000歴 1800歴 1900歴');
    // W: 1750 年の二次錨は残る。2000 年は確定前の記録を戻したもので、印も確定前のまま。
    expect(marksOf(done, 'W')).toBe('0歴 1750二 1800二 1900歴 2000二');
    // 印のほかは、印の無い見本の確定と同じ。
    const plain = moveCorners(world([]));
    const unmarked = (root: DomainRoot): DomainRoot => ({
      ...root,
      histories: root.histories.map((h) => ({ featureId: h.featureId, series: { entries: h.series.entries.map((e) => withEntrySecondary(e, false)) } })),
    });
    const ids = (root: DomainRoot): string[][] => root.histories.map((h) => h.series.entries.map((e) => String(e.anchor.id)));
    expect(ids(done)).toEqual(ids(plain));
    expect(projectsEqual(unmarked(done), unmarked(plain))).toBe(true);
    expect(projectsEqual(done, plain)).toBe(false);
    // 保存して開き直しても残る。
    expect(['P', 'H', 'D', 'W'].map((id) => marksOf(reopen(done), id))).toEqual(['P', 'H', 'D', 'W'].map((id) => marksOf(done, id)));
    expect(issues(done)).toEqual([]);
    expect(preSave(done)).toEqual([]);
  });

  it('確定が触らない地物の系列は、同じ参照のまま', () => {
    const before = world(MARKED);
    const done = moveCorners(before);
    const seriesOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id))!.series;
    expect(seriesOf(done, 'P')).toBe(seriesOf(before, 'P'));
  });
});

describe('印だけが違う記録を、編集の前後で同じとみなさない', () => {
  it('取り消しの履歴に積むかの判定（sameRecords）が、印の違いを見る', () => {
    const [plain, marked] = [world([]), world([['W', 1750]])];
    expect(sameRecords(plain, world([]), false)).toBe(true);
    expect(sameRecords(plain, marked, false)).toBe(false);
    expect(sameRecords(plain, marked, true)).toBe(false);
    expect(sameRecords(marked, world([['W', 1750]]), true)).toBe(true);
  });
});
