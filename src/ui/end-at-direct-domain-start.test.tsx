// 1 枚の面の国が、州を描いた年ちょうどで終わっている記録（B674。所有者の答え 2026-12-26: 1 年後に終わらせたときと同じく、
// 残りの土地は直轄領だった地物が最上位の地物として持つ）。国の集約地物の記録は 1 日も残らないので、読む側
// （`domain/hierarchy/existence.ts` の決まり 3 の (c)）は、直轄領の記録が国の終わりの年ちょうどから始まることで見分ける。
// ［○年で終了する］は歴史の錨の始まる年ちょうどでは押せない（終了年の欄と同じ）ので、記録は系列を切って作る。

import { describe, expect, it } from 'vitest';

import { editFeatureInterval, endHereSurvivalRefusal } from '../domain/affiliation/interval-edit';
import { cutSeries } from '../domain/affiliation/series-intervals';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { isDirectDomainLeaf } from '../domain/feature';
import { existenceIndexOf } from '../domain/hierarchy/existence';
import { asRingId, asVertexId } from '../domain/ids';
import { projectsEqual } from '../domain/persistence/serialize';
import { getVertex } from '../domain/vertex';
import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { F, Y, calendar, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';

let n = 0;
const accessOf = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
  nextRingId: () => asRingId(`nr${String((n += 1))}`),
});
function committed(before: DomainRoot, result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  expect(projectsEqual(result.command.undo(result.state).state, before)).toBe(true);
  return result.state;
}
const box = (id: string, x0: number, y0: number, x1: number, y1: number) => ({
  ring: [0, 1, 2, 3].map((i) => `${id}${String(i)}`),
  vertices: verts([[`${id}0`, x0, y0], [`${id}1`, x1, y0], [`${id}2`, x1, y1], [`${id}3`, x0, y1]]),
});
/** 国 N の中に州を描く。 */
function draw(root: DomainRoot, id: string, year: number, x0: number, x1: number): DomainRoot {
  const { ring, vertices } = box(id, x0, 50, x1, 60);
  const proposal = createEditProposal(F(id), Y(year), { feature: leafOf(id, ring, { parent: 'N' }), vertices, sharedCandidateIds: new Map() });
  return committed(root, createLiveAddBinding(accessOf(root)).startProcess(proposal));
}
/** 1000 年からの 1 枚の面の国 N（経度 0〜40）に、1200 年に州 P（経度 10〜20）を描いた世界。 */
const world = (): DomainRoot => {
  const { ring, vertices } = box('n', 0, 40, 40, 80);
  return draw(project([hist('N', [{ year: 1000, features: [leafOf('N', ring)], vertices }])]), 'P', 1200, 10, 20);
};
const isDomain = (id: string): boolean => id !== 'N' && id !== 'P' && id !== 'Q';
const directDomain = (root: DomainRoot): string => root.histories.map((h) => String(h.featureId)).find(isDomain)!;
function interval(root: DomainRoot, id: string, startYear: number, op: Partial<AnchorIntervalEditIntent> & { readonly op: AnchorIntervalEditIntent['op'] }): DomainRoot {
  const entry = root.histories.find((h) => h.featureId === F(id))!.series.entries.find((e) => e.start.year === startYear)!;
  const begun = createLiveIntervalBinding(accessOf(root)).start({ featureId: F(id), anchorId: entry.anchor.id, ...op } as AnchorIntervalEditIntent);
  if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
  return committed(root, begun.result);
}
const endHere = (root: DomainRoot, startYear: number, year: number): DomainRoot =>
  interval(root, 'N', startYear, { op: ANCHOR_INTERVAL_OP.EndHere, at: Y(year) });
/** N の記録を `year` 年から先だけ無くす（`year` 年に始まる歴史の錨は残らない）。 */
const cutFrom = (root: DomainRoot, year: number): DomainRoot => {
  const result = editFeatureInterval(root.histories, F('N'), (series) => ({
    ok: true, series: cutSeries(series, F('N'), [{ start: Y(year), end: null }], calendar),
  }), calendar);
  if (!result.ok) throw new Error('断られた');
  return { ...root, histories: result.histories };
};
const setEnd = (root: DomainRoot, startYear: number, year: number | null): DomainRoot =>
  interval(root, 'N', startYear, { op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: year === null ? null : Y(year) });
const changeStart = (root: DomainRoot, id: string, from: number, to: number): DomainRoot =>
  interval(root, id, from, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(to) });
