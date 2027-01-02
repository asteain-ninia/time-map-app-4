// 世界を一周する輪郭が関わる分割（技術方針 §6.27）。画面と同じ組み立てと束ねで確定し、片の土地の和が元の土地になること、
// 切り口の頂点を両側と隣が共有すること、整合性の検査が何も言わないことを確かめる。
//
//   npx vitest run src/ui/knife/split-world-circling.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { wrapLonDeg } from '../../domain/geo/longitude';
import { referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  checkSplittable,
  prepareSplit,
  pieceAreasKm2,
  largestPieceIndex,
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
} from '../../domain/knife/index';
import { SPLIT_REJECT_TEXT } from '../../domain/knife/messages';
import { createVertexStore, getVertex } from '../../domain/vertex';
import { resolveWorldArea, shapeAreaKm2 } from '../../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import type { WorldArea } from '../../domain/world-ring/world-ring';

import { applyToEnd } from '../../test-support/apply-to-end';
import type { DomainRoot } from '../consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, project, reopen, starts, verts } from '../fixtures-vanish-shape';
import {
  ACROSS_SLANT, ALMOST_ALONG_COAST, ALONG_COAST, bandOf, bandWithMiddles, box, circle, coastNeighbour, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, S, seamToSeam, seamToSeamWithMiddles, slantedBand, type Face, type Kinds, type LonLat, type RingSpec,
} from '../fixtures-world-circling';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { beginSplit, lineOf, split, trySplit } from './fixtures-split';
import { useKnifeTool } from './useKnifeTool';

const EARTH = createGeoParams(40_000, 1 / 300);

describe('1〜2 点で一周する輪の辺を共有する、普通の面の分割（B660）', () => {
  const A = face('A', { at: [[0, 60], [100, 60]], side: N });
  it.each([
    ['短いほうの辺', face('B', box(0, 40, 100, 60)), [[50, 30], [50, 65]], [50, 60]],
    ['短いほうの辺を 2 か所', face('B', box(0, 40, 100, 60)), [[30, 30], [30, 65], [70, 65], [70, 30]], [70, 60]],
  ] as const)('%sに切り口が入っても確定する', (_, b, line, cut) => {
    const before = project([A, b].map(oneYear));
    const root = split(before, 'B', line);
    expectSound(root, before, 'B');
    expect(idAt(root, 'A', cut)).toBeDefined();
    expect(piecesAt(root, 'B').map((id) => idAt(root, id, cut)).filter((id) => id !== undefined))
      .toContain(idAt(root, 'A', cut));
  });
});

describe('斜めの海岸線に沿う、閉じた分断線（B660）', () => {
  it.each(ALONG_COAST)('%sを切り出せる', (_, a, line) => {
    const before = project([oneYear(a)]);
    const root = split(before, 'A', line, { closed: true });
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A')).toHaveLength(2);
  });

  it('土地の外側に沿う線は、土地が切れないと答える', () => {
    const { feature, vertices } = face('A', { at: [[77, 36.1031], [-163, 40.9143], [-29, 49.3364]], side: N });
    const line = lineOf([[197, 40.9143], [294.3140481, 47.0306332], [294.7371, 40.2994], [197.4231, 34.1831]], true);
    expect(checkSplittable(feature, createVertexStore(vertices), line)).toMatchObject({ reason: SPLIT_REJECT.DoesNotPierce });
  });
});

describe('世界の全部の面の分割（B660）', () => {
  const WHOLE: RingSpec = { at: [], side: N };
  const LAKE = box(100, 0, 140, 30);
  /** 片ごとの、外周と穴の頂点の数。 */
  const countsAt = (root: DomainRoot): string[] => piecesAt(root, 'A').map((id) =>
    (featureByIdAt(root, Y(1000), F(id)) as LeafFeature).shape.rings.map((r) => `${r.kind}${String(r.vertexIds.length)}`).sort().join(' '));

  it.each([
    ['閉じた線', [], [[-20, 0], [20, 0], [20, 30], [-20, 30]], true, ['territory4', 'hole4 territory0']],
    ['経度 180 度をまたぐ閉じた線', [], [[170, 0], [190, 0], [190, 30], [170, 30]], true, ['territory4', 'hole4 territory0']],
    ['海を囲む線', [LAKE], [[90, -10], [150, -10], [150, 40], [90, 40]], true, ['hole4 territory4', 'hole4 territory0']],
    ['海の岸にかかる線', [LAKE], [[90, -10], [110, -10], [110, 10], [90, 10]], true, ['territory6', 'hole8 territory0']],
    ['海から離れた閉じた線', [LAKE], [[-20, 0], [20, 0], [20, 30], [-20, 30]], true, ['territory4', 'hole4 hole4 territory0']],
    ['海の岸から岸への開いた線', [LAKE], [[105, 5], [120, -30], [135, 5]], false, ['territory3', 'hole7 territory0']],
  ] as const)('%sで分けられる', (_, seas, line, closed, expected) => {
    const before = project([oneYear(face('A', WHOLE, [...seas]))]);
    for (const inherit of [0, 1]) {
      const root = split(before, 'A', line, { closed, inherit });
      expectSound(root, before, 'A');
      expect(countsAt(root).sort()).toEqual([...expected].sort());
      // 点の無い外周を引き継いだ元の面は、外周の番号も変わらない。
      const kept = (featureByIdAt(root, Y(1000), F('A')) as LeafFeature).shape.rings.find((r) => r.vertexIds.length === 0);
      expect(kept === undefined || kept.id === 'r-A').toBe(true);
    }
  });

  it('世界を一周する帯を囲む線では、分けられる', () => {
    const band: readonly LonLat[] = [
      [-180, -40], [-60, -40], [60, -40], [180, -40], [180, 40], [60, 40], [-60, 40], [-180, 40],
    ];
    const before = project([oneYear(face('A', WHOLE))]);
    const root = split(before, 'A', band, { closed: true });
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A')).toHaveLength(2);
  });
});

