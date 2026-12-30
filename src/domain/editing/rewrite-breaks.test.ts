// 形を変えない頂点の書き換えの後の検査で使う、絞り込みの部品（`rewrite-breaks.ts`）。検査そのもの（より古い年に
// 重なり・T 字ができる書き換えを拒否する）は `shape-neutral-vertex.test.ts` と `src/ui/b368-routes-now.test.tsx` で
// 確認する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { insertedRun, newBreakWithin, REWRITE_BREAK, sameOutline, snapshotNearRegion } from './rewrite-breaks';
import { LEFTOVER, insertCollinearVertex } from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
const ids = (text: string): VertexId[] => text.split(' ').map(asVertexId);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, ring: readonly VertexId[], name = id): Feature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(name, 0, 9999), COLOR, createShape([createTerritoryRing(asRingId(`r-${id}`), ring)]));

describe('snapshotNearRegion — 海岸より極側の土地を候補から落とさない', () => {
  it.each(['north', 'south'] as const)('%s 側の一周の輪は、海岸の頂点表から離れた緯度にも土地を持つ', (pole) => {
    const sign = pole === 'north' ? 1 : -1;
    const shore = v('shore', 0, 40 * sign);
    const cap = createLeafFeature(asFeatureId('cap'), createBasicAttributes('極側', 0, 9999), COLOR,
      createShape([createTerritoryRing(asRingId('coast'), [shore.id], undefined, pole)]));
    const region = { minLon: 10, maxLon: 11, minLat: 75 * sign - 1, maxLat: 75 * sign + 1 };
    expect(snapshotNearRegion(createAnchorSnapshot([cap], createVertexStore([shore])), region)).toBe(true);
    const coast = [shore, v('x', 4, 40 * sign), v('y', 2, 42 * sign)];
    const island = leaf('island', coast.map((c) => c.id));
    expect(snapshotNearRegion(createAnchorSnapshot([island], createVertexStore(coast)), region)).toBe(false);
  });

  it('頂点が一つもない世界全体の外周も候補に残る', () => {
    const whole = createLeafFeature(asFeatureId('world'), createBasicAttributes('世界', 0, 9999), COLOR,
      createShape([createTerritoryRing(asRingId('all'), [], undefined, 'north')]));
    expect(snapshotNearRegion(createAnchorSnapshot([whole], createVertexStore()),
      { minLon: 10, maxLon: 11, minLat: -76, maxLat: -74 })).toBe(true);
  });
});

describe('insertedRun — 輪に出入りした一続きの頂点', () => {
  it('両隣と一緒に返す。輪の終わりに入った頂点の隣は、輪の始まり', () => {
    expect(insertedRun(ids('a b x y c'), ids('a b c'))).toEqual(ids('b x y c'));
    expect(insertedRun(ids('a b c x'), ids('a b c'))).toEqual(ids('c x a'));
    expect(insertedRun(ids('x a b c'), ids('a b c'))).toEqual(ids('c x a'));
  });
  it('同じ輪なら空、一続きでない違いや頂点の入れ替わりは undefined', () => {
    expect(insertedRun(ids('a b c'), ids('a b c'))).toEqual([]);
    expect(insertedRun(ids('a x b y c'), ids('a b c'))).toBeUndefined();
    expect(insertedRun(ids('a b d'), ids('a b c'))).toBeUndefined();
    expect(insertedRun(ids('a x d c'), ids('a b c'))).toBeUndefined();
  });
});

