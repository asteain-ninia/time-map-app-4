// 記録を足す所が、理由のとおりに歴史の錨か二次錨かを付ける（B1520。`anchor-write-reason.ts`）。
//
// 見本は、横に並ぶ 3 枚の四角 a・b・c（a と b、b と c が辺を共有する）。a と b は国 P の下位領域、
// c は最上位。どの地物も 0 年に歴史の錨を 1 本だけ持つ。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, withEntrySecondary, type AnchorEntry } from '../anchor-series';
import { WRITE_REASON_RULES } from '../anchor-write-reason';
import { createEditProposal } from '../consistency/index';
import { createCoordinate } from '../coordinate';
import { aggregate, history, leafTile } from '../deletion/fixtures';
import { createLeafFeature, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { CAL, projectOf } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt, materializeDirectDomainOverTime } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear as y } from '../time/time-point';
import { createVertex, createVertexStore, getVertex } from '../vertex';

import { applyEditProposal } from './apply-proposal';

const A = leafTile('a', 0, 0, 10, 10, 'P');
const B = leafTile('b', 10, 0, 10, 10, 'P', [A]);
const C = leafTile('c', 20, 0, 10, 10, undefined, [B]);

function world(): DomainProject {
  return projectOf([
    history('a', [{ year: 0, features: [A.feature], vertices: A.vertices }]),
    history('b', [{ year: 0, features: [B.feature], vertices: B.vertices }]),
    history('c', [{ year: 0, features: [C.feature], vertices: C.vertices }]),
    history('P', [{ year: 0, features: [aggregate('P')], vertices: [] }]),
  ]);
}

