// Q46: Public callers must tolerate an unknown ring id and terminate even
// when a corrupt record contains a circular parent relation.
import { describe, expect, it } from 'vitest';
import { asRingId, asVertexId } from './ids';
import { createCoordinate } from './coordinate';
import { createVertex, createVertexStore } from './vertex';
import { createShape, createTerritoryRing, createHoleRing } from './ring';
import { ringDepth, validateAlternation, validateGeometry, RING_VIOLATION } from './ring-hierarchy';

const vertices = (prefix: string) => [0, 1, 2, 3].map(n => asVertexId(`${prefix}-${n}`));

describe('輪の照会と壊れた親の輪', () => {
  it('存在しない輪の深さを undefined として返す', () => {
    const known = asRingId('known');
    const unknown = asRingId('unknown');
    expect(ringDepth(createShape(), unknown)).toBeUndefined();
    const shape = createShape([createTerritoryRing(known, vertices('known'))]);
    expect(ringDepth(shape, unknown)).toBeUndefined();
    expect(ringDepth(shape, known)).toBe(0);
  });
  it('相互に親を指す領土と穴を輪として報告し、深さを返さない', () => {
    const territory = asRingId('territory');
    const hole = asRingId('hole');
    const shape = createShape([
      createTerritoryRing(territory, vertices('t'), hole),
      createHoleRing(hole, vertices('h'), territory),
    ]);
    const result = validateAlternation(shape);
    expect(result.valid).toBe(false);
    expect(result.violations.filter(v => v.kind === RING_VIOLATION.CyclicParent).map(v => v.ringId).sort())
      .toEqual([hole, territory].sort());
    expect(ringDepth(shape, territory)).toBeUndefined();
    expect(ringDepth(shape, hole)).toBeUndefined();
  });
});

it('体が欠けた穴の幾何判定は、未解決として飛ばす（欠落の指摘は読み込み検査の担当）', () => {
  const parent = asRingId('outer');
  const hole = asRingId('inner');
  const t = vertices('t'), h = vertices('h');
  const shape = createShape([createTerritoryRing(parent, t), createHoleRing(hole, h, parent)]);
  const coords = [[0, 0], [10, 0], [10, 10], [0, 10], [2, 2], [4, 2], [4, 4], [2, 4]];
  // One missing body, in a ring whose parent actually exists.
  const all = [...t, ...h].map((id, i) => createVertex(id, createCoordinate(coords[i]![0]!, coords[i]![1]!)));
  const incomplete = createVertexStore(all.filter(v => v.id !== h[2]));
  expect(validateGeometry(shape, incomplete).valid).toBe(true);
  // Contrast: all bodies available and contained, so containment succeeds.
  expect(validateGeometry(shape, createVertexStore(all)).valid).toBe(true);
});

it('互いの頂点を含まない十字の領土でも、辺の交差で重なりを知らせる', () => {
  const horizontal = asRingId('horizontal'), vertical = asRingId('vertical');
  const a = vertices('a'), b = vertices('b');
  const xy = [[-4,-1], [4,-1], [4,1], [-4,1], [-1,-4], [1,-4], [1,4], [-1,4]];
  const store = createVertexStore([...a,...b].map((id,i)=>createVertex(id,createCoordinate(xy[i]![0]!,xy[i]![1]!))));
  const shape = createShape([createTerritoryRing(horizontal,a),createTerritoryRing(vertical,b)]);
  for (const exhaustive of [false,true]) {
    const result = validateGeometry(shape,store,{exhaustive});
    expect(result.valid).toBe(false);
    expect(result.violations.map(v=>v.kind)).toContain(RING_VIOLATION.EnclavesOverlap);
  }
});

it('体の欠けた兄弟輪との重なり比較は飛ばし、解決できる別の兄弟の重なりは検出する', () => {
  const a = vertices('a'), b = vertices('b'), c = vertices('c');
  const ids = [asRingId('missing'), asRingId('horizontal'), asRingId('vertical')];
  const shape = createShape(ids.map((id,i)=>createTerritoryRing(id,[a,b,c][i]!)));
  const xy = [[20,20],[25,20],[25,25],[20,25],[-4,-1],[4,-1],[4,1],[-4,1],[-1,-4],[1,-4],[1,4],[-1,4]];
  const store = createVertexStore([...a,...b,...c].filter(id=>id!==a[2]).map(id => {
    const i=[...a,...b,...c].indexOf(id);
    return createVertex(id,createCoordinate(xy[i]![0]!,xy[i]![1]!));
  }));
  const result = validateGeometry(shape,store);
  expect(result.violations).toHaveLength(1);
  expect(result.violations[0]).toEqual({kind:RING_VIOLATION.EnclavesOverlap,ringId:ids[1],relatedRingId:ids[2]});
});