describe('普通の輪の両端が重なる面の分割（B665）', () => {
  it.each([[0, false], [1, false], [0, true], [1, true]] as const)(
    '分割する帯に同じ形の錨がある（引き継ぐ片 %i、隣あり %s）', (inherit, neighbour) => {
      const a = seamToSeam(-85);
      const before = project([hist('A', [1000, 1500].map((year) =>
        ({ year, features: [a.feature], vertices: a.vertices }))), ...(neighbour ? [oneYear(coastNeighbour(false))] : [])]);
      const root = reopen(split(before, 'A', [[0, -81], [2, -81], [1, -80]], { closed: true, inherit, year: 1200 }));
      expect(issues(root)).toEqual([]);
      expect(piecesAt(root, 'A', 1200)).toHaveLength(2);
      expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
      for (const year of [1000, 1200, 1500]) {
        const pieces = piecesAt(root, 'A', year);
        expect(sameWorldLand(pieces.flatMap((id) => landAt(root, id, year)!), landAt(before, 'A', year)!)).toBe(true);
        const ids = (id: string) => referencedVertexIds(featureByIdAt(root, Y(year), F(id))!);
        if (neighbour) expect(pieces.flatMap(ids)).toEqual(expect.arrayContaining(ids('C').slice(0, 2)));
      }
    },
  );

  it('両端を共有する面を 1 点の分断線で南北に分ける', () => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(true))]);
    const root = reopen(split(before, 'A', [[0, -78]], { closed: true }));
    expectSound(root, before, 'A');
    const corners = piecesAt(root, 'A').map((id) => referencedVertexIds(featureByIdAt(root, Y(1000), F(id))!));
    expect(corners.flat()).toEqual(expect.arrayContaining(['0', '4']));
    const store = verticesAt(root, Y(1000));
    const cut = corners.map((ids) => ids.filter((id) => store.byId.get(id)!.coordinate.lat === -78));
    expect(cut[0]!.length).toBeGreaterThan(1);
    expect(new Set(cut[0])).toEqual(new Set(cut[1]));
  });

  it.each([[0, false], [1, false], [0, true], [1, true]] as const)('隣に分割の年の錨を増やさない（引き継ぐ片 %i、両端を共有 %s）', (inherit, both) => {
    const c = coastNeighbour(both);
    const before = project([oneYear(seamToSeam(-85)), hist('C', [1000, 1500].map((year) =>
      ({ year, features: [c.feature], vertices: c.vertices })))]);
    const root = reopen(split(before, 'A', box(0, -81, 1, -80).at, { closed: true, inherit, year: 1200 }));
    expect(issues(root)).toEqual([]);
    expect(starts(root, 'C')).toEqual(['1000', '1500']);
    for (const year of [1000, 1200, 1500]) {
      const ids = (id: string) => referencedVertexIds(featureByIdAt(root, Y(year), F(id))!);
      expect(piecesAt(root, 'A', year).flatMap(ids)).toEqual(expect.arrayContaining(ids('C').slice(0, both ? 5 : 2)));
    }
  });

  it.each([0, 1])('両端とも隣と共有したまま内側を分割できる（引き継ぐ片 %i）', (inherit) => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(true))]);
    expect(issues(before)).toEqual([]);
    const root = reopen(split(before, 'A', box(0, -88, 1, -87).at, { closed: true, inherit }));
    expectSound(root, before, 'A');
    const ids = (id: string) => referencedVertexIds(featureByIdAt(root, Y(1000), F(id))!);
    expect(ids('C')).toEqual(expect.arrayContaining(['0', '4']));
    expect(piecesAt(root, 'A').flatMap(ids)).toEqual(expect.arrayContaining(['0', '4']));
  });

  it.each([0, 1])('海岸線に沿って分けると、東西の端にある切り口の頂点を共有する（引き継ぐ片 %i）', (inherit) => {
    const before = project([oneYear(seamToSeam(-90))]);
    const root = split(before, 'A', box(90, -75, 180, -70).at, { closed: true, inherit });
    expectSound(root, before, 'A');
    const ids = piecesAt(root, 'A').map((id) => idAt(root, id, [-180, -70]));
    expect(ids[0]).toBeDefined();
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it.each([0, 1])('東西の端に沿う切り口の途中に置いた頂点も、両側で共有する（引き継ぐ片 %i）', (inherit) => {
    const a = seamToSeam(-85);
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = reopen(split(before, 'A', [[170, -82], [180, -82], [180, -78], [180, -74], [170, -74]], { closed: true, inherit }));
    expectSound(root, before, 'A');
    const ids = piecesAt(root, 'A').map((id) => idAt(root, id, [-180, -78]));
    expect(ids[0]).toBeDefined();
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it.each([0, 1])('元から東西の端にある頂点を切り口が通っても、両側で共有する（引き継ぐ片 %i）', (inherit) => {
    const a = seamToSeamWithMiddles();
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = reopen(split(before, 'A', box(170, -82, 180, -74).at, { closed: true, inherit, year: 1200 }));
    expect(issues(root)).toEqual([]);
    const ids = piecesAt(root, 'A', 1200).map((id) => idAt(root, id, [-180, -78], 1200));
    expect(ids[0]).toBeDefined();
    expect(ids).toEqual([ids[0], ids[0]]);
    // 1500 年の面は、東西の端にそれぞれ頂点を持ったまま変わらない。
    const later = referencedVertexIds(featureByIdAt(root, Y(1500), F('A'))!);
    expect(new Set(later).size).toBe(later.length);
    expect(later).toHaveLength(a.vertices.length);
    expect(sameWorldLand(landAt(root, 'A', 1500)!, landAt(before, 'A', 1500)!)).toBe(true);
  });

  it.each([
    [0, '北から南まで', [-70, -70, -70, -70, -71, -84, -85, -85, -85, -85], box(-170, -88, -160, -65).at],
    [1, '北から南まで', [-70, -70, -70, -70, -71, -84, -85, -85, -85, -85], box(-170, -88, -160, -65).at],
    [0, '海岸線と東西の端を一緒に', [-70, -70, -80, -70, -73, -86, -89, -89, -89, -89], box(165, -85, 195, -68).at],
    [1, '海岸線と東西の端を一緒に', [-70, -70, -80, -70, -73, -86, -89, -89, -89, -89], box(165, -85, 195, -68).at],
  ] as const)('東西の端の辺が途中だけ重なる帯を切り出せる（引き継ぐ片 %i、%s）', (inherit, _, lats, line) => {
    const lons = [-180, -90, 0, 90, -180, -180, 90, 0, -90, -180];
    const points = lats.map((lat, i) => [String(i), lons[i]!, lat] as const);
    const before = project([oneYear({ feature: leafOf('A', points.map(([id]) => id)), vertices: verts(points) })]);
    const root = reopen(split(before, 'A', line, { closed: true, inherit }));
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A')).toHaveLength(2);
  });

  it('開いた線で東西に分けたときは、それぞれの片に元の端が残る', () => {
    const before = project([oneYear(seamToSeam(-90))]);
    const root = split(before, 'A', [[10, -50], [10, -95]]);
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A').map((id) => idAt(root, id, [-180, -70])).sort()).toEqual(['0', '4']);
  });

  it.each([
    ['南極まで届く面の中', -90, box(0, -88, 1, -87).at],
    ['帯の東西の端をまたぐ範囲', -85, box(170, -81, 190, -78).at],
    ['東西の端と海岸線をまたぐ範囲', -90, box(170, -75, 190, -65).at],
  ] as const)('%s', (_, south, region) => {
    const before = project([oneYear(seamToSeam(south))]);
    for (const inherit of [0, 1]) {
      const root = split(before, 'A', region, { closed: true, inherit });
      expectSound(root, before, 'A');
      expect(kindsOf(root, 'A').flat()).toContain(S);
    }
  });
});

describe('普通の輪の両端が重なる面を、より新しい歴史の錨より前の年で分割する（B1056）', () => {
  const at = (year: number, { feature, vertices }: Face) => ({ year, features: [feature], vertices });
  /** 途中の年で分ける。どの年の土地も変わらず、`later` 年の面が、東西の端に別々の頂点を持ったまま残ることを確かめる。 */
  const expectSplit = (before: DomainRoot, target: string, line: readonly LonLat[], opts: { closed: boolean; inherit: number }, later: number) => {
    const root = reopen(split(before, target, line, { ...opts, year: 1300 }));
    expect(issues(root)).toEqual([]);
    const pieces = featuresAt(root, Y(1300)).filter((f) => f.kind === 'leaf').map((f) => String(f.id));
    expect(pieces).toHaveLength(2);
    const lands = pieces.map((id) => landAt(root, id, 1300)!);
    expect(worldOverlapDeg2(lands[0]!, lands[1]!)).toBeCloseTo(0, 6);
    expect(sameWorldLand(lands.flat(), landAt(before, 'A', 1300)!)).toBe(true);
    const ids = (r: DomainRoot) => referencedVertexIds(featureByIdAt(r, Y(later), F('A'))!);
    const places = (r: DomainRoot) => ids(r).map((id) => getVertex(verticesAt(r, Y(later)), id)!.coordinate);
    expect(places(root)).toEqual(expect.arrayContaining(places(before)));
    expect(new Set(ids(root)).size).toBe(ids(root).length);
    expect(sameWorldLand(landAt(root, 'A', later)!, landAt(before, 'A', later)!)).toBe(true);
    return root;
  };
  const RINGS = [
    ['内側の輪', [[-125, -78], [-105, -78], [-105, -69], [-125, -69]]],
    ['世界を一周する輪', [[-180, -78], [-60, -78], [60, -78], [180, -78], [180, -69], [60, -69], [-60, -69], [-180, -69]]],
    ['幅 350 度の輪', [[-175, -78], [-55, -78], [65, -78], [175, -78], [175, -69], [65, -69], [-55, -69], [-175, -69]]],
  ] as const;

  it.each(RINGS.flatMap(([name, line]) => [0, 1].map((inherit) => [name, inherit, line] as const)))(
    '東西の端の辺の途中にも頂点がある帯を、%sで分けられる（引き継ぐ片 %i）', (_, inherit, line) => {
      const a = bandWithMiddles([-72], [-72]);
      const alone = split(project([hist('A', [at(1000, a)])]), 'A', line, { closed: true, inherit, year: 1300 });
      const root = expectSplit(project([hist('A', [at(1000, a), at(1600, a)])]), 'A', line, { closed: true, inherit }, 1600);
      // 1600 年の歴史の錨が無いときと、同じ土地に分かれる。
      for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(root, id, 1300)!, landAt(alone, id, 1300)!)).toBe(true);
    });

  it.each([
    ['東側だけ', [-72], [], 0], ['東側だけ', [-72], [], 1], ['西側だけ', [], [-80], 0], ['西側だけ', [], [-80], 1],
    ['両側の別の緯度', [-72], [-80], 0], ['両側の別の緯度', [-72], [-80], 1],
  ] as const)('途中の頂点が%sにある帯を、縦の線と、南北に貫く輪で分けられる（%j・%j、引き継ぐ片 %i）', (_, east, west, inherit) => {
    const a = bandWithMiddles(east, west);
    const before = project([hist('A', [at(1000, a), at(1600, a)])]);
    expectSplit(before, 'A', [[-132, -50], [-127, -90]], { closed: false, inherit }, 1600);
    expectSplit(before, 'A', box(-125, -88, -105, -60).at, { closed: true, inherit }, 1600);
  });

  it.each(ACROSS_SLANT.flatMap(([name, line]) => [0, 1].map((inherit) => [name, inherit, line] as const)))(
    '両端の頂点を、より新しい歴史の錨か隣が使っていても、斜めの海岸線をまたぐ%sの輪で分けられる（引き継ぐ片 %i）', (_, inherit, line) => {
      const a = slantedBand();
      const alone = split(project([oneYear(a)]), 'A', line, { closed: true, inherit });
      const root = expectSplit(project([hist('A', [at(1000, a), at(1600, a)])]), 'A', line, { closed: true, inherit }, 1600);
      // 両端の頂点を使うものが無いときと、同じ土地に分かれる。
      for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(root, id, 1300)!, landAt(alone, id)!)).toBe(true);
      // 隣は土地を変えず、海岸線の切り口を、両側の片と同じ頂点で持つ。
      const shared = project([oneYear(a), oneYear(coastNeighbour(true, a))]);
      const beside = reopen(split(shared, 'A', line, { closed: true, inherit }));
      expectSound(beside, shared, 'A');
      for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(beside, id)!, landAt(alone, id)!)).toBe(true);
      const idsOf = (r: DomainRoot, id: string) => referencedVertexIds(featureByIdAt(r, Y(1000), F(id))!);
      const cuts = idsOf(beside, 'C').filter((id) => !idsOf(shared, 'C').includes(id));
      expect(cuts).toHaveLength(2);
      for (const id of ['A', 'NEW1']) expect(idsOf(beside, id)).toEqual(expect.arrayContaining(cuts));
      // 分割片が追加する頂点は、両側で持つ切り口 2 つと、線の角 2 つだけである。海岸線の途中に余分な
      // 頂点はない。
      expect(idsOf(beside, 'A').length + idsOf(beside, 'NEW1').length).toBe(idsOf(shared, 'A').length + 8);
    });

  it.each([0, 1])('海岸線にほぼ重なる辺を持つ輪で分けると、2 つの片が切り口を同じ頂点で持つ（引き継ぐ片 %i）', (inherit) => {
    const { band, loop, cut } = ALMOST_ALONG_COAST;
    const root = expectSplit(project([hist('A', [at(1000, band), at(1600, band)])]), 'A', loop, { closed: true, inherit }, 1600);
    const shared = idAt(root, 'A', cut, 1300);
    expect(shared).toBeDefined();
    expect(idAt(root, 'NEW1', cut, 1300)).toBe(shared);
  });

  it('同じ位置を 2 回通る輪で、番号を使い続ける頂点を付け替えない', () => {
    const south = ['be -180 -86', 'b3 90 -86', 'b2 0 -86', 'b1 -90 -86', 'bw -180 -86'];
    const north = ['tw -180 -62', 't1 -90 -62', 't2 0 -62', 't3 90 -62', 'te -180 -62'];
    const before = project([hist('A', [
      at(1300, bandOf(['w2 -180 -66', ...north, 'e0 -180 -66', 'e1 -180 -70', ...south, 'w0 -180 -80', 'w1 -180 -72'])),
      at(1450, bandOf([...north, ...south, 'w1 -180 -72'])),
      at(1600, bandOf([...north, ...south, 'w1x -180 -72'])),
    ])]);
    expectSplit(before, 'A', box(-180, -82, -160, -70).at, { closed: true, inherit: 1 }, 1450);
  });

  it.each([[0, [1000]], [1, [1000]], [0, [1000, 1600]], [1, [1000, 1600]]] as const)(
    '直轄領だけの国の帯も、縦の線と閉じた線で分けられる（引き継ぐ片 %i、歴史の錨 %j）', (inherit, years) => {
      const a = bandWithMiddles([], [-72], 'P');
      const before = project([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]), hist('A', years.map((year) => at(year, a))),
      ]);
      for (const [line, closed] of [[[[-104, -50], [-104, -90]], false], [RINGS[0][1], true], [RINGS[1][1], true]] as const) {
        const root = reopen(split(before, 'P', line, { closed, inherit, year: 1300 }));
        expect(issues(root)).toEqual([]);
        const lands = featuresAt(root, Y(1300)).map((f) => landAt(root, String(f.id), 1300)).filter((land) => land !== undefined);
        expect(lands).toHaveLength(2);
        expect(sameWorldLand(lands.flat(), landAt(before, 'P', 1300)!)).toBe(true);
      }
    });
});