/** 地物 `id` の記録を「始まる年＋歴（歴史の錨）か二（二次錨）」で並べる。 */
const marksOf = (root: DomainProject, id: string): string =>
  root.histories.find((h) => h.featureId === asFeatureId(id))!.series.entries
    .map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}`).join(' ');
const marks = (root: DomainProject): string[] => ['a', 'b', 'c', 'P'].map((id) => `${id}: ${marksOf(root, id)}`);
const leafAt = (root: DomainProject, id: string, year: number): LeafFeature =>
  effectiveStateAt(root, y(year), CAL).features.find((f): f is LeafFeature => f.id === asFeatureId(id) && f.kind === 'leaf')!;
const bodyAt = (root: DomainProject, vertex: string, year: number) =>
  getVertex(effectiveStateAt(root, y(year), CAL).store, asVertexId(vertex))!;

/** b と c が共有する右下の角（b の 2 番目の頂点）。 */
const SHARED_BC = B.vertices[1]!.id;
/** `year` に、`id` の側から b と c の共有する角を動かす。 */
function moveSharedCorner(root: DomainProject, id: string, year: number, lon = 20.5): DomainProject {
  const moved = createVertex(SHARED_BC, createCoordinate(lon, 0.5));
  return applyEditProposal(root, createEditProposal(asFeatureId(id), y(year), { feature: leafAt(root, id, year), vertices: [moved] }), CAL);
}
/** `year` に、b の右の辺（c と共有する辺）の中点に頂点を足す。足した頂点の番号も返す。 */
function insertOnSharedEdge(root: DomainProject, year: number): { readonly root: DomainProject; readonly added: string } {
  const b = leafAt(root, 'b', year);
  const ring = b.shape.rings[0]!;
  const [start, end] = [ring.vertexIds[1]!, ring.vertexIds[2]!];
  const [from, to] = [bodyAt(root, String(start), year), bodyAt(root, String(end), year)];
  const added = createVertex(asVertexId(`mid-${String(year)}`), createCoordinate((from.coordinate.lon + to.coordinate.lon) / 2, (from.coordinate.lat + to.coordinate.lat) / 2));
  const edited = withLeafShape(b, createShape([createTerritoryRing(ring.id, [...ring.vertexIds.slice(0, 2), added.id, ...ring.vertexIds.slice(2)])]));
  const after = applyEditProposal(
    root,
    createEditProposal(b.id, y(year), { feature: edited, vertices: [added], edgeInsert: { startVertexId: start, endVertexId: end, vertexId: added.id } }),
    CAL,
  );
  return { root: after, added: String(added.id) };
}

describe('隣との境のために、編集していない隣へ足す記録は二次錨', () => {
  it('動かした共有頂点: 編集した面は歴史の錨、同じ頂点を引く隣は二次錨', () => {
    expect(marks(moveSharedCorner(world(), 'b', 100))).toEqual(['a: 0歴', 'b: 0歴 100歴', 'c: 0歴 100二', 'P: 0歴']);
    expect(marks(moveSharedCorner(world(), 'c', 100))).toEqual(['a: 0歴', 'b: 0歴 100二', 'c: 0歴 100歴', 'P: 0歴']);
  });

  it('辺に足した頂点: 同じ辺を引く隣の記録は二次錨', () => {
    const { root } = insertOnSharedEdge(world(), 100);
    expect(marks(root)).toEqual(['a: 0歴', 'b: 0歴 100歴', 'c: 0歴 100二', 'P: 0歴']);
  });

  it('境の途中で一直線に並ぶ共有頂点の削除: 同じ頂点を引く隣の記録は二次錨', () => {
    const inserted = insertOnSharedEdge(world(), 100);
    const b = leafAt(inserted.root, 'b', 200);
    const ring = b.shape.rings[0]!;
    const dropped = asVertexId(inserted.added);
    const edited = withLeafShape(b, createShape([createTerritoryRing(ring.id, ring.vertexIds.filter((v) => v !== dropped))]));
    const after = applyEditProposal(
      inserted.root,
      createEditProposal(b.id, y(200), { feature: edited, vertices: [], vertexDelete: { vertexIds: [dropped] } }),
      CAL,
    );
    expect(marks(after)).toEqual(['a: 0歴', 'b: 0歴 100歴 200歴', 'c: 0歴 100二 200二', 'P: 0歴']);
    expect(leafAt(after, 'c', 250).shape.rings[0]!.vertexIds).not.toContain(dropped);
  });

  it('二次錨の年に、その面の側から共有頂点を動かすと、歴史の錨になる。隣の歴史の錨は変わらない', () => {
    const first = moveSharedCorner(world(), 'b', 100);
    expect(marks(moveSharedCorner(first, 'c', 100, 21))).toEqual(['a: 0歴', 'b: 0歴 100歴', 'c: 0歴 100歴', 'P: 0歴']);
  });

  it('二次錨の年に、また隣の側から動かしても、二次錨のまま', () => {
    const first = moveSharedCorner(world(), 'b', 100);
    expect(marks(moveSharedCorner(first, 'b', 100, 21))).toEqual(['a: 0歴', 'b: 0歴 100歴', 'c: 0歴 100二', 'P: 0歴']);
  });
});

describe('集約地物の移動は、下位の末端地物の記録をユーザーの編集として書く', () => {
  /** `year` に国 P を東へ `d` 度動かす（外の c と共有する頂点は動かさない）。 */
  function moveCountry(root: DomainProject, year: number, d = 0.5): DomainProject {
    const { features, store } = effectiveStateAt(root, y(year), CAL);
    const outside = new Set(leafAt(root, 'c', year).shape.rings.flatMap((ring) => ring.vertexIds));
    const cited = new Set(['a', 'b'].flatMap((id) => leafAt(root, id, year).shape.rings.flatMap((ring) => ring.vertexIds)));
    const moved = [...store.byId.values()].filter((v) => cited.has(v.id) && !outside.has(v.id))
      .map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon + d, v.coordinate.lat)));
    const country = features.find((f) => f.id === asFeatureId('P'))!;
    return applyEditProposal(root, createEditProposal(country.id, y(year), { feature: country, vertices: moved }), CAL);
  }

  it('下位の末端地物に足す記録は歴史の錨。集約地物と、頂点の動かない外の面には足さない', () => {
    expect(marks(moveCountry(world(), 100))).toEqual(['a: 0歴 100歴', 'b: 0歴 100歴', 'c: 0歴', 'P: 0歴']);
  });

  it('下位の末端地物の二次錨の年に国を動かすと、その記録は歴史の錨になる', () => {
    // c の側から共有頂点を動かして、b の 100 年に二次錨を作っておく。
    const first = moveSharedCorner(world(), 'c', 100);
    expect(marksOf(first, 'b')).toBe('0歴 100二');
    expect(marks(moveCountry(first, 100))).toEqual(['a: 0歴 100歴', 'b: 0歴 100歴', 'c: 0歴 100歴', 'P: 0歴']);
  });
});

describe('直轄領の記録を国の形から作り直しても、同じ年に始まる記録の印は変わらない', () => {
  const P = asFeatureId('P');
  const D = asFeatureId('D');
  const X = asFeatureId('X');
  const square = (id: FeatureId, box: readonly [number, number, number, number], optional: { parentId?: FeatureId; directDomain?: true } = {}) => {
    const [w, s, e, n] = box;
    const vertices = ([[w, s], [e, s], [e, n], [w, n]] as const)
      .map(([lon, lat], i) => createVertex(asVertexId(`${String(id).toLowerCase()}${String(i)}`), createCoordinate(lon, lat)));
    const feature: Feature = createLeafFeature(
      id, A.feature.attributes, A.feature.color, createShape([createTerritoryRing(asRingId(`r-${String(id)}`), vertices.map((v) => v.id))]), optional,
    );
    return { feature, vertices };
  };
  const entry = (owner: string, year: number, face: ReturnType<typeof square>): AnchorEntry =>
    createAnchorEntry(createAnchor(asAnchorId(`a-${owner}-${String(year)}`), createAnchorSnapshot([face.feature], createVertexStore(face.vertices))), y(year));
  /**
   * P は 1000 年から、下位領域 X を中に持つ末端地物。P の直轄領 D の 1000 年の記録（印は `secondary`）
   * がすでにある。確定の途中で、国の形から直轄領を作り直す直前の状態。
   */
  const before = (secondary: boolean | undefined): FeatureHistory[] => [
    { featureId: P, series: { entries: [entry('P', 1000, square(P, [0, 0, 40, 40]))] } },
    { featureId: X, series: { entries: [entry('X', 1000, square(X, [20, 25, 30, 35], { parentId: P }))] } },
    ...(secondary === undefined ? [] : [{
      featureId: D,
      series: { entries: [withEntrySecondary(entry('D', 1000, square(D, [0, 0, 40, 40], { parentId: P, directDomain: true })), secondary)] },
    }]),
  ];
  const rebuilt = (secondary: boolean | undefined): FeatureHistory => {
    const root = materializeDirectDomainOverTime(
      projectOf(before(secondary)), P, CAL, secondary === undefined ? {} : { reuseDirectDomainId: D },
    );
    const domains = root.histories.filter((h) => h.featureId !== P && h.featureId !== X);
    expect(domains).toHaveLength(1);
    // 作り直した直轄領は、X の土地を除いた形（外周と穴）になっている。
    expect((domains[0]!.series.entries[0]!.anchor.snapshot.features[0] as LeafFeature).shape.rings).toHaveLength(2);
    return domains[0]!;
  };

  it('二次錨だった記録は二次錨のまま、歴史の錨だった記録は歴史の錨のまま', () => {
    expect(rebuilt(true).series.entries.map((e) => [e.start.year, e.secondary])).toEqual([[1000, true]]);
    expect(rebuilt(false).series.entries.map((e) => [e.start.year, e.secondary])).toEqual([[1000, false]]);
  });

  it('記録の無い年に作る直轄領の記録の印は、理由の表の「直轄領の記録」のとおり', () => {
    expect(rebuilt(undefined).series.entries.map((e) => [e.start.year, e.secondary]))
      .toEqual([[1000, WRITE_REASON_RULES.directDomainRecord.secondary]]);
  });
});
