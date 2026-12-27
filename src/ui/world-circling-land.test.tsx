// 世界を一周する輪郭を持つ面情報（技術方針 §6.27）の、土地が変わる操作。画面と同じ束ねで確定し、土地の量を計算し直して
// 確かめる。整合性の検査は一周の面を飛ばす所があるので、重なりと土地は、検査の答えに頼らずここで直接測る。
//
//   npx vitest run src/ui/world-circling-land.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { FEATURE_KIND, isDirectDomainLeaf, withLeafShape, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence/index';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../domain/ring';
import { createVertexStore } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { worldAreaDeg2, type WorldArea } from '../domain/world-ring/world-ring';

import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { VanishApp, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { editRejectionMessage } from './ring-hierarchy-gate';

type Points = readonly (readonly [string, number, number])[];
interface Face {
  readonly feature: LeafFeature;
  readonly points: Points;
}
type Opts = Parameters<typeof leafOf>[2];

const face = (id: string, points: Points, side?: PoleSide, opts: Opts = {}): Face => {
  const leaf = leafOf(id, points.map(([v]) => v), opts);
  return {
    points,
    feature: side === undefined ? leaf : withLeafShape(leaf,
      createShape([createTerritoryRing(asRingId(`r-${id}`), points.map(([v]) => asVertexId(v)), undefined, side)])),
  };
};
const ring = (id: string, lonLats: readonly (readonly [number, number])[]): Points =>
  lonLats.map(([lon, lat], i) => [`${id}${String(i)}`, lon, lat]);
const box = (id: string, west: number, south: number, east: number, north: number): Points =>
  ring(id, [[west, south], [east, south], [east, north], [west, north]]);
const landOf = (f: Face): WorldArea => resolveWorldArea(f.feature.shape, createVertexStore(verts(f.points)))!;
const rootOf = (...faces: Face[]): DomainRoot =>
  project(faces.map((f) => hist(String(f.feature.id), [{ year: 1000, features: [f.feature], vertices: verts(f.points) }])));

let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
  nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
});
const committed = (result: ProcessResult<DomainRoot>): DomainRoot => {
  if (result.status === PROCESS_STATUS.Rejected) throw new Error(editRejectionMessage(result));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
  return result.state;
};
const add = (root: DomainRoot, f: Face, year = 1000): DomainRoot =>
  committed(createLiveAddBinding(access(root)).startProcess(createEditProposal(f.feature.id, Y(year), {
    feature: f.feature, vertices: verts(f.points), sharedCandidateIds: new Map(),
  })));