const CAP = circle(60, N);
const BAY: readonly LonLat[] = [[10, 50], [10, 70], [30, 70], [30, 50]];
const BAND = [circle(40, N), [circle(60, N)]] as const;

describe('世界を一周する輪郭を持つ面の分割', () => {
  const CASES: readonly (readonly [string, Face, readonly LonLat[], boolean, Kinds])[] = [
    ['海岸線の 2 点を結ぶ線', face('A', CAP), BAY, false, [[N], [PLAIN]]],
    ['経度 180 度をまたぐ線', face('A', CAP), [[170, 50], [170, 70], [-170, 70], [-170, 50]], false, [[N], [PLAIN]]],
    ['1 周ずれた経度で描いた線', face('A', CAP), BAY.map(([lon, lat]) => [lon + 360, lat] as const), false, [[N], [PLAIN]]],
    ['元の頂点を通る線', face('A', CAP), [[0, 50], [0, 70], [120, 70], [120, 50]], false, [[N], [PLAIN]]],
    ['南極側の面', face('A', circle(-60, S)), [[10, -50], [10, -70], [30, -70], [30, -50]], false, [[S], [PLAIN]]],
    ['斜めの海岸線', face('A', { at: [[0, 50], [120, 61], [-120, 55]], side: N }), [[13, 30], [17, 71], [33, 73], [41, 30]], false, [[N], [PLAIN]]],
    ['1 点の円', face('A', { at: [[77, 60]], side: N }), BAY, false, [[N], [PLAIN]]],
    ['2 点の輪の短いほうの辺', face('A', { at: [[0, 60], [100, 60]], side: N }), BAY, false, [[N], [PLAIN]]],
    ['2 点の輪の長いほうの辺', face('A', { at: [[0, 60], [100, 60]], side: N }), [[-170, 50], [-170, 70], [-150, 70], [-150, 50]], false, [[N], [PLAIN]]],
    ['2 点の輪の両方の辺にかかる線', face('A', { at: [[0, 60], [100, 60]], side: N }), [[50, 50], [50, 70], [170, 70], [170, 50]], false, [[N], [PLAIN]]],
    ['2 か所を切る線（3 片）', face('A', CAP), [...BAY, [50, 50], [50, 70], [70, 70], [70, 50]], false, [[N], [PLAIN, PLAIN]]],
    ['両側が一周する土地を 2 か所で渡る線', face('A', ...BAND), [[10, 30], [10, 70], [100, 70], [100, 30]], false, [[PLAIN], [PLAIN]]],
    ['両側が一周する土地の海岸線の 2 点を結ぶ線', face('A', ...BAND), [[10, 30], [10, 50], [30, 50], [30, 30]], false, [[N, N], [PLAIN]]],
    ['普通の穴を通る線', face('A', CAP, [box(15, 65, 25, 75)]), [[10, 50], [10, 70], [30, 70], [30, 50]], false, [[N], [PLAIN]]],
    ['線の中に入る普通の穴', face('A', CAP, [box(15, 62, 25, 65)]), BAY, false, [[N], [PLAIN, PLAIN]]],
    ['線の外に残る普通の穴', face('A', CAP, [box(15, 72, 25, 75)]), BAY, false, [[N, PLAIN], [PLAIN]]],
    ['面の中を囲む閉じた線', face('A', CAP), [[10, 65], [30, 65], [30, 75], [10, 75]], true, [[N, PLAIN], [PLAIN]]],
    ['海岸線をまたいで囲む閉じた線', face('A', CAP), [[10, 50], [30, 50], [30, 75], [10, 75]], true, [[N], [PLAIN]]],
    ['一周の外周と、切られない飛び地', face('A', CAP, [], [box(12, 20, 20, 30), box(-60, 20, -50, 30)]), BAY, false, [[N, PLAIN, PLAIN], [PLAIN]]],
    ['切られない一周の外周と、切られる飛び地', face('A', CAP, [], [box(10, 20, 20, 30)]), [[15, 10], [15, 40]], false, [[N, PLAIN], [PLAIN]]],
  ];
  it.each(CASES)('%s: 片は重ならず、合わせると元の土地になる', (_, a, line, closed, kinds) => {
    const before = project([oneYear(a)]);
    const pieces = checkSplittable(a.feature, createVertexStore(a.vertices), lineOf(line, closed));
    const inherit = pieces.status === SPLIT_CHECK_STATUS.Splittable
      ? pieces.pieces!.findIndex(({ world }) => world!.some(({ outer }) => outer.kind === 'circling')) : -1;
    const store = createVertexStore(a.vertices);
    const areas = pieceAreasKm2(prepareSplit(a.feature, store, lineOf(line, closed)).result!, EARTH);
    const whole = shapeAreaKm2(a.feature.shape, (id) => getVertex(store, id)?.coordinate, EARTH);
    expect(areas.reduce((sum, km2) => sum + km2, 0) / whole).toBeCloseTo(1, 6);
    const root = split(before, 'A', line, { closed, inherit: Math.max(0, inherit) });
    expect(kindsOf(root, 'A')).toEqual(kinds);
    expectSound(root, before, 'A');
  });

  it.each([0,170].flatMap(shift => [0,1,2].map(inherit => [shift, inherit] as const)))('B1336: 一周する面の3片（経度移動 %i）で引き継ぐ片 %i のほかを1地物にする', (shift, inherit) => {
    const a = face('A', CAP);
    const neighbour = face('B', { at: CAP.at, side: S });
    const before = project([oneYear(a), oneYear(neighbour)]);
    const line = ([...BAY, [50,50], [50,70], [70,70], [70,50]] as readonly LonLat[]).map(([lon,lat]) => [lon+shift,lat] as const);
    const raw = prepareSplit(a.feature, createVertexStore(a.vertices), lineOf(line, false)).result!;
    expect(raw.pieces).toHaveLength(3);
    const after = split(before, 'A', line, { inherit });
    const ids = piecesAt(after, 'A');
    expect(ids).toHaveLength(2);
    expect(sameWorldLand(landAt(after,'A')!, raw.pieces[inherit]!.world!)).toBe(true);
    const other = ids.find(id => id !== 'A')!;
    expect(sameWorldLand(landAt(after,other)!, raw.pieces.filter((_, i) => i !== inherit).flatMap(p => p.world!))).toBe(true);
    for (const lon of [10,30,50,70]) {
      const at: LonLat = [wrapLonDeg(lon+shift),60];
      const shared = idAt(after, 'B', at);
      expect(shared).toBeDefined();
      expect(ids.some(id => idAt(after,id,at) === shared)).toBe(true);
    }
    expectSound(after, before, 'A');
  });
  it.each([
    ['3 点の輪', CAP], ['1 点の円', { at: [[77, 60]], side: N }], ['2 点の輪', { at: [[0, 60], [100, 60]], side: N }],
  ] as const)('海岸線を共有する一周の面にも、切り口の頂点が入る（%s）', (_, ring) => {
    const before = project([face('A', ring), face('B', { at: ring.at, side: S })].map(oneYear));
    for (const line of [BAY, [[-170, 50], [-170, 70], [-150, 70], [-150, 50]] as const, [[50, 50], [50, 70], [170, 70], [170, 50]] as const]) {
      const root = split(before, 'A', line);
      expectSound(root, before, 'A');
      const cut = [line[0]![0], 60] as const;
      expect(idAt(root, 'B', cut)).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, cut)).toBe(idAt(root, 'B', cut));
    }
  });

  it('海岸線を共有する普通の面にも、切り口の頂点が入る', () => {
    const before = project([face('A', CAP), face('B', box(0, 40, 120, 60))].map(oneYear));
    const root = split(before, 'A', BAY);
    expectSound(root, before, 'A');
    for (const at of [[10, 60], [30, 60]] as const) {
      expect(idAt(root, 'B', at)).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, at)).toBe(idAt(root, 'B', at));
    }
  });

  it('上位領域の下位領域を分けると、新しくできた面も同じ上位領域に入る', () => {
    const a = face('A', CAP, [], [], { parent: 'P' });
    const before = project([hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]), oneYear(a)]);
    const root = split(before, 'A', BAY);
    expect(featureByIdAt(root, Y(1000), F('NEW1'))?.parentId).toBe(F('P'));
    expect(issues(root)).toEqual([]);
  });

  it.each([
    ['一周する土地を 1 回渡るだけの線', face('A', ...BAND), [[10, 30], [10, 70]], false, SPLIT_REJECT.DoesNotPierce],
    ['端が土地の中にある線', face('A', CAP), [[10, 50], [10, 70], [30, 70]], false, SPLIT_REJECT.DoesNotPierce],
    ['土地に触れない線', face('A', CAP), [[10, 10], [30, 10]], false, SPLIT_REJECT.DoesNotPierce],
    ['土地の中で自分と交わる線', face('A', CAP), [[10, 50], [30, 80], [10, 80], [30, 50]], false, SPLIT_REJECT.SelfIntersectingCut],
    ['世界を一周して始点の 1 周先まで続く開いた線', face('A', CAP), [[0, 70], [120, 70], [240, 70], [360, 70]], false, SPLIT_REJECT.SelfIntersectingCut],
    ['極に着いて終わる、経線に沿う線', face('A', CAP), [[0, 50], [0, 89.999999]], false, SPLIT_REJECT.DoesNotPierce],
  ] as const)('%sは、理由を言って断る', (_, a, line, closed, reason) => {
    const check = checkSplittable(a.feature, createVertexStore(a.vertices), lineOf(line, closed));
    expect(check.status !== SPLIT_CHECK_STATUS.Splittable && check.reason).toBe(reason);
  });
});

