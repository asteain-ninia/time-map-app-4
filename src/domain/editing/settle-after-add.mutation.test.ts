// `settle-after-add.ts` の変異検査で検出されなかった箇所を固定する検査。追加した面が存在する年の
// 境目、形が変わる年の直轄領の割り方、直轄領の下へ追加した面の付け替え、解散年の直轄領の中へ
// 追加した面の所属、`parentLeftLeafWithChildren` が参照する年を確認する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  FEATURE_KIND,
  type Feature,
  type LeafFeature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { parentLeftLeafWithChildren, settleParentAfterAdd } from './settle-after-add';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const attrs = (id: string) => createBasicAttributes(id, 0, 9999);
const F = asFeatureId;

type Pt = readonly [id: string, lon: number, lat: number];
interface Rec {
  readonly start: number;
  readonly end?: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}
const verts = (points: readonly Pt[]): Vertex[] =>
  points.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)));
function leaf(
  id: string,
  points: readonly Pt[],
  opts: { readonly parent?: string; readonly directDomain?: boolean } = {},
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = verts(points);
  const feature = createLeafFeature(
    F(id),
    attrs(id),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    {
      ...(opts.parent === undefined ? {} : { parentId: F(opts.parent) }),
      ...(opts.directDomain === true ? { directDomain: true as const } : {}),
    },
  );
  return { feature, vertices };
}
function leafRings(
  id: string,
  rings: readonly Ring[],
  vertices: readonly Vertex[],
  opts: { readonly parent?: string; readonly directDomain?: boolean } = {},
): { feature: LeafFeature; vertices: readonly Vertex[] } {
  const feature = createLeafFeature(F(id), attrs(id), COLOR, createShape(rings), {
    ...(opts.parent === undefined ? {} : { parentId: F(opts.parent) }),
    ...(opts.directDomain === true ? { directDomain: true as const } : {}),
  });
  return { feature, vertices };
}
const agg = (id: string, parent?: string): Feature =>
  createAggregateFeature(F(id), attrs(id), COLOR, parent === undefined ? {} : { parentId: F(parent) });
const rec = (
  start: number,
  parts: readonly { readonly feature: Feature; readonly vertices: readonly Vertex[] }[],
  end?: number,
): Rec => ({
  start,
  features: parts.map((p) => p.feature),
  vertices: parts.flatMap((p) => p.vertices),
  ...(end === undefined ? {} : { end }),
});
const bare = (start: number, features: readonly Feature[], vertices: readonly Vertex[] = [], end?: number): Rec => ({
  start,
  features,
  vertices,
  ...(end === undefined ? {} : { end }),
});
const hist = (id: string, records: readonly Rec[]): FeatureHistory => ({
  featureId: F(id),
  series: {
    entries: records.map((r, i) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`${id}-${String(r.start)}-${String(i)}`),
          createAnchorSnapshot(r.features, createVertexStore(r.vertices)),
        ),
        Y(r.start),
        r.end === undefined ? null : Y(r.end),
      ),
    ),
  },
});
const project = (histories: readonly FeatureHistory[]): DomainProject => ({
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  histories,
  uiSettings: DEFAULT_UI_SETTINGS,
});

