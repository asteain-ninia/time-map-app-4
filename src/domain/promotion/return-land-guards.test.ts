// B380, 仮決定61/62: 土地の書換えができない年は元の編集結果をそのまま返す。
import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { aggregate, fid, leafTile } from '../deletion/fixtures';
import { FEATURE_KIND, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { alignMultiPolygon } from '../geo/index';
import { quantizeCoordinate } from '../geometry/quantize';
import { asAnchorId, asRingId } from '../ids';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';
import { carveLandFromParents, returnLandToParents } from './return-land';
import { mergeAcrossSeam, netLonLatArea, subtractAcrossSeam, uniteAcrossSeam } from './subtract-across-seam';

type Entry = { readonly start: number; readonly feature: Feature; readonly vertices: readonly Vertex[]; readonly end?: number };
function history(id: string, entries: readonly Entry[]): FeatureHistory {
  return { featureId: fid(id), series: { entries: entries.map(e => createAnchorEntry(
    createAnchor(asAnchorId(`${id}-${e.start}`), createAnchorSnapshot([e.feature], createVertexStore(e.vertices))),
    timePointYear(e.start), e.end === undefined ? null : timePointYear(e.end),
  )) } };
}
function direct(id: string, west: number, width: number, broken = false) {
  const tile = leafTile(id, west, 0, width, 10, 'P');
  if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('not leaf');
  const feature = { ...tile.feature, directDomain: true as const };
  return { ...tile, feature: broken ? emptyHole(feature) : feature };
}
function emptyHole(f: Feature): LeafFeature {
  if (f.kind !== FEATURE_KIND.Leaf) throw new Error('not leaf');
  return withLeafShape(f, createShape([...f.shape.rings, createHoleRing(asRingId(`${f.id}-bad-hole`), [], f.shape.rings[0]!.id)]));
}
function material(opts: { second: boolean; carving?: boolean; badChild?: boolean; badDirect?: boolean; noBase?: boolean; noDirect?: boolean }) {
  const p = leafTile('P', 0, 0, 30, 10);
  const c = leafTile('C', 10, 0, 10, 10, 'P');
  const d1 = direct('D1', 0, opts.carving ? 20 : 10, opts.badDirect);
  const d2 = direct('D2', 21, 3);
  const x = leafTile('X', 26, 0, 4, 10, 'P');
  const withChild = (start: number) => history('C',[{ start, feature: opts.badChild ? emptyHole(c.feature) : c.feature, vertices: c.vertices }]);
  const parent = (childStart: number) => history('P', [
    ...(opts.noBase ? [] : [{start:0,end:100,feature:p.feature,vertices:p.vertices}]),
    ...(childStart === 200 ? [{start:100,end:200,feature:aggregate('P'),vertices:[]}] : []),
    {start:childStart,feature:aggregate('P'),vertices:[]},
  ]);
  const rest = [...(opts.noDirect ? [] : [history('D1',[{start:100,feature:d1.feature,vertices:d1.vertices}])]),
    ...(opts.second ? [history('D2',[{start:100,feature:d2.feature,vertices:d2.vertices}])] : []),
    history('X',[{start:100,feature:x.feature,vertices:x.vertices}])];
  return { before: [parent(100),withChild(100),...rest], after: [parent(200),withChild(200),...rest], p, c, d1 };
}
const land = (f: Feature, vs: readonly Vertex[]) => {
  if (f.kind !== FEATURE_KIND.Leaf) throw new Error('not leaf');
  const resolved=resolveLeafShape(f.shape,createVertexStore(vs));
  if(resolved===undefined)throw new Error('shape missing');
  return resolved;
};
/** `year` 年に記録がある末端地物の面積の合計（国の全域 30×10=300 と比べて、穴が残るかを見る）。 */
function leafAreaAt(histories: readonly FeatureHistory[], year: number): number {
  let total = 0;
  for (const h of histories) {
    const entry = h.series.entries.find((e, i) => e.start.year <= year
      && (h.series.entries[i + 1]?.start.year ?? Infinity) > year && (e.end?.year ?? Infinity) > year);
    const f = entry?.anchor.snapshot.features.find(x => x.id === h.featureId);
    if (entry !== undefined && f?.kind === FEATURE_KIND.Leaf) {
      total += netLonLatArea(alignMultiPolygon(land(f, [...entry.anchor.snapshot.vertices.byId.values()])));
    }
  }
  return total;
}

describe('B380: 直轄領を一つに決められない片',()=>{
  it('直轄領が二つなら返す側も引く側も無変更。直轄領一つなら書く対照',()=>{
    const two = material({second:true});
    expect(returnLandToParents(two.before,two.after,CAL)).toBe(two.after);
    // 150 年は C（10×10）の所が空いたまま（D1 100 + D2 30 + X 40 = 170 < 300）。
    expect(leafAreaAt(two.after,150)).toBe(170);
    const twoCarve=material({second:true,carving:true});
    expect(carveLandFromParents(twoCarve.after,twoCarve.before,CAL)).toBe(twoCarve.before);
    const one=material({second:false});
    expect(returnLandToParents(one.before,one.after,CAL)).not.toBe(one.after);
    const oneCarve=material({second:false,carving:true});
    expect(carveLandFromParents(oneCarve.after,oneCarve.before,CAL)).not.toBe(oneCarve.before);
  });
  it('基準の一枚の面が無く他の州が残るなら返さない',()=>{
    const input=material({second:false,noBase:true});
    expect(returnLandToParents(input.before,input.after,CAL)).toBe(input.after);
    expect(leafAreaAt(input.after,150)).toBe(140);
  });
  it('直轄領が無く他の州が残るなら、居なくなった州の土地だけの直轄領を足す。引く側は何もしない', () => {
    const input = material({ second: false, noDirect: true });
    const returned = returnLandToParents(input.before, input.after, CAL);
    expect(returned).toHaveLength(input.after.length + 1);
    // 150 年は X 40 と、C が居た所の 100。前から空いていた所（国の西の端と、C と X の間）は返さない。
    expect(leafAreaAt(returned, 150)).toBe(140);
    expect(leafAreaAt(returned, 250)).toBe(leafAreaAt(input.after, 250));
    expect(carveLandFromParents(input.after, input.before, CAL)).toBe(input.before);
  });
});

describe('B380: 直轄領もほかの州も無く、国の記録も無い年', () => {
  it('居なくなった州の土地だけの 1 枚の面を差し込み、前から空いていた所は返さない', () => {
    const { p, c } = material({ second: false });
    const histories = (parentStart: number): FeatureHistory[] => [
      history('P', [
        { start: 0, end: 100, feature: p.feature, vertices: p.vertices },
        { start: parentStart, feature: aggregate('P'), vertices: [] },
      ]),
      history('C', [{ start: parentStart, feature: c.feature, vertices: c.vertices }]),
    ];
    const returned = returnLandToParents(histories(100), histories(200), CAL);
    expect(returned.map((h) => String(h.featureId))).toEqual(['P', 'C']);
    expect(returned[0]!.series.entries.map((e) => [e.start.year, e.end?.year, e.anchor.snapshot.features[0]!.kind])).toEqual([
      [0, 100, FEATURE_KIND.Leaf],
      [100, 200, FEATURE_KIND.Leaf],
      [200, undefined, FEATURE_KIND.Aggregate],
    ]);
    expect(leafAreaAt(returned, 50)).toBe(300);
    expect(leafAreaAt(returned, 150)).toBe(100);
  });
  it('国を指す直轄領の記録だけが残っていれば、その土地も 1 枚の面に合わせ、直轄領のその年の記録は落とす', () => {
    const { p, c, d1 } = material({ second: false });
    const histories = (parentStart: number): FeatureHistory[] => [
      history('P', [
        { start: 0, end: 100, feature: p.feature, vertices: p.vertices },
        { start: parentStart, feature: aggregate('P'), vertices: [] },
      ]),
      history('C', [{ start: parentStart, feature: c.feature, vertices: c.vertices }]),
      history('D1', [{ start: 100, feature: d1.feature, vertices: d1.vertices }]),
    ];
    const returned = returnLandToParents(histories(100), histories(200), CAL);
    const domain = returned.find((h) => h.featureId === fid('D1'))!;
    expect(domain.series.entries.map((e) => e.start.year)).toEqual([200]);
    // 直轄領 100 と、州の居た所 100。残りの 100 は前から空いている。
    expect(leafAreaAt(returned, 150)).toBe(200);
  });
});

describe('B380: 国の外の州が居なくなる年', () => {
  /** 角 `corners` を目盛りへ丸めた、P の下の面。 */
  const polygon = (id: string, corners: readonly (readonly [number, number])[], parent?: string) => {
    const tile = leafTile(id, 0, 0, 1, 1, parent);
    return {
      feature: tile.feature,
      vertices: tile.vertices.map((v, i) => ({ ...v, coordinate: quantizeCoordinate({ lon: corners[i]![0], lat: corners[i]![1] }) })),
    };
  };
  it.each([['全域を埋める', 40], ['国の東を空けて残る', 20]])('残る州が%sとき、境の丸めでできる細片だけの直轄領を作らない', (_name, east) => {
    const outline = [[0, 0], [40, 0], [33, 37], [0, 40]] as const;
    const p = polygon('P', outline);
    const x = polygon('X', east === 40 ? outline : [[0, 0], [east, 0], [east, 30], [0, 40]], 'P');
    const on = (t: number): [number, number] => [40 - 7 * t, 37 * t];
    for (let i = 1; i <= 17; i += 1) {
      const [a, b] = [on(i / 29), on(i / 29 + 0.37)];
      const c = polygon('C', [a, [60, a[1]], [60, b[1]], b], 'P');
      const histories = (childStart: number): FeatureHistory[] => [
        history('P', [{ start: 0, feature: p.feature, vertices: p.vertices }, { start: 100, feature: aggregate('P'), vertices: [] }]),
        history('C', [{ start: childStart, feature: c.feature, vertices: c.vertices }]),
        history('X', [{ start: 100, feature: x.feature, vertices: x.vertices }]),
      ];
      const after = histories(200);
      expect(returnLandToParents(histories(100), after, CAL)).toBe(after);
    }
  });
});

describe('B380: 実集合演算が断る時の書換え停止（壊れた記録からの直接の探針）',()=>{
  // 空の穴リングは通常の編集中の形ではない。U06へ届いた場合の拒絶を実関数で確かめる。
  it('空の穴がある州の和が拒絶されるなら両方の道が何も書かない',()=>{
    const input=material({second:false,badChild:true});
    expect(uniteAcrossSeam([land(emptyHole(input.c.feature),input.c.vertices)],0)).toBeUndefined();
    expect(returnLandToParents(input.before,input.after,CAL)).toBe(input.after);
    expect(leafAreaAt(input.after,150)).toBe(140);
    const carving=material({second:false,badChild:true,carving:true});
    expect(carveLandFromParents(carving.after,carving.before,CAL)).toBe(carving.before);
  });
  it('州は正しくても、直轄領に空の穴があって足し合わせ・差分が断られたらその片を保つ',()=>{
    const input=material({second:false,badDirect:true});
    const c=land(input.c.feature,input.c.vertices);
    expect(uniteAcrossSeam([c],0)).toBeDefined();
    expect(mergeAcrossSeam(land(input.d1.feature,input.d1.vertices),c,land(input.p.feature,input.p.vertices),[]).kind).toBe('rejected');
    expect(returnLandToParents(input.before,input.after,CAL)).toBe(input.after);
    const carving=material({second:false,badDirect:true,carving:true});
    expect(subtractAcrossSeam(land(carving.d1.feature,carving.d1.vertices),land(carving.c.feature,carving.c.vertices),[]).kind).toBe('rejected');
    expect(carveLandFromParents(carving.after,carving.before,CAL)).toBe(carving.before);
  });
});

describe('B380: 経度 180 度の継ぎ目をまたぐ国', () => {
  // 国は 170 度から -170 度まで（幅 20 度・高さ 10 度）。直轄領が初めは全域を持ち、州 C の開始年を
  // 200 年から 100 年へ早めると、100〜200 年の直轄領から C の範囲を引く。
  const wrap = (t: ReturnType<typeof leafTile>) => ({
    ...t,
    vertices: t.vertices.map(v => ({
      ...v,
      coordinate: { lon: v.coordinate.lon > 180 ? v.coordinate.lon - 360 : v.coordinate.lon, lat: v.coordinate.lat },
    })),
  });
  function seamMaterial(childWest: number, childWidth: number) {
    const dd = wrap(direct('D1', 170, 20));
    const c = wrap(leafTile('C', childWest, 0, childWidth, 10, 'P'));
    const parent = (childStart: number) => history('P', [
      ...(childStart === 200 ? [{ start: 100, end: 200, feature: aggregate('P'), vertices: [] }] : []),
      { start: childStart, feature: aggregate('P'), vertices: [] },
    ]);
    const rest = [history('D1', [{ start: 100, feature: dd.feature, vertices: dd.vertices }])];
    return {
      before: [parent(200), history('C', [{ start: 200, feature: c.feature, vertices: c.vertices }]), ...rest],
      after: [parent(100), history('C', [{ start: 100, feature: c.feature, vertices: c.vertices }]), ...rest],
    };
  }
  /** 直轄領の記録（始まる年と、その年の面積）。 */
  function directDomainAreas(histories: readonly FeatureHistory[]): [number, number][] {
    const dd = histories.find(h => String(h.featureId) === 'D1');
    return (dd?.series.entries ?? []).map(e => {
      const f = e.anchor.snapshot.features[0]!;
      return [e.start.year, netLonLatArea(alignMultiPolygon(land(f, [...e.anchor.snapshot.vertices.byId.values()])))] as [number, number];
    });
  }

  it.each([[170, 175, 5], [175, 170, 15]])('直轄領が無い国で州（西の端 %s 度）が居なくなると、その土地が継ぎ目をまたいで直轄領になる', (goneWest, restWest, goneWidth) => {
    // 国の全域を、居なくなる州 C と残る州 X が分ける。
    const p = wrap(leafTile('P', 170, 0, 20, 10));
    const c = wrap(leafTile('C', goneWest === 170 ? 170 : 175, 0, goneWidth, 10, 'P'));
    const x = wrap(leafTile('X', restWest, 0, 20 - goneWidth, 10, 'P'));
    const histories = (childStart: number): FeatureHistory[] => [
      history('P', [{ start: 0, feature: p.feature, vertices: p.vertices }, { start: 100, feature: aggregate('P'), vertices: [] }]),
      history('C', [{ start: childStart, feature: c.feature, vertices: c.vertices }]),
      history('X', [{ start: 100, feature: x.feature, vertices: x.vertices }]),
    ];
    const out = returnLandToParents(histories(100), histories(200), CAL);
    const made = out.find((h) => !['P', 'C', 'X'].includes(String(h.featureId)))!;
    expect(made.series.entries.map((e) => [e.start.year, e.end?.year])).toEqual([[100, 200]]);
    const { features, vertices } = made.series.entries[0]!.anchor.snapshot;
    expect(netLonLatArea(alignMultiPolygon(land(features[0]!, [...vertices.byId.values()])))).toBe(goneWidth * 10);
  });

  it('州が継ぎ目をまたいで東の端まで占めると、直轄領は西の細い所だけ残る', () => {
    const m = seamMaterial(175, 15);
    const out = carveLandFromParents(m.before, m.after, CAL);
    expect(directDomainAreas(out)).toEqual([[100, 50], [200, 200]]);
  });

  it('州が継ぎ目をまたいで真ん中を占めると、直轄領は継ぎ目の両側の 2 片になる', () => {
    const m = seamMaterial(175, 10);
    const out = carveLandFromParents(m.before, m.after, CAL);
    expect(directDomainAreas(out)).toEqual([[100, 100], [200, 200]]);
    const dd = out.find(h => String(h.featureId) === 'D1')!;
    const f = dd.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(land(f, [...dd.series.entries[0]!.anchor.snapshot.vertices.byId.values()])).toHaveLength(2);
  });

  it('州が直轄領の全域を覆う年は、直轄領のその年の記録が落ちる', () => {
    const m = seamMaterial(170, 20);
    const out = carveLandFromParents(m.before, m.after, CAL);
    expect(directDomainAreas(out)).toEqual([[200, 200]]);
  });

  it('州が国の西の外からはみ出して継ぎ目にかかっても、国の分だけ引く', () => {
    const m = seamMaterial(165, 10);
    const out = carveLandFromParents(m.before, m.after, CAL);
    expect(directDomainAreas(out)).toEqual([[100, 150], [200, 200]]);
  });
});

describe('返す土地が年の途中で変わるとき、その年で直轄領の記録を分ける', () => {
  const rows = (id: string, tiles: readonly { start: number; west: number; width: number }[], parentId: string) =>
    history(id, tiles.map(({ start, west, width }) => ({ start, ...leafTile(id, west, 0, width, 10, parentId) })));
  const d = direct('D', 0, 10);
  const domain = history('D', [{ start: 100, feature: d.feature, vertices: d.vertices }]);
  const directDomainArea = (histories: readonly FeatureHistory[], year: number) =>
    leafAreaAt(histories.filter((h) => h.featureId === fid('D')), year);
  const whole = leafTile('P', 0, 0, 30, 10);
  const base = { start: 0, end: 100, feature: whole.feature, vertices: whole.vertices };
  const parentOf = (fromStart: boolean) => (fromStart
    ? [history('P', [base, { start: 100, feature: aggregate('P'), vertices: [] }])]
    : [history('P', [
        base,
        { start: 100, end: 200, feature: aggregate('P'), vertices: [] },
        { start: 200, feature: aggregate('P'), vertices: [] },
      ])]);

  it('居なくなった州の下の県の形が 150 年に変わっていれば、150 年で分かれる', () => {
    const x = rows('X', [{ start: 100, west: 26, width: 4 }], 'P');
    const state = (start: number) => history('S', [{ start, feature: aggregate('S', 'P'), vertices: [] }]);
    const before = [...parentOf(true), state(100), domain, x,
      rows('K', [{ start: 100, west: 10, width: 5 }, { start: 150, west: 10, width: 10 }], 'S')];
    const after = [...parentOf(false), state(200), domain, x, rows('K', [{ start: 200, west: 10, width: 10 }], 'S')];
    const out = returnLandToParents(before, after, CAL);
    expect([120, 170, 200].map((year) => directDomainArea(out, year))).toEqual([150, 200, 100]);
  });

  it('残る州の形が 150 年に変わっていれば、150 年で分かれる', () => {
    const x = rows('X', [{ start: 100, west: 20, width: 10 }, { start: 150, west: 15, width: 15 }], 'P');
    const before = [...parentOf(true), domain, x, rows('C', [{ start: 100, west: 10, width: 10 }], 'P')];
    const after = [...parentOf(false), domain, x, rows('C', [{ start: 200, west: 10, width: 10 }], 'P')];
    const out = returnLandToParents(before, after, CAL);
    expect([120, 170, 200].map((year) => directDomainArea(out, year))).toEqual([200, 150, 100]);
  });
});