function deleteFeature(root: DomainRoot, id: string): DomainRoot {
  return { ...root, histories: deleteFeatureFromHistories(root.histories, F(id), calendar)!.histories };
}
/** その年に、州の外の土地（経度 30.3・緯度 70.7）を持つ地物。直轄領として居るなら「Nの直轄領」、最上位なら「残った直轄領」。 */
function holder(root: DomainRoot, year: number): string {
  const store = verticesAt(root, Y(year));
  const [x, y] = [30.3, 70.7];
  return featuresAt(root, Y(year)).flatMap((f) => {
    if (f.kind !== 'leaf') return [];
    const crossings = f.shape.rings.reduce((sum, ring) => {
      const p = ring.vertexIds.map((id) => getVertex(store, id)!.coordinate);
      return sum + p.filter((a, i) => {
        const b = p[(i + 1) % p.length]!;
        return a.lat > y !== b.lat > y && x < a.lon + ((y - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon);
      }).length;
    }, 0);
    if (crossings % 2 === 0) return [];
    if (!isDomain(String(f.id))) return [String(f.id)];
    return [isDirectDomainLeaf(f) ? `${String(f.parentId)}の直轄領` : f.parentId === undefined ? '残った直轄領' : `${String(f.parentId)}の下`];
  }).join('+');
}
const holders = (root: DomainRoot, years: readonly number[]): string[] => years.map((year) => holder(root, year));
const quiet = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(preSave(root)).toEqual([]);
  expect(issues(reopen(root))).toEqual([]);
};
const YEARS = [1000, 1199, 1200, 1201, 1500];

describe('州を描いた年ちょうどで国が終わっている（B674）', () => {
  it('残りの土地は、1 年後に終わらせたときと同じく、直轄領だった地物が最上位の地物として持つ', () => {
    const before = world();
    expect(holders(before, YEARS)).toEqual(['N', 'N', 'Nの直轄領', 'Nの直轄領', 'Nの直轄領']);
    const done = cutFrom(before, 1200);
    expect(holders(done, YEARS)).toEqual(['N', 'N', '残った直轄領', '残った直轄領', '残った直轄領']);
    expect(holders(endHere(before, 1200, 1201), YEARS)).toEqual(['N', 'N', 'Nの直轄領', '残った直轄領', '残った直轄領']);
    quiet(done);
  });

  it('［1200年で終了する］は、1200 年の歴史の錨が残るので押せない', () => {
    const { histories } = world();
    const series = histories.find((h) => h.featureId === F('N'))!.series;
    expect(endHereSurvivalRefusal(series, F('N'), Y(1200), calendar, () => existenceIndexOf(histories, calendar))).toBe('endHereAtLaterAnchor');
  });

  it('州の開始年を変更してから、その年で終わっていても同じ', () => {
    const done = cutFrom(changeStart(world(), 'P', 1200, 1250), 1250);
    expect(holders(done, [1200, 1249, 1250, 1500])).toEqual(['N', 'N', '残った直轄領', '残った直轄領']);
    quiet(done);
  });

  it('後の年にもう 1 つ州を描いてあっても同じ', () => {
    const done = cutFrom(draw(world(), 'Q', 1300, 25, 35), 1200);
    expect(holders(done, [1200, 1300])).toEqual(['残った直轄領', '残った直轄領']);
    quiet(done);
  });

  it('終了年を外すと、終わらせる前の記録に戻る', () => {
    const before = world();
    const back = setEnd(cutFrom(before, 1200), 1000, null);
    expect(holders(back, YEARS)).toEqual(holders(before, YEARS));
    expect(back.histories.map((h) => String(h.featureId))).toEqual(before.histories.map((h) => String(h.featureId)));
    quiet(back);
  });

  it('終了年を後ろへ延ばす・さらに外すと、延ばした分だけ直轄領に戻り、同じ土地を 2 つの地物が持たない', () => {
    const later = setEnd(cutFrom(world(), 1200), 1000, 1300);
    expect(holders(later, [1199, 1200, 1299, 1300, 1500])).toEqual(['N', 'Nの直轄領', 'Nの直轄領', '残った直轄領', '残った直轄領']);
    quiet(later);
    const open = setEnd(later, 1200, null);
    expect(holders(open, [1200, 1300, 1500])).toEqual(Array(3).fill('Nの直轄領'));
    quiet(open);
  });

  it('終了年をさらに古い年へ動かしても、居た年の土地は残る', () => {
    const done = setEnd(cutFrom(world(), 1200), 1000, 1100);
    expect(holders(done, [1099, 1100, 1199, 1200, 1500])).toEqual(['N', '', '', '残った直轄領', '残った直轄領']);
    quiet(done);
  });

  it('国や州をすべての年から削除しても、残った直轄領は変わらない', () => {
    const ended = cutFrom(world(), 1200);
    for (const id of ['N', 'P']) {
      const done = deleteFeature(ended, id);
      expect(holders(done, [1200, 1500]), id).toEqual(['残った直轄領', '残った直轄領']);
      quiet(done);
    }
  });

  it('残った直轄領の開始年を後ろへ動かしても、動かした先の年から居る', () => {
    const ended = cutFrom(world(), 1200);
    const done = changeStart(ended, directDomain(ended), 1200, 1250);
    expect(holders(done, [1200, 1249, 1250, 1500])).toEqual(['', '', '残った直轄領', '残った直轄領']);
    quiet(done);
  });

  it('州を描いた年より前に国を終わらせたときは、州を描いた年までだけ居なくなる', () => {
    const done = endHere(world(), 1000, 1150);
    expect(holders(done, [1149, 1150, 1199, 1200, 1500])).toEqual(['N', '', '', 'Nの直轄領', 'Nの直轄領']);
    quiet(done);
  });
});