/** 国 P（集約地物）の下に州 H（左半分）と直轄領 D（右半分）。 */
const country = (): FeatureHistory[] => [
  hist('P', [bare(1000, [agg('P')])]),
  hist('H', [rec(1000, [leaf('H', [['h0', 0, 0], ['h1', 10, 0], ['h2', 10, 10], ['h3', 0, 10]], { parent: 'P' })])]),
  hist('D', [
    rec(1000, [
      leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }),
    ]),
  ]),
];
const childBox = (parent = 'P') =>
  leaf('C', [['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8]], { parent });

/** `year` 年に効いている地物 `id` の輪ごとの頂点座標（無ければ undefined）。 */
function shapeAt(root: DomainProject, id: string, year: number): string[] | undefined {
  const state = effectiveStateAt(root, Y(year), CAL);
  const f = state.features.find((x) => x.id === F(id));
  if (f === undefined || f.kind !== FEATURE_KIND.Leaf) return undefined;
  return f.shape.rings.map((ring) =>
    ring.vertexIds.map((vid) => {
      const v = getVertex(state.store, vid);
      return v === undefined ? `${String(vid)}:?` : `${String(vid)}:${String(v.coordinate.lon)},${String(v.coordinate.lat)}`;
    }).join(' '),
  );
}
const parentAt = (root: DomainProject, id: string, year: number): string | undefined => {
  const f = effectiveStateAt(root, Y(year), CAL).features.find((x) => x.id === F(id));
  return f?.parentId === undefined ? undefined : String(f.parentId);
};
const kindAt = (root: DomainProject, id: string, year: number): string | undefined =>
  effectiveStateAt(root, Y(year), CAL).features.find((x) => x.id === F(id))?.kind;
const startsOf = (root: DomainProject, id: string): number[] =>
  root.histories.find((h) => h.featureId === F(id))!.series.entries.map((e) => e.start.year);

describe('足した面が居る年だけ直轄領を削る', () => {
  it('居る年が 2 つの区間に分かれていても、どちらの区間でも削り、居ない年は元の形に戻る', () => {
    const root = project([
      ...country(),
      hist('C', [rec(1200, [childBox()], 1400), rec(1600, [childBox()], 1800)]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    const original = shapeAt(root, 'D', 1100);
    expect(shapeAt(settled, 'D', 1100)).toEqual(original);
    expect(shapeAt(settled, 'D', 1300)).not.toEqual(original);
    expect(shapeAt(settled, 'D', 1500)).toEqual(original);
    expect(shapeAt(settled, 'D', 1700)).not.toEqual(original);
    expect(shapeAt(settled, 'D', 1900)).toEqual(original);
  });
});

describe('直轄領の下へ足した面の付け替え', () => {
  it('付け替えるのは足した面の、直轄領を上位領域とする記録だけ', () => {
    const sibling = leaf('S', [['s0', 30, 0], ['s1', 35, 0], ['s2', 35, 5], ['s3', 30, 5]], { parent: 'D' });
    const root = project([
      ...country(),
      hist('Q', [bare(1000, [agg('Q')])]),
      hist('C', [
        rec(1200, [childBox('D'), sibling]),
        rec(1500, [leaf('C', [['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8]], { parent: 'Q' })]),
      ]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    const records = settled.histories
      .find((h) => h.featureId === F('C'))!
      .series.entries.map((e) =>
        e.anchor.snapshot.features.map((f) => `${String(f.id)}:${f.parentId === undefined ? '-' : String(f.parentId)}`),
      );
    expect(records).toEqual([['C:P', 'S:D'], ['C:Q']]);
  });
});

describe('足した面の形が変わる年で直轄領を割る', () => {
  it('角の頂点 id だけが同じ座標で付け替わる年でも割って、新しい id を引く', () => {
    const renamed = leaf('C', [['x0', 12, 2], ['x1', 18, 2], ['x2', 18, 8], ['x3', 12, 8]], { parent: 'P' });
    const root = project([...country(), hist('C', [rec(1200, [childBox()]), rec(1400, [renamed])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)?.join(' ')).toContain('x0:12,2');
    expect(shapeAt(settled, 'D', 1300)?.join(' ')).toContain('c0:12,2');
  });

  it('辺の途中に頂点が増える年でも割って、その頂点を直轄領も引く', () => {
    const withMid = leaf(
      'C',
      [['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8], ['cm', 12, 5]],
      { parent: 'P' },
    );
    const root = project([...country(), hist('C', [rec(1200, [childBox()]), rec(1400, [withMid])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)?.join(' ')).toContain('cm:12,5');
  });

  it('輪が増える年でも割る', () => {
    const two = leafRings(
      'C',
      [
        createTerritoryRing(asRingId('r-C'), ['c0', 'c1', 'c2', 'c3'].map(asVertexId)),
        createTerritoryRing(asRingId('r-C2'), ['e0', 'e1', 'e2', 'e3'].map(asVertexId)),
      ],
      verts([['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8], ['e0', 11, 1], ['e1', 11.5, 1], ['e2', 11.5, 1.5], ['e3', 11, 1.5]]),
      { parent: 'P' },
    );
    const root = project([...country(), hist('C', [rec(1200, [childBox()]), rec(1400, [two])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(settled, 'D', 1300));
  });

  it('2 つ目の輪だけが動く年でも割る', () => {
    const make = (eLon: number) =>
      leafRings(
        'C',
        [
          createTerritoryRing(asRingId('r-C'), ['c0', 'c1', 'c2', 'c3'].map(asVertexId)),
          createTerritoryRing(asRingId('r-C2'), ['e0', 'e1', 'e2', 'e3'].map(asVertexId)),
        ],
        verts([
          ['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8],
          ['e0', eLon, 1], ['e1', eLon + 0.5, 1], ['e2', eLon + 0.5, 1.5], ['e3', eLon, 1.5],
        ]),
        { parent: 'P' },
      );
    const root = project([...country(), hist('C', [rec(1200, [make(11)]), rec(1400, [make(19)])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(settled, 'D', 1300));
  });

  it('輪の種類が変わる年でも割る（土地が無くなれば直轄領は元の形に戻る）', () => {
    const territory = leafRings(
      'C',
      [createTerritoryRing(asRingId('r-C'), ['c0', 'c1', 'c2', 'c3'].map(asVertexId), asRingId('r-parent'))],
      verts([['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8]]),
      { parent: 'P' },
    );
    const hole = leafRings(
      'C',
      [createHoleRing(asRingId('r-C'), ['c0', 'c1', 'c2', 'c3'].map(asVertexId), asRingId('r-parent'))],
      verts([['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8]]),
      { parent: 'P' },
    );
    const root = project([...country(), hist('C', [rec(1200, [territory]), rec(1400, [hole])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1500)).toEqual(shapeAt(root, 'D', 1100));
  });

  it('一周する輪の内側の極が変わる年でも割る', () => {
    const circling = (side: typeof POLE_SIDE.North | typeof POLE_SIDE.South) =>
      leafRings(
        'C',
        [createTerritoryRing(asRingId('r-C'), ['c0', 'c1'].map(asVertexId), undefined, side)],
        verts([['c0', 0, 5], ['c1', 10, 5]]),
        { parent: 'P' },
      );
    const root = project([
      ...country(),
      hist('C', [rec(1200, [circling(POLE_SIDE.North)]), rec(1400, [circling(POLE_SIDE.South)])]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(settled, 'D', 1300));
  });

  it('形を持たない錨・体の欠けた錨は、形が変わる年として扱う', () => {
    const broken = childBox();
    const root = project([
      ...country(),
      hist('C', [
        rec(1200, [childBox()]),
        bare(1400, [broken.feature], []),
        bare(1600, [broken.feature], []),
        rec(1800, [childBox()]),
      ]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1300)).not.toEqual(shapeAt(root, 'D', 1100));
    expect(shapeAt(settled, 'D', 1500)).toEqual(shapeAt(root, 'D', 1100));
    expect(shapeAt(settled, 'D', 1700)).toEqual(shapeAt(root, 'D', 1100));
    expect(shapeAt(settled, 'D', 1900)).not.toEqual(shapeAt(root, 'D', 1100));
  });

  it('最初の錨に形が無くても、次の錨で形が現れる年を割る', () => {
    const root = project([...country(), hist('C', [bare(1200, []), rec(1400, [childBox()])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1400), CAL);
    expect(shapeAt(settled, 'D', 1300)).toEqual(shapeAt(root, 'D', 1100));
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(root, 'D', 1100));
  });

  it('足した面の錨にほかの地物が載っていても、足した面自身の形で比べる', () => {
    const other = leaf('S', [['s0', 30, 0], ['s1', 35, 0], ['s2', 35, 5], ['s3', 30, 5]]);
    const moved = leaf('C', [['c0', 13, 2], ['c1', 19, 2], ['c2', 19, 8], ['c3', 13, 8]], { parent: 'P' });
    const root = project([
      ...country(),
      hist('C', [rec(1200, [other, childBox()]), rec(1400, [other, moved])]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(settled, 'D', 1300));
  });
});

describe('直轄領の錨が集約地物の記録の年は触らない', () => {
  it('直轄領の系列に集約地物の記録が混ざっていても落ちない', () => {
    const root = project([
      hist('P', [bare(1000, [agg('P')])]),
      hist('H', [rec(1000, [leaf('H', [['h0', 0, 0], ['h1', 10, 0], ['h2', 10, 10], ['h3', 0, 10]], { parent: 'P' })])]),
      hist('D', [
        rec(1000, [
          leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }),
        ]),
        bare(1200, [agg('D', 'P')]),
      ]),
      hist('C', [rec(1200, [childBox()])]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(kindAt(settled, 'D', 1300)).toBe(FEATURE_KIND.Aggregate);
  });
});

describe('直轄領の錨にほかの地物が載っているとき', () => {
  it('ほかの地物の形は書き換えず、直轄領だけを削る', () => {
    const sibling = leaf('S', [['s0', 30, 0], ['s1', 35, 0], ['s2', 35, 5], ['s3', 30, 5]]);
    const root = project([
      hist('P', [bare(1000, [agg('P')])]),
      hist('H', [rec(1000, [leaf('H', [['h0', 0, 0], ['h1', 10, 0], ['h2', 10, 10], ['h3', 0, 10]], { parent: 'P' })])]),
      hist('D', [
        rec(1000, [
          leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }),
          sibling,
        ]),
      ]),
      hist('C', [rec(1200, [childBox()])]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1300)).not.toEqual(shapeAt(root, 'D', 1100));
    const snapshot = settled.histories
      .find((h) => h.featureId === F('D'))!
      .series.entries.flatMap((e) => e.anchor.snapshot.features)
      .filter((f) => f.id === F('S'));
    expect(snapshot.length).toBeGreaterThan(0);
    for (const f of snapshot) {
      expect(f.kind).toBe(FEATURE_KIND.Leaf);
      if (f.kind === FEATURE_KIND.Leaf) {
        expect(f.shape.rings.flatMap((r) => r.vertexIds.map(String))).toEqual(['s0', 's1', 's2', 's3']);
      }
    }
  });
});

describe('形が解けない足した面と、直轄領の錨の写し', () => {
  it('足した面の頂点の体が欠けていれば、直轄領には触らない', () => {
    const broken = childBox();
    const root = project([...country(), hist('C', [bare(1200, [broken.feature], broken.vertices.slice(1))])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1300)).toEqual(shapeAt(root, 'D', 1100));
  });

  it('直轄領の錨に集約地物の写しが載っていても落ちない', () => {
    const root = project([
      hist('P', [bare(1000, [agg('P')])]),
      hist('H', [rec(1000, [leaf('H', [['h0', 0, 0], ['h1', 10, 0], ['h2', 10, 10], ['h3', 0, 10]], { parent: 'P' })])]),
      hist('D', [
        rec(1000, [
          leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }),
        ]),
        bare(1100, [
          leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }).feature,
          agg('D', 'P'),
        ], verts([['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]])),
      ]),
      hist('C', [rec(1200, [childBox()])]),
    ]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(shapeAt(settled, 'D', 1300)).not.toEqual(shapeAt(root, 'D', 1050));
  });

  it('穴の親の輪が変わる年でも割る', () => {
    const make = (parentRing: string) =>
      leafRings(
        'C',
        [
          createTerritoryRing(asRingId('r-C'), ['c0', 'c1', 'c2', 'c3'].map(asVertexId), asRingId(parentRing === 'r-C' ? 'r-x' : 'r-y')),
          createTerritoryRing(asRingId('r-C2'), ['e0', 'e1', 'e2', 'e3'].map(asVertexId), asRingId(parentRing === 'r-C' ? 'r-x' : 'r-y')),
          createHoleRing(asRingId('r-hole'), ['g0', 'g1', 'g2', 'g3'].map(asVertexId), asRingId(parentRing)),
        ],
        verts([
          ['c0', 12, 2], ['c1', 18, 2], ['c2', 18, 8], ['c3', 12, 8],
          ['e0', 11, 1], ['e1', 11.8, 1], ['e2', 11.8, 1.8], ['e3', 11, 1.8],
          ['g0', 14, 4], ['g1', 16, 4], ['g2', 16, 6], ['g3', 14, 6],
        ]),
        { parent: 'P' },
      );
    const root = project([...country(), hist('C', [rec(1200, [make('r-C')]), rec(1400, [make('r-C2')])])]);
    const settled = settleParentAfterAdd(root, F('C'), Y(1200), CAL);
    expect(startsOf(settled, 'D')).toContain(1400);
    expect(shapeAt(settled, 'D', 1500)).not.toEqual(shapeAt(settled, 'D', 1300));
  });
});

describe('parentLeftLeafWithChildren の見る年', () => {
  it('上位領域が末端でも、子でない地物しか居なければ false', () => {
    const root = project([
      hist('P', [rec(1000, [leaf('P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])])]),
      hist('W', [rec(1000, [leaf('W', [['w0', 20, 0], ['w1', 30, 0], ['w2', 30, 10], ['w3', 20, 10]])])]),
    ]);
    expect(parentLeftLeafWithChildren(root, F('P'), CAL)).toBe(false);
  });

  it('後の年に末端へ戻る上位領域は、その年に子が居れば true', () => {
    const root = project([
      hist('P', [
        bare(1000, [agg('P')]),
        rec(1200, [leaf('P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])]),
      ]),
      hist('C', [rec(1000, [leaf('C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], { parent: 'P' })])]),
    ]);
    expect(parentLeftLeafWithChildren(root, F('P'), CAL)).toBe(true);
  });

  it('子の錨にほかの上位領域の地物が載っていても、子の始まる年を見る', () => {
    const root = project([
      hist('P', [rec(900, [leaf('P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])])]),
      hist('C', [
        rec(1000, [
          leaf('C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], { parent: 'P' }),
          leaf('W', [['w0', 20, 0], ['w1', 30, 0], ['w2', 30, 10], ['w3', 20, 10]], { parent: 'Q' }),
        ]),
      ]),
    ]);
    expect(parentLeftLeafWithChildren(root, F('P'), CAL)).toBe(true);
  });

  it('子の錨の地物が全部その上位領域を指すときも、子の始まる年を見る', () => {
    const root = project([
      hist('P', [rec(900, [leaf('P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])])]),
      hist('C', [
        rec(1000, [
          leaf('C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], { parent: 'P' }),
          leaf('W', [['w0', 20, 0], ['w1', 30, 0], ['w2', 30, 10], ['w3', 20, 10]], { parent: 'P' }),
        ]),
      ]),
    ]);
    expect(parentLeftLeafWithChildren(root, F('P'), CAL)).toBe(true);
  });
});

describe('解散の年の直轄領の中へ足した面', () => {
  /** P は 1000〜1700 年に居て、1900 年に戻る（returns のとき）。D は P の直轄領、X は D の中へ 1850 年に足す面。 */
  const dissolved = (returns: boolean): DomainProject =>
    project([
      hist('P', [bare(1000, [agg('P')], [], 1700), ...(returns ? [bare(1900, [agg('P')])] : [])]),
      hist('H', [rec(1000, [leaf('H', [['h0', 0, 0], ['h1', 10, 0], ['h2', 10, 10], ['h3', 0, 10]], { parent: 'P' })])]),
      hist('D', [
        rec(1000, [
          leaf('D', [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]], { parent: 'P', directDomain: true }),
        ]),
      ]),
      hist('X', [rec(1850, [leaf('X', [['x0', 13, 3], ['x1', 17, 3], ['x2', 17, 7], ['x3', 13, 7]], { parent: 'D' })])]),
    ]);

  it('国が戻る年からは、足した面は国の下位領域になり、直轄領は削られた形で戻る', () => {
    const settled = settleParentAfterAdd(dissolved(true), F('X'), Y(1850), CAL);
    expect(parentAt(settled, 'X', 1850)).toBe('D');
    expect(kindAt(settled, 'D', 1850)).toBe(FEATURE_KIND.Aggregate);
    expect(parentAt(settled, 'X', 1950)).toBe('P');
    expect(parentAt(settled, 'D', 1950)).toBe('P');
    expect(shapeAt(settled, 'D', 1950)?.join(' ')).toContain('x0:13,3');
  });

  it('国が戻らなければ、足した面は直轄領だった地物の下位領域のまま', () => {
    const settled = settleParentAfterAdd(dissolved(false), F('X'), Y(1850), CAL);
    expect(parentAt(settled, 'X', 1850)).toBe('D');
    expect(parentAt(settled, 'X', 1950)).toBe('D');
    expect(kindAt(settled, 'D', 1950)).toBe(FEATURE_KIND.Aggregate);
  });
});