describe('世界を一周する輪郭を持つ面で、［分断線を確定］を押して断られたときの文', () => {
  /** 画面と同じ手順で、面を選び、点を配置し、確定を押す。`close` は最初の点の円のクリック。 */
  const refusal = (target: Face, points: readonly LonLat[], close: boolean): string | null => {
    const store = createVertexStore(target.vertices);
    const { result } = renderHook(() => useKnifeTool({
      resolveFeature: () => target.feature,
      resolveStore: () => store,
      resolveGeoParams: () => EARTH,
      anchorTime: () => Y(1000),
      ids: { nextFeatureId: () => asFeatureId('N'), nextVertexId: () => asVertexId('n'), nextRingId: () => asRingId('n') },
      startProcess: () => { throw new Error('確定まで進まない'); },
      onCommitted: () => undefined,
    }));
    act(() => { result.current.start(); });
    act(() => { result.current.selectTarget(target.feature.id); });
    for (const [lon, lat] of points) act(() => { result.current.placeCutPoint(createCoordinate(lon, lat)); });
    if (close) act(() => { result.current.clickInsideCircle(createCoordinate(points[0]![0], points[0]![1]), true); });
    act(() => { result.current.confirmCut(); });
    return result.current.message;
  };
  const A = face('A', CAP);
  const PLAIN_FACE = face('A', box(0, 40, 100, 60));

  it.each([
    ['端が土地の中にある線', A, [[10, 50], [10, 70], [30, 70]], '面の外から中を通って外へ引くか'],
    ['土地に触れない線', A, [[10, 10], [30, 10]], '面の外から中を通って外へ引くか'],
    ['一周する土地を 1 回渡るだけの線', face('A', ...BAND), [[10, 30], [10, 70]], '面の外から描き始めて'],
  ] as const)('%sは、線を延ばす案内をせず、面の外まで描く案内をする', (_, target, points, expected) => {
    const text = refusal(target, points, false);
    expect(text).not.toContain('延長');
    expect(text).toContain(expected);
    expect(text).not.toContain('横切っていない');
  });

  it('一周の輪郭が 2 つある面では、描き始めた側の外まで戻る必要があることを言う', () => {
    expect(refusal(face('A', ...BAND), [[10, 30], [10, 70]], false)).toContain('描き始めた側の外まで戻る');
    expect(refusal(A, [[10, 10], [30, 10]], false)).not.toContain('描き始めた側');
  });

  it('案内のとおり、描き始めた側の外まで戻る線なら、輪郭が 2 つある面も分けられる', () => {
    expect(refusal(face('A', ...BAND), [[10, 30], [10, 70], [40, 70], [40, 30]], false)).toBeNull();
  });

  it('世界の全部の面には外が無いので、線を閉じて囲む案内をする。案内のとおりにすると分けられる', () => {
    const LAKE = box(100, 0, 140, 30);
    for (const seas of [[], [LAKE]]) {
      const target = face('A', { at: [], side: N }, seas);
      const line: readonly LonLat[] = [[-20, 0], [20, 0], [20, 30]];
      const text = refusal(target, line, false);
      expect(text).toContain('分断線を閉じて');
      expect(text).not.toContain('面の外');
      expect(refusal(target, line, true)).toBeNull();
    }
  });

  it('幅がちょうど 180 度の閉じた線は、途中に頂点を配置するように言う', () => {
    expect(refusal(A, [[-90, 70], [90, 70], [90, 80], [-90, 80]], true)).toContain('途中に頂点を配置');
    expect(refusal(A, [[-90, 70], [0, 70], [90, 70], [90, 80], [0, 80], [-90, 80]], true)).toBeNull();
  });

  it('1 周を少しでも超える閉じた線は、穴あけと同じく自己交差として断る', () => {
    const over = [[-180, 70], [-60, 70], [60, 70], [180.001, 70], [180.001, 80], [60, 80], [-60, 80], [-180, 80]] as const;
    expect(refusal(A, over, true)).toContain('自分自身と交わっています');
    // 東西の端が重なる普通の輪でも同じ。
    const again = [[-170, -80], [-50, -80], [70, -80], [170, -80], [-140, -80], [-140, -75], [170, -75], [70, -75], [-50, -75], [-170, -75]] as const;
    expect(refusal(seamToSeam(-85), again, true)).toContain('自分自身と交わっています');
  });

  it('普通の面でも、面の外まで描く案内をする（B772）。一周しない線の自己交差は、自己交差と言う', () => {
    expect(refusal(PLAIN_FACE, [[10, 10], [30, 10]], false)).toBe(SPLIT_REJECT_TEXT.doesNotPierce);
    expect(refusal(A, [[10, 50], [30, 80], [10, 80], [30, 50]], false)).toContain('自分自身と交わっています');
  });
});

