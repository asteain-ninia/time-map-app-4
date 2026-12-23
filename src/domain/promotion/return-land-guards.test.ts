// B380, 仮決定61/62: 土地の書換えができない年は元の編集結果をそのまま返す。
import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { aggregate, fid, leafTile } from '../deletion/fixtures';
import { FEATURE_KIND, withLeafShape, type Feature } from '../feature';
import { asAnchorId, asRingId } from '../ids';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';
import { carveLandFromParents, returnLandToParents } from './return-land';
import { mergeAcrossSeam, subtractAcrossSeam, uniteAcrossSeam } from './subtract-across-seam';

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
function emptyHole(f: Feature): Feature {
  if (f.kind !== FEATURE_KIND.Leaf) throw new Error('not leaf');
  return withLeafShape(f, createShape([...f.shape.rings, createHoleRing(asRingId(`${f.id}-bad-hole`), [], f.shape.rings[0]!.id)]));
}
function material(opts: { second: boolean; carving?: boolean; badChild?: boolean; badDirect?: boolean; noBase?: boolean; noDirect?: boolean }) {
  const p = leafTile('P', 0, 0, 30, 10);
  const c = leafTile('C', 10, 0, 10, 10, 'P');
  const d1 = direct('D1', 0, opts.carving ? 20 : 10, opts.badDirect);
  const d2 = direct('D2', 21, 3);
  const x = leafTile('X', 26, 0, 4, 10, 'P');
  const others = [...(opts.noDirect ? [] : ['D1']), ...(opts.second ? ['D2'] : []), 'X'];
  const withChild = (start: number) => history('C',[{ start, feature: opts.badChild ? emptyHole(c.feature) : c.feature, vertices: c.vertices }]);
  const parent = (childStart: number) => history('P', [
    ...(opts.noBase ? [] : [{start:0,end:100,feature:p.feature,vertices:p.vertices}]),
    ...(childStart === 200 ? [{start:100,end:200,feature:aggregate('P',others),vertices:[]}] : []),
    {start:childStart,feature:aggregate('P',[...others,'C']),vertices:[]},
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

describe('B380: 直轄領を一つに決められない片',()=>{
  it('直轄領が二つなら返す側も引く側も無変更。直轄領一つなら書く対照',()=>{
    const two = material({second:true});
    expect(returnLandToParents(two.before,two.after,CAL)).toBe(two.after);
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
  });
  it('直轄領が無く他の州が残るなら、基準の面があっても返さず引かない', () => {
    const input = material({ second: false, noDirect: true });
    expect(returnLandToParents(input.before, input.after, CAL)).toBe(input.after);
    expect(carveLandFromParents(input.after, input.before, CAL)).toBe(input.before);
  });
});

describe('B380: 実集合演算が断る時の書換え停止（壊れた記録からの直接の探針）',()=>{
  // 空の穴リングは通常の編集中の形ではない。U06へ届いた場合の拒絶を実関数で確かめる。
  it('空の穴がある州の和が拒絶されるなら両方の道が何も書かない',()=>{
    const input=material({second:false,badChild:true});
    expect(uniteAcrossSeam([land(emptyHole(input.c.feature),input.c.vertices)],0)).toBeUndefined();
    expect(returnLandToParents(input.before,input.after,CAL)).toBe(input.after);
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
