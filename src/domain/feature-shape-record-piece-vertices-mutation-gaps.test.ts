import { describe, expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo } from './attributes';
import {
  commonOptionalOf,
  createAggregateFeature,
  createLeafFeature,
  isDrawableLineVertexCount,
  newFeatureOptional,
  withDirectDomainColorByUser,
  withDirectDomainNamedByUser,
  withoutDirectDomainMark,
  type LeafFeature,
  type OptionalCommonFields,
} from './feature';
import { asFeatureId, asRingId, asVertexId, type VertexId } from './ids';
import { buildRemap, pieceCoordKey } from './piece-vertices';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from './ring';
import { sameRecordedShape } from './shape-record';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from './vertex';

const attrs = createBasicAttributes('X', 0, 100);
const color = createColorInfo(true, '#1', '#2', '#3');

function leaf(optional: OptionalCommonFields = {}, rings: readonly Ring[] = []): LeafFeature {
  return createLeafFeature(asFeatureId('f'), attrs, color, createShape(rings), optional);
}

describe('線として描ける頂点数', () => {
  it('2 頂点ちょうどで描ける', () => {
    expect(isDrawableLineVertexCount(0)).toBe(false);
    expect(isDrawableLineVertexCount(1)).toBe(false);
    expect(isDrawableLineVertexCount(2)).toBe(true);
    expect(isDrawableLineVertexCount(3)).toBe(true);
  });
});

describe('直轄領の印と名前・色の印の組み合わせ', () => {
  it('直轄領の印が無い記録には名前・色の印だけでは立たない', () => {
    const namedOnly = leaf({ directDomainNamedByUser: true });
    expect('directDomainNamedByUser' in namedOnly).toBe(false);
    const coloredOnly = leaf({ directDomainColorByUser: true });
    expect('directDomainColorByUser' in coloredOnly).toBe(false);
  });

  it('直轄領の印だけでは名前・色の印は立たず、両方そろえば立つ', () => {
    const plain = leaf({ directDomain: true });
    expect('directDomainNamedByUser' in plain).toBe(false);
    expect('directDomainColorByUser' in plain).toBe(false);
    const both = leaf({
      directDomain: true,
      directDomainNamedByUser: true,
      directDomainColorByUser: true,
    });
    expect(both.directDomainNamedByUser).toBe(true);
    expect(both.directDomainColorByUser).toBe(true);
  });

  it('commonOptionalOf は直轄領の印の有無をそのまま運ぶ', () => {
    expect(commonOptionalOf(leaf())).toEqual({});
    expect(commonOptionalOf(leaf({ directDomain: true }))).toEqual({ directDomain: true });
  });

  it('withoutDirectDomainMark は印を全部外し、印の無い地物はそのまま返す', () => {
    const marked = leaf({
      directDomain: true,
      directDomainNamedByUser: true,
      directDomainColorByUser: true,
    });
    const released = withoutDirectDomainMark(marked);
    expect('directDomain' in released).toBe(false);
    expect('directDomainNamedByUser' in released).toBe(false);
    expect('directDomainColorByUser' in released).toBe(false);
    const plain = leaf();
    expect(withoutDirectDomainMark(plain)).toBe(plain);
  });

  it('名前・色の印は直轄領の末端でだけ立て外しでき、同じ状態ならそのまま返す', () => {
    const direct = leaf({ directDomain: true });
    const named = withDirectDomainNamedByUser(direct, true);
    expect(named.directDomainNamedByUser).toBe(true);
    expect(withDirectDomainNamedByUser(named, true)).toBe(named);
    const unnamed = withDirectDomainNamedByUser(named, false);
    expect('directDomainNamedByUser' in unnamed).toBe(false);
    expect(withDirectDomainNamedByUser(unnamed, false)).toBe(unnamed);

    const colored = withDirectDomainColorByUser(direct, true);
    expect(colored.directDomainColorByUser).toBe(true);
    expect('directDomainColorByUser' in withDirectDomainColorByUser(colored, false)).toBe(false);

    const plain = leaf();
    expect(withDirectDomainNamedByUser(plain, true)).toBe(plain);
    expect(withDirectDomainColorByUser(plain, true)).toBe(plain);
  });
});

describe('newFeatureOptional', () => {
  it('上位領域と種別ラベルの有無の 4 通りをそのまま詰める', () => {
    const parentId = asFeatureId('p');
    expect(newFeatureOptional(undefined, undefined)).toEqual({});
    expect(newFeatureOptional(parentId, undefined)).toEqual({ parentId });
    expect(newFeatureOptional(undefined, '州')).toEqual({ kindLabel: '州' });
    expect(newFeatureOptional(parentId, '州')).toEqual({ kindLabel: '州', parentId });
  });
});