describe('普通の面の分割との対応', () => {
  /** 同じ線を、普通の面と、世界を一周する面にかける。一周の面の海岸線は、普通の面の南の辺と同じ緯度にある。 */
  const wide = (south: number): RingSpec =>
    ({ at: [[-90, south], [0, south], [90, south], [90, 85], [0, 85], [-90, 85]] });
  const both = (holes: readonly RingSpec[], more: readonly RingSpec[] = []) =>
    [face('A', wide(60), holes, more), face('A', CAP, holes, more)] as const;
  /** 片ごとの輪の数（外周・穴・飛び地）。断りは理由。 */
  const outcome = (f: Face, line: readonly LonLat[], closed: boolean): unknown => {
    const root = project([oneYear(f)]);
    const check = checkSplittable(f.feature, createVertexStore(f.vertices), lineOf(line, closed));
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) return check.reason;
    // 分割片の並びは、通常の面と世界を一周する面で異なることがある。どちらの場合も同じ大きな土地を
    // 引き継ぐ。
    const inherit = largestPieceIndex(prepareSplit(f.feature, createVertexStore(f.vertices), lineOf(line,closed)).result!, EARTH);
    return { choices: check.pieces!.length, rings: kindsOf(split(root, 'A', line, { closed, inherit }), 'A').map((rings) => rings.length).sort() };
  };
  const TWICE: readonly LonLat[] = [...BAY, [50, 50], [50, 70], [70, 70], [70, 50]];
  const HOLE = box(15, 62, 25, 65);
  const ISLES = [box(12, 20, 20, 30), box(-60, 20, -50, 30)];
  it.each([
    ['海岸線の 2 点', BAY, false, both([])],
    ['2 か所', TWICE, false, both([])],
    ['穴が線の内側', BAY, false, both([HOLE])],
    ['穴が線の外側', BAY, false, both([box(15, 72, 25, 75)])],
    ['穴を通る', BAY, false, both([box(15, 65, 25, 75)])],
    ['穴の中の島', BAY, false, both([box(12, 62, 28, 68)], [box(15, 63, 20, 65)])],
    ['飛び地のある面', BAY, false, both([], ISLES)],
    ['飛び地のある面を 2 か所', TWICE, false, both([], ISLES)],
    ['飛び地だけを切る線', [[15, 15], [15, 35]], false, both([], ISLES)],
    ['線の先に飛び地がある線', BAY, false, both([], [box(5, 20, 40, 30)])],
    ['中を囲む閉じた線', [[10, 65], [30, 65], [30, 75], [10, 75]], true, both([])],
    ['海岸線をまたぐ閉じた線', [[10, 50], [30, 50], [30, 75], [10, 75]], true, both([HOLE])],
    ['飛び地だけを囲む閉じた線', [[10, 15], [30, 15], [30, 35], [10, 35]], true, both([], ISLES)],
    ['端が土地の中', [[10, 50], [10, 70], [30, 70]], false, both([])],
    ['触れない', [[10, 10], [30, 10]], false, both([])],
    ['土地の中で自分と交わる', [[10, 50], [30, 80], [10, 80], [30, 50]], false, both([])],
    ['海岸線の上で自分と交わる', [[10, 50], [30, 70], [10, 70], [30, 50]], false, both([])],
    ['土地の外で自分と交わる', [[10, 30], [30, 70], [10, 70], [30, 30]], false, both([])],
  ] as const)('%s: 片の数・輪の数・断りの理由が普通の面と同じ', (_, line, closed, [plain, circling]) => {
    expect(outcome(circling, line, closed)).toEqual(outcome(plain, line, closed));
  });

  it.each([
    ['海から普通の穴までの線', [[20, 50], [20, 70]], both([box(15, 65, 25, 75)]), [1, 1], SPLIT_REJECT.DoesNotPierce],
  ] as const)('%s: 普通の面は線を延ばして切り、一周の面は描いた範囲だけで切る', (_, line, [plain, circling], extended, drawn) => {
    expect(outcome(plain, line, false)).toEqual({ choices: 2, rings: extended });
    expect(outcome(circling, line, false)).toEqual(drawn);
  });

  const later = (id: string, now: Face, after: Face) => hist(id, [
    { year: 1000, end: 1500, features: [now.feature], vertices: now.vertices },
    { year: 1500, features: [after.feature], vertices: after.vertices },
  ]);
  it('より新しい年の歴史の錨の形が違うとき・同じときの扱いが、普通の面と同じ', () => {
    const [plain, circling] = both([]);
    const moved = { plain: face('A', wide(55)), circling: face('A', circle(55, N)) };
    const statusOf = (now: Face, after: Face) => {
      const result = trySplit(project([later('A', now, after)]), 'A', BAY);
      return result.status === PROCESS_STATUS.Committed ? [result.status, starts(result.state, 'A'), starts(result.state, 'NEW1')] : [result.status];
    };
    for (const [a, b] of [[plain, plain], [plain, moved.plain]] as const) {
      expect(statusOf(circling, a === b ? circling : moved.circling)).toEqual(statusOf(a, b));
    }
  });
});

