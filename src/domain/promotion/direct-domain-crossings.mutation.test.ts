// shareCornersOnBorder の変異検査で残った所の検査。
//
// 直轄領の辺がまっすぐ通る頂点を、重なる兄弟も引くときは下位領域へ入れない
// （重なりの解決が兄弟を削ると直轄領から落ちるため）。引くのが重ならない兄弟・
// 兄弟でない地物・誰でもないときは入れる。下位領域の角が直轄領の辺の途中に
// 乗るときは、その角から出る辺が境に沿わなくても直轄領へ入れる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, idToString, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { shareCornersOnBorder } from './direct-domain-crossings';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const P = asFeatureId('P');
const D = asFeatureId('D');
const A = asFeatureId('A');
const B = asFeatureId('B');
const C = asFeatureId('C');
const E = asFeatureId('E');

/** 点の並び。3 つ目は頂点の番号（無ければ地物の名前と並びで決まる）。 */
type Points = readonly (readonly [lon: number, lat: number, id?: string])[];

/** 1700 年から `points` の形を持つ面の歴史。`missing` の番号の頂点は体を載せない。 */
function area(id: FeatureId, points: Points, parentId?: FeatureId, missing?: string): FeatureHistory {
  const name = idToString(id);
  const vertices = points
    .map(([lon, lat, shared], k) => createVertex(asVertexId(shared ?? `${name}${String(k)}`), { lon, lat }))
    .filter((v) => idToString(v.id) !== missing);
  const ids = points.map(([, , shared], k) => asVertexId(shared ?? `${name}${String(k)}`));
  const feature = createLeafFeature(id, createBasicAttributes(name, 0, 9999), COLOR, createShape([createTerritoryRing(asRingId(`${name}-r`), ids)]), {
    ...(parentId === undefined ? {} : { parentId }),
    ...(id === D ? { directDomain: true as const } : {}),
  });
  const anchor = createAnchor(asAnchorId(`${name}-1700`), { features: [feature], vertices: createVertexStore(vertices) });
  return { featureId: id, series: { entries: [createAnchorEntry(anchor, Y(1700), null)] } };
}

/** 集約地物の歴史。 */
function group(id: FeatureId, parentId?: FeatureId): FeatureHistory {
  const feature = createAggregateFeature(id, createBasicAttributes(idToString(id), 0, 9999), COLOR, parentId === undefined ? {} : { parentId });
  const anchor = createAnchor(asAnchorId(`${idToString(id)}-1700`), { features: [feature], vertices: createVertexStore([]) });
  return { featureId: id, series: { entries: [createAnchorEntry(anchor, Y(1700), null)] } };
}

// 直轄領 D は (0,0)-(20,10) で、北の辺の途中 (10,10) に頂点 X をまっすぐ通す。
const domain = (): FeatureHistory => area(D, [[0, 0], [20, 0], [20, 10], [10, 10, 'X'], [0, 10]], P);
// 下位領域 B は (5,10)-(15,20) で、南の辺の途中に X が乗る。B は X を引かない。
const child = (): FeatureHistory => area(B, [[5, 10], [15, 10], [15, 20], [5, 20]], P);

/** `histories` で境の角を共有させ、B と D が引く頂点の番号を返す。 */
function shared(...histories: readonly FeatureHistory[]): { readonly b: readonly string[]; readonly d: readonly string[] } {
  const root = shareCornersOnBorder({ histories: [group(P), ...histories], snapMarks: [] }, D, P, CAL);
  const cited = (id: FeatureId): readonly string[] => {
    const feature = root.histories.find((h) => h.featureId === id)?.series.entries[0]?.anchor.snapshot.features[0];
    if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${idToString(id)} が面として居ない`);
    return feature.shape.rings.flatMap((ring) => ring.vertexIds.map(idToString));
  };
  return { b: cited(B), d: cited(D) };
}

describe('直轄領の辺がまっすぐ通る頂点 X が、下位領域 B の辺の途中に乗る', () => {
  it('重なる兄弟 A も X を引くときは、B へ入れない', () => {
    // A は B と重なり、X を角に持つ。集約地物 C も同じ上位領域の下に居る。
    const sibling = area(A, [[8, 8], [12, 8], [12, 14], [10, 10, 'X'], [8, 14]], P);
    expect(shared(domain(), child(), sibling, group(C, P)).b).not.toContain('X');
  });

  it('重なる兄弟 A が使う X を見送っても、同じ辺の Y は B と共有する', () => {
    const face = area(D, [[0, 0], [20, 0], [20, 10], [12, 10, 'X'], [8, 10, 'Y'], [0, 10]], P);
    const sibling = area(A, [[12, 10, 'X'], [14, 13], [11, 13]], P);
    const { b, d } = shared(face, child(), sibling);
    expect(b).toEqual(['B0', 'Y', 'B1', 'B2', 'B3']);
    expect(d).toContain('Y');
  });

  it('X を引く兄弟 A が B と重ならないときは、B へ入れる', () => {
    // A は B の南にあり、X を角に持つが B とは辺で触れるだけ。
    const sibling = area(A, [[8, 2], [12, 2], [10, 10, 'X']], P);
    expect(shared(domain(), child(), sibling).b).toContain('X');
  });

  it('X を引くのが兄弟でない E で、B と重なっても、B へ入れる', () => {
    const outside = area(E, [[8, 8], [12, 8], [12, 14], [10, 10, 'X'], [8, 14]]);
    expect(shared(domain(), child(), outside).b).toContain('X');
  });

  it('X を引く兄弟が居なくても、B と重なる兄弟が居れば入れる', () => {
    const sibling = area(A, [[8, 12], [12, 12], [12, 16], [8, 16]], P);
    expect(shared(domain(), child(), sibling).b).toContain('X');
  });

  it('B の輪に体の無い頂点が混じっていても、X を B へ入れる', () => {
    const broken = area(B, [[5, 10], [15, 10], [15, 20], [10, 20, 'missing'], [5, 20]], P, 'missing');
    expect(shared(domain(), broken).b).toContain('X');
  });
});

describe('下位領域の角が直轄領の辺の途中に乗る', () => {
  it('角から出る辺が境に沿わなくても、直轄領へ入れる', () => {
    // B は北の境の途中 (10,10) を頂点とする三角形で、辺は境に沿わない。
    const triangle = area(B, [[10, 10], [15, 15], [5, 15]], P);
    const plain = area(D, [[0, 0], [20, 0], [20, 10], [0, 10]], P);
    expect(shared(plain, triangle).d).toContain('B0');
  });
});