describe('集約への作り直しで落とす欄と残す欄', () => {
  it('直轄領の印は落とし、種別・上位領域・作業メモ・参照名は残す', () => {
    const agg = createAggregateFeature(asFeatureId('a'), attrs, color, [asFeatureId('c')], {
      directDomain: true,
      directDomainNamedByUser: true,
      directDomainColorByUser: true,
      kindLabel: '州',
      parentId: asFeatureId('p'),
      detailDocument: 'メモ',
      referenceName: '資料',
    });
    expect('directDomain' in agg).toBe(false);
    expect('directDomainNamedByUser' in agg).toBe(false);
    expect('directDomainColorByUser' in agg).toBe(false);
    expect(agg.kindLabel).toBe('州');
    expect(agg.parentId).toBe(asFeatureId('p'));
    expect(agg.detailDocument).toBe('メモ');
    expect(agg.referenceName).toBe('資料');
  });
});

describe('sameRecordedShape', () => {
  const v1 = asVertexId('v1');
  const v2 = asVertexId('v2');
  const store = (vertices: readonly Vertex[]): VertexStore => createVertexStore(vertices);
  const bothStores = store([
    createVertex(v1, { lon: 0, lat: 0 }),
    createVertex(v2, { lon: 0, lat: 0 }),
  ]);
  const territory = (id: string, vertexIds: readonly VertexId[], parent?: string): Ring =>
    createTerritoryRing(asRingId(id), vertexIds, parent === undefined ? undefined : asRingId(parent));

  it('別の配列でも輪の種類・id・入れ子・頂点が全部同じなら同じ形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1])]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(true);
  });

  it('輪の数が違えば、片方の輪がもう片方の先頭と一致していても違う形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1]), territory('s', [v1])]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(false);
  });

  it('輪の種類だけが違えば違う形', () => {
    const a = leaf({}, [territory('r', [v1], 'outer')]);
    const b = leaf({}, [createHoleRing(asRingId('r'), [v1], asRingId('outer'))]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(false);
  });

  it('輪の id だけが違えば違う形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('s', [v1])]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(false);
  });

  it('輪の入れ子だけが違えば違う形', () => {
    const a = leaf({}, [territory('r', [v1], 'outer')]);
    const b = leaf({}, [territory('r', [v1], 'other')]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(false);
  });

  it('輪の頂点だけが違えば、座標が同じでも違う形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v2])]);
    expect(sameRecordedShape(a, bothStores, b, bothStores)).toBe(false);
  });

  it('頂点の体が両方の表に無いときは、座標まで求めるかどうかで答えが変わる', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1])]);
    const empty = store([]);
    expect(sameRecordedShape(a, empty, b, empty)).toBe(true);
    expect(sameRecordedShape(a, empty, b, empty, true)).toBe(false);
  });

  it('同じ頂点の体が両方の表にあれば、座標まで求めても同じ形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1])]);
    expect(sameRecordedShape(a, bothStores, b, bothStores, true)).toBe(true);
  });

  it('頂点の体が片方の表にだけあれば違う形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1])]);
    const empty = store([]);
    expect(sameRecordedShape(a, bothStores, b, empty)).toBe(false);
    expect(sameRecordedShape(a, empty, b, bothStores)).toBe(false);
  });

  it('別の体でも座標が同じなら同じ形、座標が違えば違う形', () => {
    const a = leaf({}, [territory('r', [v1])]);
    const b = leaf({}, [territory('r', [v1])]);
    const sameCoord = store([createVertex(v1, { lon: 0, lat: 0 })]);
    const otherCoord = store([createVertex(v1, { lon: 1, lat: 0 })]);
    expect(sameRecordedShape(a, bothStores, b, sameCoord)).toBe(true);
    expect(sameRecordedShape(a, bothStores, b, otherCoord)).toBe(false);
  });
});

describe('buildRemap', () => {
  it('体の無い古い id は飛ばし、残った頂点だけを新しい id へ対応させる', () => {
    const old1 = asVertexId('old1');
    const old2 = asVertexId('old2');
    const missing = asVertexId('missing');
    const originalStore = new Map<VertexId, Vertex>([
      [old1, createVertex(old1, { lon: 0, lat: 0 })],
      [old2, createVertex(old2, { lon: 1, lat: 0 })],
    ]);
    const byCoord = new Map<string, VertexId>([
      [pieceCoordKey({ lon: 0, lat: 0 }), asVertexId('new1')],
      [pieceCoordKey({ lon: 1, lat: 0 }), old2],
    ]);
    const remap = buildRemap(originalStore, [missing, old1, old2], [byCoord]);
    expect([...remap.entries()]).toEqual([[old1, asVertexId('new1')]]);
  });
});