describe('より新しい年の歴史の錨を持つ隣の面', () => {
  const TWO: RingSpec = { at: [[0, 60], [100, 60]], side: N };
  const FAR: readonly LonLat[] = [[-170, 50], [-170, 70], [-150, 70], [-150, 50]];
  /** 1500 年の隣は、同じ形のままか、別の頂点で北へ退いた形。 */
  const CASES: readonly (readonly [string, Face, Face, Face, readonly LonLat[], LonLat])[] = [
    ['普通の面を分け、隣は 2 点の輪', face('B', box(0, 40, 100, 60)), face('A', TWO), face('A', { at: [[0, 65], [100, 65]], side: N }), [[50, 30], [50, 65]], [50, 60]],
    ['2 点の輪を短いほうの辺で分け、隣は普通の面', face('A', TWO), face('B', box(0, 40, 100, 60)), face('B', box(0, 40, 100, 55)), BAY, [10, 60]],
    ['2 点の輪を長いほうの辺で分け、隣は反対の極の側', face('A', TWO), face('C', { at: TWO.at, side: S }), face('C', { at: [[0, 55], [100, 55]], side: S }), FAR, [-170, 60]],
    ['1 点の円を分け、隣は反対の極の側', face('A', { at: [[77, 60]], side: N }), face('C', { at: [[77, 60]], side: S }), face('C', { at: [[77, 55]], side: S }), FAR, [-170, 60]],
    ['3 点の輪を分け、隣は普通の面', face('A', CAP), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), BAY, [10, 60]],
  ];
  it.each(CASES)('%s: 同じ形の年には同じ切り口の頂点が入り、離れた形の年は変わらない', (_, target, next, away, line, cut) => {
    const id = String(target.feature.id);
    const nextId = String(next.feature.id);
    for (const after of [next, away]) {
      for (const own of [
        oneYear(target),
        hist(id, [1000, 1500].map((year) => ({ year, features: [target.feature], vertices: target.vertices }))),
      ]) {
        const before = project([own, hist(nextId, [
          { year: 1000, end: 1500, features: [next.feature], vertices: next.vertices },
          { year: 1500, features: [after.feature], vertices: after.vertices },
        ])]);
        const root = split(before, id, line);
        expectSound(root, before, id);
        expect(idAt(root, id, cut)).toBeDefined();
        for (const year of [1000, 1500]) {
          const shared = year === 1000 || after === next;
          const lands = piecesAt(root, id, year).map((piece) => landAt(root, piece, year)!);
          expect(sameWorldLand(lands.flat(), landAt(before, id, year)!)).toBe(true);
          expect(sameWorldLand(landAt(root, nextId, year)!, landAt(before, nextId, year)!)).toBe(true);
          expect(idAt(root, nextId, cut, year)).toBe(shared ? idAt(root, id, cut) : undefined);
          for (const piece of piecesAt(root, id, year)) expect(idAt(root, piece, cut, year)).toBe(idAt(root, id, cut));
        }
      }
    }
  });
});