describe('sameOutline — 形が少しも変わらない面情報', () => {
  const store = createVertexStore([
    v('a', 0, 0), v('b', 10, 0), v('c', 13, 7), v('d', 0, 7), v('on', 5, 0), v('off', 5, 1e-7), v('bent', 10.8571429, 2),
  ]);
  const base = leaf('A', ids('a b c d'));
  it.each([
    [0.1, 0.35, 0.2],
    [177.1, -177.65, 179.2],
  ])('保存格子の斜めの辺に頂点を足す・戻す (%s)', (a, b, m) => {
    const vertices = createVertexStore([v('a', a, 0), v('b', b, 10), v('c', b, 15), v('d', a, 15),
      v('on', m, 4), v('off', m, 4.0000001)]);
    const split = leaf('A', ids('a on b c d'));
    expect(sameOutline(base, vertices, split, vertices)).toBe(true);
    expect(sameOutline(split, vertices, base, vertices)).toBe(true);
    expect(sameOutline(base, vertices, leaf('A', ids('a off b c d')), vertices)).toBe(false);
  });
  it('分割の隣では記録の座標が不変の追加だけ。通常の比較は除去を許し、既存頂点の移動を比べない', () => {
    const split = leaf('A', ids('a on b c d'));
    const moved = createVertexStore([...store.byId.values()].map((point) =>
      point.id === asVertexId('a') ? v('a', -1, 0) : point,
    ));
    expect(sameOutline(base, store, split, store, 'strictAddition')).toBe(true);
    expect(sameOutline(split, store, base, store, 'strictAddition')).toBe(false);
    expect(sameOutline(base, store, base, store, 'strictAddition')).toBe(false);
    expect(sameOutline(base, store, split, moved, 'strictAddition')).toBe(false);
    expect(sameOutline(base, store, split, moved)).toBe(true);
    expect(sameOutline(base, store, base, moved)).toBe(true);
  });
  it('格子外の古い頂点は従来どおり、丸めた直線だけでは同じ形としない', () => {
    const extra = createVertexStore([...store.byId.values(), v('legacy', 5.00000001, 0), v('bend', 5, 0.00000001)]);
    expect(sameOutline(base, extra, leaf('A', ids('a legacy b c d')), extra)).toBe(true);
    expect(sameOutline(base, extra, leaf('A', ids('a bend b c d')), extra)).toBe(false);
  });
  it('元の頂点が不変なら、格子外の水平な継ぎ目でも形を保つ', () => {
    const edges = createVertexStore([v('a', 177.00000001, 0), v('b', -178.00000001, 0),
      v('c', -178, 10), v('d', 177, 10), v('on', 179, 0)]);
    const split = leaf('A', ids('a on b c d'));
    expect(sameOutline(base, edges, split, edges, 'strictAddition')).toBe(true);
    expect(sameOutline(base, edges, split, edges)).toBe(true);
    expect(sameOutline(split, edges, base, edges)).toBe(true);
  });
  it('古い斜辺で丸めによって折れる頂点の追加・除去は形を保たない', () => {
    const edges = createVertexStore([v('a', -0.001953125, 0), v('b', 0.0078125, 10),
      v('c', 1, 10), v('d', 1, 0), v('on', 0, 2)]);
    const split = leaf('A', ids('a on b c d'));
    expect(sameOutline(base, edges, split, edges, 'strictAddition')).toBe(false);
    expect(sameOutline(base, edges, split, edges)).toBe(false);
    expect(sameOutline(split, edges, base, edges)).toBe(false);
  });
  it('名前だけの違いと、辺の線にちょうど乗る頂点の出入りは同じ形', () => {
    expect(sameOutline(base, store, leaf('A', ids('a b c d'), '改名'), store)).toBe(true);
    expect(sameOutline(base, store, leaf('A', ids('a on b c d')), store)).toBe(true);
    expect(sameOutline(leaf('A', ids('a on b c d')), store, base, store)).toBe(true);
  });
  it('線から目盛り 1 つでも外れた頂点・斜めの辺の丸めた頂点・角の出入りは違う形', () => {
    expect(sameOutline(base, store, leaf('A', ids('a off b c d')), store)).toBe(false);
    expect(sameOutline(base, store, leaf('A', ids('a b bent c d')), store)).toBe(false);
    expect(sameOutline(base, store, leaf('A', ids('a b c')), store)).toBe(false);
  });
});