const leavesAt = (root: DomainRoot, year: number): LeafFeature[] =>
  featuresAt(root, Y(year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
const areaAt = (root: DomainRoot, f: LeafFeature, year: number): WorldArea =>
  resolveWorldArea(f.shape, verticesAt(root, Y(year)))!;
/** その年の末端の面が互いに重ならず、全部の土地が `land` と同じで、検査が何も言わない。 */
function expectTiles(root: DomainRoot, land: WorldArea, year = 1000): void {
  const areas = leavesAt(root, year).map((f) => areaAt(root, f, year));
  areas.forEach((a, i) => areas.slice(i + 1).forEach((b) => expect(worldOverlapDeg2(a, b)).toBe(0)));
  expect(sameWorldLand(areas.flat(), land)).toBe(true);
  expect(issues(root)).toEqual([]);
  expect(preSave(reopen(root))).toEqual([]);
}
const domainOf = (root: DomainRoot, year = 1000): LeafFeature | undefined => leavesAt(root, year).find(isDirectDomainLeaf);
const kinds = (f: LeafFeature | undefined) => f?.shape.rings.map((r) => [r.kind, r.circlingSide]);

const CAP = ring('a', [[0, 60], [120, 60], [-120, 60]]);
const PARENTS: readonly (readonly [string, Points, PoleSide])[] = [
  ['3 点の円', CAP, 'north'],
  ['1 点の円', ring('a', [[30, 60]]), 'north'],
  ['2 点の輪', ring('a', [[0, 60], [100, 55]]), 'north'],
  ['凹凸のある輪', ring('a', [[-170, 58], [-60, 65], [-50, 40], [10, 61], [100, 52], [130, 66]]), 'north'],
  ['赤道より広い輪', ring('a', [[0, -20], [120, -31], [-120, -25]]), 'north'],
];

describe('一周の面の中に下位領域を作る', () => {
  const CHILDREN: readonly (readonly [string, Points])[] = [
    ['中の四角', box('b', 10, 70, 20, 80)],
    ['経度 180 度をまたぐ', box('b', 170, 70, -170, 80)],
    ['極に触れる', box('b', 0, 70, 90, 90)],
    ['極のすぐ近く', box('b', 0, 89, 90, 89.999999)],
    ['斜めの辺', ring('b', [[-33.3, 67.7], [41.7, 71.1], [13.9, 83.3]])],
  ];
  for (const [parentName, parentPoints, side] of PARENTS) {
    it.each(CHILDREN)(`${parentName}: %s`, (_, childPoints) => {
      const parent = face('A', parentPoints, side);
      const root = add(rootOf(parent), face('B', childPoints, undefined, { parent: 'A' }));
      expectTiles(root, landOf(parent));
      expect(kinds(domainOf(root))).toEqual([['territory', side], ['hole', undefined]]);
    });
  }

  it('南極の側でも同じ', () => {
    const parent = face('A', ring('a', [[0, -60], [-120, -60], [120, -55]]), 'south');
    const root = add(rootOf(parent), face('B', box('b', 170, -80, -170, -70), undefined, { parent: 'A' }));
    expectTiles(root, landOf(parent));
    expect(kinds(domainOf(root))).toEqual([['territory', 'south'], ['hole', undefined]]);
  });

  it('下位領域が海岸線から極まで届くと、直轄領は普通の輪郭になり、境の頂点を共有する', () => {
    const parent = face('A', CAP, 'north');
    const child = box('b', 0, 60, 90, 90);
    const root = add(rootOf(parent), face('B', child, undefined, { parent: 'A' }));
    expectTiles(root, landOf(parent));
    const domain = domainOf(root)!;
    expect(kinds(domain)).toEqual([['territory', undefined]]);
    expect(domain.shape.rings[0]!.vertexIds).toEqual(expect.arrayContaining(['b1', 'b2', 'b3', 'a1', 'a2']));
  });

  it('一周の下位領域を引くと、直轄領は一周の穴を持つ', () => {
    for (const inner of [ring('b', [[50, 75]]), ring('b', [[0, 75], [120, 80], [-120, 75]])]) {
      const parent = face('A', CAP, 'north');
      const root = add(rootOf(parent), face('B', inner, 'north', { parent: 'A' }));
      expectTiles(root, landOf(parent));
      expect(kinds(domainOf(root))).toEqual([['territory', 'north'], ['hole', 'north']]);
    }
  });

  it('覆い尽くす下位領域なら、直轄領を作らない', () => {
    const parent = face('A', CAP, 'north');
    const root = add(rootOf(parent), face('B', CAP, 'north', { parent: 'A' }));
    expect(domainOf(root)).toBeUndefined();
    expectTiles(root, landOf(parent));
  });

  it('海岸線からはみ出す下位領域は、交点を両方の面で共有する', () => {
    for (const [name, parentPoints, side] of PARENTS.slice(0, 1)) {
      const parent = face('A', parentPoints, side);
      const child = face('B', box('b', 10, 50, 20, 70), undefined, { parent: 'A' });
      const root = add(rootOf(parent), child);
      expectTiles(root, [...landOf(parent), ...landOf(child)]);
      const own = new Set([...parentPoints, ...child.points].map(([id]) => id));
      const minted = domainOf(root)!.shape.rings.flatMap((r) => r.vertexIds).filter((id) => !own.has(id));
      expect(minted, name).toHaveLength(2);
      const childIds = leavesAt(root, 1000).find((f) => f.id === child.feature.id)!.shape.rings[0]!.vertexIds;
      expect(childIds).toEqual(expect.arrayContaining(minted));
    }
  });

  it('2 人目・3 人目の下位領域は、直轄領から引く', () => {
    for (const [, parentPoints, side] of PARENTS) {
      const parent = face('A', parentPoints, side);
      let root = add(rootOf(parent), face('B', box('b', 10, 70, 20, 80), undefined, { parent: 'A' }));
      root = add(root, face('C', box('c', 170, 68, -170, 80), undefined, { parent: 'A' }));
      expectTiles(root, landOf(parent));
      const outer = domainOf(root)!.shape.rings[0]!.id;
      root = add(root, face('D', ring('d', [[77, 85]]), 'north', { parent: 'A' }));
      expectTiles(root, landOf(parent));
      expect(kinds(domainOf(root))).toHaveLength(4);
      expect(leavesAt(root, 1000).filter(isDirectDomainLeaf)).toHaveLength(1);
      expect(domainOf(root)!.shape.rings[0]!.id).toBe(outer);
    }
  });

  it('2 人目が残りを覆い尽くすと、直轄領を無くす', () => {
    const parent = face('A', CAP, 'north');
    let root = add(rootOf(parent), face('B', box('b', 0, 60, 90, 90), undefined, { parent: 'A' }));
    const rest = domainOf(root)!;
    const store = verticesAt(root, Y(1000));
    const points: Points = rest.shape.rings[0]!.vertexIds.map((id) => {
      const { lon, lat } = store.byId.get(id)!.coordinate;
      return [String(id), lon, lat];
    });
    root = add(root, face('C', points, undefined, { parent: 'A' }));
    expect(domainOf(root)).toBeUndefined();
    expectTiles(root, landOf(parent));
  });

  it('後の年に下位領域を作っても、前の年の面と土地は変わらない', () => {
    const parent = face('A', CAP, 'north');
    const before = rootOf(parent);
    const root = add(before, face('B', box('b', 10, 70, 20, 80), undefined, { parent: 'A' }), 1200);
    expect(leavesAt(root, 1100).map((f) => [String(f.id), kinds(f)])).toEqual([['A', [['territory', 'north']]]]);
    expectTiles(root, landOf(parent), 1100);
    expectTiles(root, landOf(parent), 1200);
    expect(worldAreaDeg2(areaAt(root, domainOf(root, 1200)!, 1200))).toBeCloseTo(360 * 30 - 100, 6);
  });
});

describe('下位領域の居る年が変わったときの、直轄領の作り直し', () => {
  const parent = face('A', CAP, 'north');
  const child = (id: string, west: number): Face => face(id, box(id.toLowerCase(), west, 70, west + 10, 80), undefined, { parent: 'A' });

  it.each(PARENTS)('下位領域の開始年を後ろへ動かすと、土地を上位領域へ返し、前へ戻すと引き直す（%s）', (_, points, side) => {
    const own = face('A', points, side);
    const app = new VanishApp(add(rootOf(own), child('B', 10), 1100));
    expect(app.changeStart('B', 1100, 1300)).toBe('committed');
    expect(leavesAt(app.root, 1200).map((f) => [String(f.id), f.shape.rings.map((r) => r.vertexIds)]))
      .toEqual([['A', [points.map(([id]) => id)]]]);
    for (const year of [1000, 1200, 1300]) expectTiles(app.root, landOf(own), year);
    expect(app.changeStart('B', 1300, 1050)).toBe('committed');
    for (const year of [1000, 1050, 1300]) expectTiles(app.root, landOf(own), year);
    expect(kinds(domainOf(app.root, 1050))).toEqual([['territory', side], ['hole', undefined]]);
  });

  it('ほかの下位領域が残る年は、直轄領が返した土地の分だけ広がる', () => {
    const app = new VanishApp(add(add(rootOf(parent), child('B', 10), 1100), child('C', 170), 1100));
    expect(app.changeStart('B', 1100, 1300)).toBe('committed');
    for (const year of [1000, 1100, 1300]) expectTiles(app.root, landOf(parent), year);
    expect(kinds(domainOf(app.root, 1100))).toHaveLength(2);
    expect(kinds(domainOf(app.root, 1300))).toHaveLength(3);
  });

  // 直轄領そのものの開始年を動かしたときは、普通の面と同じく、残る下位領域の外を空いたままにする。
  it.each([
    ['普通の面', face('A', box('a', -40, 60, 40, 85))], ['一周の面', parent],
  ] as const)('%s: ほかの下位領域が残る年に直轄領が居なくなる編集は確定し、残る面を変えない', (_, own) => {
    const app = new VanishApp(add(rootOf(own), child('B', 10), 1100));
    const domain = String(domainOf(app.root, 1100)!.id);
    expect(app.changeStart(domain, 1100, 1300)).toBe('committed');
    expect(leavesAt(app.root, 1100).map((f) => String(f.id))).toEqual(['B']);
    for (const year of [1000, 1300]) expectTiles(app.root, landOf(own), year);
  });

  it.each([
    ['普通の面', face('A', box('a', 0, 60, 90, 80)), box('b', 0, 60, 50, 80), box('c', 50, 60, 90, 80), undefined],
    ['一周の面', parent, ring('b', [[0, 75], [120, 75], [-120, 75]]), CAP, 'north'],
  ] as const)('%s: 直轄領の無い国で、下位領域の 1 つの開始年を新しい年へ動かすと、その土地が直轄領になり、戻すと消える（B380）', (_, own, first, second, side) => {
    const rest = side === undefined
      ? face('C', second, undefined, { parent: 'A' })
      : { points: [...CAP, ...first], feature: withLeafShape(leafOf('C', CAP.map(([v]) => v), { parent: 'A' }), createShape([
          createTerritoryRing(asRingId('r-C'), CAP.map(([v]) => asVertexId(v)), undefined, side),
          createHoleRing(asRingId('h-C'), first.map(([v]) => asVertexId(v)), asRingId('r-C'), side),
        ])) };
    const root = add(add(rootOf(own), face('B', first, side, { parent: 'A' }), 1100), rest, 1100);
    expect(domainOf(root, 1100)).toBeUndefined();
    const app = new VanishApp(root);
    expect(app.changeStart('B', 1100, 1300)).toBe('committed');
    for (const year of [1100, 1299]) {
      const domain = domainOf(app.root, year)!;
      expect(leavesAt(app.root, year).map((f) => f.id).sort()).toEqual(['C', domain.id].sort());
      // 直轄領は、居なくなった B とちょうど同じ土地・同じ角・同じ輪の種類になる。
      expect(sameWorldLand(areaAt(app.root, domain, year), landOf(face('B', first, side)))).toBe(true);
      const store = verticesAt(app.root, Y(year));
      const corners = domain.shape.rings[0]!.vertexIds.map((id) => store.byId.get(id)!.coordinate);
      expect(corners.map(({ lon, lat }) => [lon, lat]).sort()).toEqual(first.map(([, lon, lat]) => [lon, lat]).sort());
      expect(kinds(domain)).toEqual([['territory', side]]);
      expectTiles(app.root, landOf(own), year);
    }
    for (const year of [1000, 1300]) expectTiles(app.root, landOf(own), year);
    expect(leavesAt(app.root, 1300).map((f) => f.id).sort()).toEqual(['B', 'C']);

    expect(app.changeStart('B', 1300, 1100)).toBe('committed');
    expect(serialize(app.root)).toEqual(serialize(root));
  });

  it('海岸線に接していた下位領域を返すと、海岸線に余りの頂点を残さない', () => {
    const coast = face('B', box('b', 10, 60, 20, 70), undefined, { parent: 'A' });
    const app = new VanishApp(add(add(rootOf(parent), coast, 1100), child('C', 170), 1100));
    expect(app.changeStart('B', 1100, 1300)).toBe('committed');
    expectTiles(app.root, landOf(parent), 1100);
    expect(new Set(domainOf(app.root, 1100)!.shape.rings[0]!.vertexIds)).toEqual(new Set(['a0', 'a1', 'a2']));
  });

  it('下位領域ができる前の年へ上位領域を延ばすと、一周の輪を含む外形の面になる', () => {
    const inN = { parent: 'N' };
    const cap = face('A', CAP, 'north', inN);
    const below = face('B', ring('b', [[0, 40], [120, 40], [120, 60], [0, 60]]), undefined, inN);
    const app = new VanishApp(project([
      hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
      ...rootOf(cap, below).histories,
    ]));
    expect(app.changeStart('N', 1000, 900)).toBe('committed');
    expect(leavesAt(app.root, 900).map((f) => [String(f.id), kinds(f)])).toEqual([['N', [['territory', 'north']]]]);
    expectTiles(app.root, [...landOf(cap), ...landOf(below)], 900);
    expectTiles(app.root, [...landOf(cap), ...landOf(below)], 1000);
  });
});