describe('半周以上の辺を割る点', () => {
  const TWO: RingSpec = { at: [[0, 60], [100, 60]], side: N };
  const DOT: RingSpec = { at: [[77, 60]], side: N };
  const B = face('B', box(0, 40, 100, 60));
  /** 割る点が辺の途中に乗り、割る辺とは両端が違う面。 */
  const C = face('C', box(-160, 40, -100, 60));
  const CUT_B: readonly LonLat[] = [[50, 30], [50, 65]];
  const CASES: readonly (readonly [string, readonly Face[], string, readonly LonLat[], LonLat])[] = [
    ['2 点の輪を分ける', [face('A', TWO), C], 'A', BAY, [-130, 60]],
    ['2 点の輪を分け、同じ両端の面もある', [face('A', TWO), face('D', { at: TWO.at, side: S })], 'A', BAY, [-130, 60]],
    ['1 点の円を分ける', [face('A', DOT), face('C', box(-175, 40, -20, 60))], 'A', BAY, [-136.5, 60]],
    ['2 点の輪と隣り合う普通の面を分ける', [face('A', TWO), B, C], 'B', CUT_B, [-130, 60]],
    ['2 点の輪と 2 か所で隣り合う普通の面を分ける', [face('A', TWO), face('B', box(0, 40, 100, 60), [], [box(-160, 40, -100, 60)])], 'B', CUT_B, [-130, 60]],
  ];
  it.each(CASES)('%sと、割った点を、同じ境を持つほかの面も共有する。歴史の錨は増えない', (_, faces, target, line, at) => {
    for (const year of [1000, 1200]) {
      const before = project(faces.map(({ feature, vertices }) =>
        hist(String(feature.id), [1000, 1500].map((start) => ({ year: start, features: [feature], vertices })))));
      const root = split(before, target, line, { year });
      expect(issues(root)).toEqual([]);
      // 一周の面を分割した年より古い歴史の錨があると、元の地物の 1500 年の歴史の錨には分割点が入らない
      // （B660）。
      for (const y of year === 1200 && target === 'A' ? [year] : [year, 1500]) {
        const ids = featuresAt(root, Y(y)).map((f) => idAt(root, String(f.id), at, y)).filter((id) => id !== undefined);
        expect(ids.length).toBe(2);
        expect(new Set(ids).size).toBe(1);
      }
      for (const { feature } of faces) {
        const id = String(feature.id);
        expect(sameWorldLand(landAt(root, id)!, landAt(before, id)!)).toBe(year === 1200 || id !== target);
        if (String(feature.id) !== target) expect(starts(root, String(feature.id))).toEqual(starts(before, String(feature.id)));
      }
    }
  });
});

describe('普通の穴が接する帯状の新しい片', () => {
  const strip = (s: number): LonLat[] => [[-180, 70 * s], [-60, 70 * s], [60, 70 * s], [180, 70 * s], [180, 80 * s], [60, 80 * s], [-60, 80 * s], [-180, 80 * s]];
  it.each([['北', 1, N], ['南', -1, S]] as const)('近い極の側を土地とする輪を外周にする（%s半球）', (_, s, side) => {
    for (const [from, to] of [[70, 75], [75, 80], [73, 77], [65, 75], [75, 85]] as const) {
      const hole = box(-70, Math.min(from * s, to * s), 70, Math.max(from * s, to * s));
      const before = project([oneYear(face('A', circle(60 * s, side), [hole]))]);
      const root = split(before, 'A', strip(s), { closed: true, inherit: 1 });
      expectSound(root, before, 'A');
      const made = featureByIdAt(root, Y(1000), F('NEW1')) as LeafFeature;
      expect(made.shape.rings.flatMap((ring) => ring.circlingSide ?? [])).toEqual([side, side]);
    }
  });
});