describe('速さ — 頂点の多い境に頂点を 1 つ入れる', () => {
  it('4,000 角の境を共有する 2 つの面情報（歴史の錨 10 本ずつ）でも 700 ミリ秒以内（全部の辺を調べると 1.2 秒以上かかった）', () => {
    const N = 4000;
    const years = [0, 300, 600, 900, 1200, 1500, 2500, 3000, 3500, 4000];
    const border = Array.from({ length: N + 1 }, (_, i) =>
      v(`b${String(i)}`, 10 + (i === 0 || i === N ? 0 : Math.round(Math.sin(i) * 1e6) / 1e7), Math.round(((i * 40) / N) * 1e7) / 1e7),
    );
    const history = (id: string, outer: readonly Vertex[], reversed: boolean): FeatureHistory => {
      const line = reversed ? [...border].reverse() : border;
      return {
        featureId: asFeatureId(id),
        series: {
          entries: years.map((y, k) => {
            const ring = [...outer, ...line].map((x) => x.id);
            const snap = createAnchorSnapshot([leaf(id, ring, `${id}${String(y)}`)], createVertexStore([...outer, ...border]));
            const end = years[k + 1];
            return createAnchorEntry(createAnchor(asAnchorId(`${id}-${String(y)}`), snap), timePointYear(y), end === undefined ? null : timePointYear(end));
          }),
        },
      };
    };
    const [p, q] = [border[N / 2]!, border[N / 2 + 1]!];
    const middle = v('m', (p.coordinate.lon + q.coordinate.lon) / 2, (p.coordinate.lat + q.coordinate.lat) / 2);
    // 実行機が混むと 1 回の値は大きくぶれるので、3 回のうち最も速い値で比べる。控えが効かないように、記録は毎回作る。
    const times = [1, 2, 3].map(() => {
      const histories = [
        history('A', [v('a1', 0, 40), v('a0', 0, 0)], false),
        history('B', [v('c0', 20, 0), v('c1', 20, 40)], true),
      ];
      const start = performance.now();
      const out = insertCollinearVertex(histories, { a: new Set([p.id]), b: new Set([q.id]) }, [middle], timePointYear(2000), CAL);
      const ms = performance.now() - start;
      expect([out.applied, out.leftover]).toEqual([true, LEFTOVER.None]);
      expect(out.histories.every((h) => h.series.entries.every((e) => e.anchor.snapshot.vertices.byId.has(middle.id)))).toBe(true);
      return ms;
    });
    expect(Math.min(...times)).toBeLessThan(700);
  });
});


// B368: 重なりの検査は、存在しない直轄領の古い体で存在する面の体を上書きしない。Aの曲がる辺がNに
// 重なる形。Dは0〜1000年に上位領域Pが存在しないため存在せず、Nを上書きしてはならない。
it('B368 — 前の年の重なりは存在する地物の断面で検査する', () => {
  const year = timePointYear;
  const make = (id: string, f: Feature, vertices: readonly Vertex[], start=0, end:number|null=null): FeatureHistory => ({
    featureId: asFeatureId(id),
    series: { entries: [createAnchorEntry(createAnchor(asAnchorId(`hist-${id}`), createAnchorSnapshot([f], createVertexStore(vertices))), year(start), end===null?null:year(end))] },
  });
  const av=[v('a0',0,0),v('a1',10,0),v('a2',10,10),v('a3',0,10)];
  const a=make('A',leaf('A',ids('a0 a1 a2 a3')),av);
  const changed=make('A',leaf('A',ids('a0 a1 m a2 a3')),[...av,v('m',12,5)]);
  const n=make('N',leaf('N',ids('n0 n1 n2 n3')),[v('n0',10.5,4),v('n1',14,4),v('n2',14,6),v('n3',10.5,6)],0,1000);
  const d=make('D',createLeafFeature(asFeatureId('D'),createBasicAttributes('D',0,9999),COLOR,createShape([createTerritoryRing(asRingId('r-D'),ids('n0 d1 d2 n3'))]),{parentId:asFeatureId('P'),directDomain:true}),[v('n0',13,4),v('d1',16,4),v('d2',16,6),v('n3',13,6)]);
  const p=make('P',createAggregateFeature(asFeatureId('P'),createBasicAttributes('P',0,9999),COLOR),[],2000);
  const histories=[a,n,d,p];
  expect(checkConsistency({settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories, uiSettings: DEFAULT_UI_SETTINGS},CAL).inconsistencies).toEqual([]);
  const scope={spans:[{start:year(0),end:year(1000),bent:true}],changed:new Set([asFeatureId('A')]),region:undefined};
  expect(newBreakWithin([a,n],[changed,n],scope,CAL)).toBe(REWRITE_BREAK.Overlap);
  expect(newBreakWithin(histories,[changed,n,d,p],scope,CAL)).toBe(REWRITE_BREAK.Overlap);
  expect(newBreakWithin([a,d,p,n],[changed,d,p,n],scope,CAL)).toBe(REWRITE_BREAK.Overlap);
});
