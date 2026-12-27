// 1 つの歴史の錨を直しても、直していない歴史の錨の値と形は変わらない（所有者の答え 2026-12-26: 歴史の錨はいつもその年の
// 全部を持つので、どれも今の動きのまま。B676・B564・B562）。画面と同じ確定の束ねで確かめる。

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createBasicAttributes, withName } from '../domain/attributes';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { withAttributes, withParentId, type LeafFeature } from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { executeSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { getVertex } from '../domain/vertex';
import { createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, VanishApp, Y, aggOf, calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { splitOnScreen } from '../test-support/screen-proposals';

let n = 0;
const ids = {
  nextFeatureId: () => asFeatureId(`nf${String((n += 1))}`),
  nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
  nextRingId: () => asRingId(`nr${String((n += 1))}`),
};
const accessOf = (root: DomainRoot) => ({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  return result.state;
}
const leafAt = (root: DomainRoot, id: string, year: number): LeafFeature =>
  featuresAt(root, Y(year)).find((f): f is LeafFeature => f.id === F(id) && f.kind === 'leaf')!;
const corners = (root: DomainRoot, id: string, year: number): number[][] =>
  leafAt(root, id, year).shape.rings.flatMap((r) => r.vertexIds.map((v) => {
    const { lon, lat } = getVertex(verticesAt(root, Y(year)), v)!.coordinate;
    return [lon, lat];
  }));

describe('直していない歴史の錨の値と形は変わらない（所有者の答え 2026-12-26）', () => {
  it('改名と所属変更をした歴史の錨を削除しても、より新しい年の歴史の錨に写された名前と所属は残る（B676）', () => {
    const ring = ['a0', 'a1', 'a2', 'a3'];
    const square = verts([['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]);
    const old = leafOf('A', ring);
    const renamed = withParentId(withAttributes(old, withName(old.attributes, '乙')), F('U'));
    const app = new VanishApp(project([
      hist('U', [{ year: 1000, features: [aggOf('U')], vertices: [] }]),
      hist('K', [{ year: 1000, features: [leafOf('K', ['k0', 'k1', 'k2'], { parent: 'U' })], vertices: verts([['k0', 50, 0], ['k1', 60, 0], ['k2', 60, 10]]) }]),
      hist('A', [
        { year: 1000, features: [old], vertices: square },
        { year: 1200, features: [renamed], vertices: square },
        { year: 1300, features: [renamed], vertices: verts([['a0', 0, 0], ['a1', 10, 0], ['a2', 12, 12], ['a3', 0, 10]]) },
      ]),
    ]));
    expect(app.deleteAnchor('A', 1200)).toBe('committed');
    const seen = [1200, 1299, 1300, 1500].map((year) => leafAt(app.root, 'A', year));
    expect(seen.map((f) => [f.attributes.name, f.parentId])).toEqual([
      ['Aの名', undefined], ['Aの名', undefined], ['乙', F('U')], ['乙', F('U')],
    ]);
  });

  it('分割した後で、分割より古い年の角を動かしても、切り口の端は元の場所に残る（B564）', () => {
    const root = project([hist('A', [{ year: 1000, features: [leafOf('A', ['a0', 'a1', 'a2', 'a3'])], vertices: verts([['a0', 70, 0], ['a1', 80, 0], ['a2', 80, 10], ['a3', 70, 10]]) }])]);
    const target = leafAt(root, 'A', 1300);
    const result = executeSplit(target, verticesAt(root, Y(1300)), createOpenKnifeLine([createCoordinate(75, -1), createCoordinate(75, 11)]))!;
    const split = committed(createLiveKnifeBinding(accessOf(root)).startProcess(toSplitEditProposal(splitOnScreen(root, Y(1300), {
      target,
      store: verticesAt(root, Y(1300)).byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
      nonInherited: { attributes: createBasicAttributes('片', 0, 1), color: target.color },
      ids,
    }), Y(1300))));
    const moved = committed(createLiveShapeEditBinding(accessOf(split), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(F('A'), Y(1100), { feature: leafAt(split, 'A', 1100), vertices: verts([['a2', 83, 13]]) }),
    ));
    expect(corners(moved, 'A', 1200)).toContainEqual([83, 13]);
    const pieces = featuresAt(moved, Y(1300)).map((f) => corners(moved, String(f.id), 1300));
    expect(pieces).toHaveLength(2);
    // 切り口の上の端はどちらの片でも (75, 10) のまま、動かした角は後の年にも付いて行く。
    for (const piece of pieces) expect(piece).toContainEqual([75, 10]);
    expect(pieces.flat()).toContainEqual([83, 13]);
  });

  it('開始年を早めた国から州をすべての年で削除しても、早めた期間の国の土地は変わらない（B562）', () => {
    const app = new VanishApp(project([
      hist('D', [{ year: 1000, features: [aggOf('D')], vertices: [] }]),
      hist('C', [{ year: 1000, features: [leafOf('C', ['c0', 'c1', 'c2', 'c3'], { parent: 'D' })], vertices: verts([['c0', 30, 0], ['c1', 40, 0], ['c2', 40, 10], ['c3', 30, 10]]) }]),
      hist('R', [{ year: 1000, features: [leafOf('R', ['r0', 'r1', 'r2', 'r3'], { parent: 'D', directDomain: true })], vertices: verts([['r0', 50, 0], ['r1', 60, 0], ['r2', 60, 10], ['r3', 50, 10]]) }]),
    ]));
    expect(app.changeStart('D', 1000, 900)).toBe('committed');
    const early = corners(app.root, 'D', 950);
    expect([...new Set(early.map(([lon]) => lon))].sort()).toEqual([30, 40, 50, 60]);
    const done: DomainRoot = { ...app.root, histories: deleteFeatureFromHistories(app.root.histories, F('C'), calendar)!.histories };
    expect(corners(done, 'D', 950)).toEqual(early);
    expect(featuresAt(done, Y(1000)).map((f) => f.id)).not.toContain(F('C'));
  });
});