describe('半周以上の辺が関わる分割', () => {
  const both = (at: readonly LonLat[]) => [face('A', { at, side: N }), face('C', { at, side: S })] as const;

  it('1 点の円を、ちょうど半周の辺が 2 本できる線で分けても、隣が切り口の頂点を共有する', () => {
    const before = project(both([[0, 60]]).map(oneYear));
    const root = split(before, 'A', [[180, 60], [190, 70], [170, 70]], { closed: true });
    expectSound(root, before, 'A');
    const cut = idAt(root, 'C', [-180, 60]);
    expect(cut).toBeDefined();
    for (const id of piecesAt(root, 'A')) expect(idAt(root, id, [-180, 60])).toBe(cut);
  });

  describe.each(['A', 'C'])('2 点の輪の辺が 2 本ともちょうど半周のとき（%s を分ける）', (target) => {
    const other = target === 'A' ? 'C' : 'A';
    const past = (lat: number): number => (target === 'A' ? lat : 120 - lat);
    const line = (points: readonly LonLat[]): LonLat[] => points.map(([lon, lat]) => [lon, past(lat)]);
    it.each([
      ['片方の辺だけを切る線', [[5, 35], [-75, 60], [7, 80], [92, 80], [60, 60], [94, 35]]],
      ['両方の辺を切る線', [[5, 35], [-75, 60], [7, 80], [92, 80], [65, 60], [94, 35]]],
    ] as const)('%sで分けても、隣が切り口の頂点を共有する', (_, points) => {
      for (const at of [[[-120, 60], [60, 60]], [[60, 60], [-120, 60]]] as const) {
        for (const later of [false, true]) {
          const before = project(both(at).map((f) => hist(String(f.feature.id), [
            { year: 1000, features: [f.feature], vertices: f.vertices },
            ...(later ? [{ year: 1500, features: [f.feature], vertices: f.vertices }] : []),
          ])));
          const root = split(before, target, line(points));
          expectSound(root, before, target);
          for (const id of piecesAt(root, target)) {
            for (const v of referencedVertexIds(featureByIdAt(root, Y(1000), F(id))!)) {
              const { lon, lat } = getVertex(verticesAt(root, Y(1000)), v)!.coordinate;
              if (lat === 60) expect([lon, idAt(root, other, [lon, lat])]).toEqual([lon, String(v)]);
            }
          }
          if (later) expect(sameWorldLand(landAt(root, other, 1500)!, landAt(before, other)!)).toBe(true);
          expect(starts(root, other)).toEqual(starts(before, other));
        }
      }
    });
  });

  it('分断線の角が普通の隣との境の上にもあるとき、隣が同じ辺の切り口を全部共有する', () => {
    const land = box(-58, -64, -48, -53);
    const before = project([
      face('A', { at: [[175, -32], [-15, -35]], side: S }, [land]),
      face('G', land),
    ].map(oneYear));
    const root = split(before, 'A', [[-100, -30], [-48, -58.5], [-64, -63], [0, -75]], { closed: true });
    expectSound(root, before, 'A');
    const store = verticesAt(root, Y(1000));
    const onBorder = new Set(piecesAt(root, 'A').flatMap((id) => referencedVertexIds(featureByIdAt(root, Y(1000), F(id))!))
      .filter((v) => {
        const { lon, lat } = getVertex(store, v)!.coordinate;
        return lon === -48 && lat > -64 && lat < -53;
      }));
    expect(onBorder.size).toBe(2);
    const held = referencedVertexIds(featureByIdAt(root, Y(1000), F('G'))!);
    for (const v of onBorder) expect(held).toContain(v);
  });

  it('片が 2 点の輪で残る分割を、同じ境を持つ隣があっても、前の年の形を理由に断らない', () => {
    const before = project(both([[0, 31], [10, 38]]).map(oneYear));
    for (const year of [1000, 1600]) {
      const root = split(before, 'C', [[0, 31], [59.45106, 64.22667], [67.64076, 41.76109]], { closed: true, year });
      expect(issues(root)).toEqual([]);
      const lands = piecesAt(root, 'C', year).map((id) => landAt(root, id, year)!);
      expect(sameWorldLand(lands.flat(), landAt(before, 'C')!)).toBe(true);
      expect(sameWorldLand(landAt(root, 'A', year)!, landAt(before, 'A')!)).toBe(true);
    }
  });

  it('後の年の重なりで前からある面を優先すると、覆われた新しい面が後の年に無くなる', () => {
    const now = face('A', { at: [[0, 46], [120, 38], [-120, 38]], side: N });
    const later = now.vertices.map((v) => (v.coordinate.lon === -120 ? { ...v, coordinate: createCoordinate(-120, 33) } : v));
    const before = project([hist('A', [
      { year: 1000, features: [now.feature], vertices: now.vertices },
      { year: 1500, features: [now.feature], vertices: later },
    ])]);
    const { binding, edit, first } = beginSplit(before, 'A', [[10, 30], [10, 60], [40, 60], [40, 30]]);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
    const result = applyToEnd(binding, edit)(first.conflicts.map(({ id }) =>
      ({ conflictId: id, priorityFeatureId: F('A'), adjustFeatureId: F('NEW1') })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
    const root = result.state;
    expect(issues(root)).toEqual([]);
    expect(piecesAt(root, 'A', 1000)).toHaveLength(2);
    expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
    expect(sameWorldLand(landAt(root, 'A', 1500)!, landAt(before, 'A', 1500)!)).toBe(true);
  });

  it('頂点から長いほうの辺へまっすぐ渡る線で分ける', () => {
    const before = project([oneYear(face('A', { at: [[0, 40], [100, 60]], side: N }))]);
    const root = split(before, 'A', [[-75, 44], [100, 60], [100, 30]]);
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A')).toHaveLength(2);
  });

  it('往復して東西の端が経度 180 度で重なる閉じた線は、囲んだ土地と残りの土地に分ける', () => {
    const before = project([oneYear(face('A', CAP))]);
    const strip = (half: number): LonLat[] =>
      [[-half, 70], [-60, 70], [60, 70], [half, 70], [half, 80], [60, 80], [-60, 80], [-half, 80]];
    const root = split(before, 'A', strip(180), { closed: true });
    expectSound(root, before, 'A');
    const whole = landAt(before, 'A')!;
    const cap = (lat: number): WorldArea => resolveWorldArea(face('X', circle(lat, N)).feature.shape, createVertexStore(face('X', circle(lat, N)).vertices))!;
    const deg2 = (area: WorldArea): number => worldOverlapDeg2(area, whole)!;
    const band = deg2(cap(70)) - deg2(cap(80));
    const sizes = piecesAt(root, 'A').map((id) => deg2(landAt(root, id)!)).sort((p, q) => p - q);
    expect(sizes[0]).toBeCloseTo(band, 6);
    expect(sizes[1]).toBeCloseTo(deg2(whole) - band, 6);
    for (const id of piecesAt(root, 'A')) {
      const inBand = worldOverlapDeg2(landAt(root, id)!, cap(70))! - worldOverlapDeg2(landAt(root, id)!, cap(80))!;
      expect([0, band].some((v) => Math.abs(inBand - v) < 1e-6)).toBe(true);
    }
  });
});

describe('決まった種の乱数で作った一周の面と分断線', () => {
  it('片は重ならず、合わせると元の土地になり、開き直しても同じ', () => {
    let seed = 20261226;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    const counts = { split: 0, refused: 0 };
    for (let i = 0; i < 300; i += 1) {
      const south = random() < 0.5;
      const lat = (v: number): number => (south ? -v : v);
      const n = 1 + Math.floor(random() * 6);
      const lons = Array.from({ length: n }, (_, k) => at((k * 360) / n - 180, ((k + 0.45) * 360) / n - 180));
      if (random() < 0.5) lons.reverse();
      const ring: RingSpec = { at: lons.map((lon) => [lon, lat(at(30, 60))] as const), side: south ? S : N };
      const west = at(-360, 360);
      const step = at(2, 40);
      const crossings = random() < 0.5 ? 2 : 4;
      const line = Array.from({ length: crossings }, (_, k) => {
        const lon = west + k * step;
        const ends = [[lon, lat(at(5, 25))], [lon + step / 4, lat(at(62, 85))]] as const;
        return k % 2 === 0 ? ends : [ends[1], ends[0]];
      }).flat();
      const before = project([oneYear(face('A', ring))]);
      const a = featureByIdAt(before, Y(1000), F('A'))!;
      if (checkSplittable(a, verticesAt(before, Y(1000)), lineOf(line)).status !== SPLIT_CHECK_STATUS.Splittable) {
        counts.refused += 1;
        continue;
      }
      counts.split += 1;
      expectSound(split(before, 'A', line), before, 'A');
    }
    expect(counts).toEqual({ split: 300, refused: 0 });
  }, 60_000);
});
