// B190: 子を持つ末端を集約地物 ＋ 直轄領に作り替えるとき、親（末端）の錨を割る年は「下位領域の居る・居ないが
// 変わる年」だけ。子の錨が後の年で割れていても（吸着先と一緒に動く B154、名前の変更）、親の時間軸に利用者が
// 置いていない錨を増やさない。直轄領の区間は、子の形が変わる年でも割る（動いて広がった子と重ならない）。
//
// 読み込みの修復（`persistence/repair.ts`）と追加の確定の後始末（`editing/settle-after-add.ts`）が同じ 1 本を
// 使うので、ここで関数を直接呼んで両方を押さえる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { FEATURE_KIND, createAggregateFeature, createLeafFeature, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { alignMultiPolygon } from '../geo/index';
import { buildForest } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../persistence/index';
import { detectUnsharedSeamInconsistencies } from '../persistence/consistency';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { effectiveStateAt, materializeDirectDomainOverTime } from './materialize-over-time';
import { netLonLatArea } from './subtract-across-seam';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number): TimePoint => timePointYear(y);
const P = asFeatureId('P');

type Corner = readonly [id: string, lon: number, lat: number];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 頂点 id を指定した面。 */
function face(id: string, name: string, corners: readonly Corner[], parent?: FeatureId): Face {
  const vertices = corners.map(([vid, lon, lat]) => createVertex(asVertexId(vid), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

interface Entry {
  readonly year: number;
  readonly end?: number;
  readonly face: Face;
}

function history(owner: string, entries: readonly Entry[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: [e.face.feature],
            vertices: createVertexStore(e.face.vertices),
          }),
          Y(e.year),
          e.end === undefined ? null : Y(e.end),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 親 P: 1000 年から終わりなく (0,0)-(40,40) の 1600。 */
const parentP = (): Face =>
  face('P', 'P', [
    ['p0', 0, 0],
    ['p1', 40, 0],
    ['p2', 40, 40],
    ['p3', 0, 40],
  ]);

/** 子 C: 南西の角 l1 が (20,20) の 10×10（100）。 */
const childAt = (sw: readonly [number, number], name = 'C'): Face =>
  face('C', name, [['l1', sw[0], sw[1]], ['c1', 30, 20], ['c2', 30, 30], ['c3', 20, 30]], P);

const at = (root: DomainProject, year: number): readonly Feature[] => effectiveStateAt(root, Y(year), calendar).features;

/** 1000 年までに終わる錨（{@link withExistingDirectDomain} の 100〜200 年の記録）は数えない。 */
const from1000 = (root: DomainProject, id: FeatureId) =>
  root.histories
    .find((h) => h.featureId === id)!
    .series.entries.filter((e) => e.end === null || e.end.year > 1000);

const startsOf = (root: DomainProject, id: FeatureId): readonly number[] => from1000(root, id).map((e) => e.start.year);

const endsOf = (root: DomainProject, id: FeatureId): readonly (number | null)[] =>
  from1000(root, id).map((e) => e.end?.year ?? null);

const kindAt = (root: DomainProject, id: FeatureId, year: number) => at(root, year).find((f) => f.id === id)?.kind;

const childrenOfAt = (root: DomainProject, parent: FeatureId, year: number): readonly string[] =>
  at(root, year)
    .filter((f) => f.parentId === parent)
    .map((f) => f.attributes.name)
    .sort();

function directDomainIds(root: DomainProject): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) out.add(f.id);
    }
  }
  return out;
}

function areaAt(root: DomainProject, id: FeatureId, year: number): number {
  const state = effectiveStateAt(root, Y(year), calendar);
  const r = resolveFeatureArea(buildForest(state.features), state.store, id);
  if (r.status !== 'ok') throw new Error(`形が解けない: ${String(id)}`);
  return netLonLatArea(alignMultiPolygon(r.area));
}

const loadIssues = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** 保存して読み直したものを読み込みの検査に掛ける。 */
function reloadIssues(root: DomainProject): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return loadIssues(manifestToProject(parsed.manifest));
}

/**
 * 共有頂点でつながっていない境（B324 の検出。データ整合性チェックにはまだつないでいないので、直接呼ぶ）。
 * 行は「形:地物の名前の組@年」。
 */
const seams = (root: DomainProject): readonly string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).map(
    (i) => `${i.detail ?? ''}:${i.featureNames.join('|')}@${String(i.atTime?.year)}`,
  );

/**
 * 直轄領が既にある入力: 親 P は 100〜200 年に集約地物で、直轄領 OLD（40×40、名前は「P 直轄領」）を持つ（さかのぼって
 * 描いた子の後始末で、親の別の年に直轄領が既にある形）。1000 年からの記録には触らない。
 */
function withExistingDirectDomain(root: DomainProject): DomainProject {
  const OLD = asFeatureId('OLD');
  const vertices = [
    createVertex(asVertexId('q0'), { lon: 0, lat: 0 }),
    createVertex(asVertexId('q1'), { lon: 40, lat: 0 }),
    createVertex(asVertexId('q2'), { lon: 40, lat: 40 }),
    createVertex(asVertexId('q3'), { lon: 0, lat: 40 }),
  ];
  const old = createLeafFeature(
    OLD,
    createBasicAttributes('P 直轄領', 100, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId('r-OLD'), vertices.map((v) => v.id))]),
    { parentId: P, directDomain: true },
  );
  const aggregate = createAggregateFeature(P, createBasicAttributes('P', 100, 100), COLOR);
  const entry = (owner: string, features: readonly Feature[], store: readonly Vertex[]) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`a-${owner}-100`), { features, vertices: createVertexStore(store) }),
      Y(100),
      Y(200),
    );
  const histories = root.histories.map((h) =>
    h.featureId === P ? { featureId: P, series: { entries: [entry('P', [aggregate], []), ...h.series.entries] } } : h,
  );
  return { ...root, histories: [...histories, { featureId: OLD, series: { entries: [entry('OLD', [old], vertices)] } }] };
}

/**
 * 読み込みの修復（使い回し無し）と追加の後始末（使い回し有り）の呼び方で確かめる。後始末は、使い回す直轄領が無い
 * 入力と、ある入力（{@link withExistingDirectDomain}）の両方で確認する（無い入力だけでは修復と同じ処理を
 * 通るだけになる。2026-11-21 のお手紙の検査の穴）。
 */
const WAYS = [
  { name: '読み込みの修復', options: {}, prepare: (root: DomainProject) => root },
  { name: '追加の後始末', options: { reuseExistingDirectDomain: true }, prepare: (root: DomainProject) => root },
  { name: '追加の後始末・直轄領が既にある', options: { reuseExistingDirectDomain: true }, prepare: withExistingDirectDomain },
] as const;

describe.each(WAYS)('B190 — 親の錨を割る年は下位領域の居る・居ないが変わる年だけ（$name）', ({ options, prepare }) => {
  it('子の錨が 1100 年で形だけ変わる（角が動いて広がる）: 親は 1000 年の 1 本のまま。直轄領は 1100 年でも割れ、その年の子の形で作られる', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: childAt([18, 18]) }, // (18,18)(30,20)(30,30)(20,30) の 120。
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(s).not.toBe(root);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    for (const year of [1000, 1100, 1200]) {
      expect(kindAt(s, P, year)).toBe(FEATURE_KIND.Aggregate);
      expect(childrenOfAt(s, P, year)).toEqual(['C', 'P 直轄領'].sort());
      expect(areaAt(s, P, year)).toBeCloseTo(1600, 6);
    }
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1480, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子の錨が 1100 年で名前だけ変わる: 親も直轄領も 1000 年の 1 本のまま', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: childAt([20, 20], 'C 改名') },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C 改名', 'P 直轄領'].sort());
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1500, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('1100 年に 2 人目の子が現れる: 親は 1000 年の 1 本のまま、直轄領は 1000・1100 の 2 本', () => {
    const c2 = face('C2', 'C2', [['d0', 2, 2], ['d1', 8, 2], ['d2', 8, 8], ['d3', 2, 8]], P); // 36
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [{ year: 1000, face: childAt([20, 20]) }]),
      history('C2', [{ year: 1100, face: c2 }]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'C2', 'P 直轄領'].sort());
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1464, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子が 1200 年に居なくなる: 親は 1000・1200 の 2 本で、1200 年からは元の末端のまま。直轄領は［1000, 1200）の 1 本', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [{ year: 1000, end: 1200, face: childAt([20, 20]) }]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000, 1200]);
    expect(kindAt(s, P, 1100)).toBe(FEATURE_KIND.Aggregate);
    expect(kindAt(s, P, 1200)).toBe(FEATURE_KIND.Leaf);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(endsOf(s, dd)).toEqual([1200]);
    expect(areaAt(s, P, 1200)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子の形が 1100 年から親を覆い尽くす（直轄領が要らなくなる）: 親は 1000 年の 1 本のまま、1100 年からは直轄領の無い集約地物', () => {
    const covering = face('C', 'C', [['l1', 0, 0], ['c1', 40, 0], ['c2', 40, 40], ['c3', 0, 40]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: covering },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(endsOf(s, dd)).toEqual([1100]);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C']);
    expect(kindAt(s, P, 1100)).toBe(FEATURE_KIND.Aggregate);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子が親より前（900 年）から居て 1100 年に名前だけ変わる（修復の入力）: 親は 1000 年の 1 本のまま', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 900, face: childAt([20, 20]) },
        { year: 1100, face: childAt([20, 20], 'C 改名') },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(childrenOfAt(s, P, 1100)).toEqual(['C 改名', 'P 直轄領'].sort());
    // 入力には 1000・1100 年の「子を持つ末端」がある。作り替えでそれが消え、新しい不整合は増えない。900 年の
    // C は、まだ存在しない P を指すので、その年は最上位として扱う（B191。食い違いではない）。
    expect(loadIssues(root)).toEqual([
      'shape-preservation:leaf-with-children',
      'shape-preservation:leaf-with-children',
    ]);
    expect(loadIssues(s)).toEqual([]);
  });

  it('親自身が 1100 年に錨を持つ（利用者が置いた）: 親の錨はそのまま 2 本で、直轄領もそれぞれの年の形から 2 本', () => {
    const p1100 = face('P', 'P', [
      ['p0', -5, -5],
      ['p1', 40, 0],
      ['p2', 40, 40],
      ['p3', 0, 40],
    ]);
    const root = project([
      history('P', [
        { year: 1000, face: parentP() },
        { year: 1100, face: p1100 },
      ]),
      history('C', [{ year: 1000, face: childAt([20, 20]) }]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1800 - 100, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });
});

describe('B190 — 既にある直轄領を使い回す（追加の後始末の呼び方）', () => {
  const D = asFeatureId('D');
  /** 親 P の直轄領 D（印つき、名前「P の分け残し」、手で塗った色）。形は P と同じ 40×40（削る前の古い区間）。 */
  const oldDirectDomain = (): Face => {
    const vertices = [
      createVertex(asVertexId('d0'), { lon: 0, lat: 0 }),
      createVertex(asVertexId('d1'), { lon: 40, lat: 0 }),
      createVertex(asVertexId('d2'), { lon: 40, lat: 40 }),
      createVertex(asVertexId('d3'), { lon: 0, lat: 40 }),
    ];
    const feature = createLeafFeature(
      D,
      createBasicAttributes('P の分け残し', 1000, 1000),
      createColorInfo(false, '#444444', '#555555', '#666666'),
      createShape([createTerritoryRing(asRingId('r-D'), vertices.map((v) => v.id))]),
      { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true },
    );
    return { feature, vertices };
  };
  const reuse = { reuseExistingDirectDomain: true };

  it('子の形が 1100 年で変わる: 直轄領は同じ id・名前・色のまま 1000・1100 の 2 本に作り直され、親は 1 本', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('D', [{ year: 1000, face: oldDirectDomain() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: childAt([18, 18]) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, reuse);
    expect(startsOf(s, P)).toEqual([1000]);
    expect([...directDomainIds(s)]).toEqual([D]);
    expect(startsOf(s, D)).toEqual([1000, 1100]);
    expect(areaAt(s, D, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, D, 1100)).toBeCloseTo(1480, 6);
    const dAt1100 = at(s, 1100).find((f) => f.id === D)!;
    expect(dAt1100.attributes.name).toBe('P の分け残し');
    expect(dAt1100.color.fillColor).toBe('#444444');
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'P の分け残し'].sort());
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子が 1100 年から親を覆い尽くす: 古い直轄領の 1100 年からの区間も無くなる（覆い尽くされた年に古い形が居残らない）', () => {
    const covering = face('C', 'C', [['l1', 0, 0], ['c1', 40, 0], ['c2', 40, 40], ['c3', 0, 40]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('D', [{ year: 1000, face: oldDirectDomain() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: covering },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, reuse);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(startsOf(s, D)).toEqual([1000]);
    expect(endsOf(s, D)).toEqual([1100]);
    expect(at(s, 1100).some((f) => f.id === D)).toBe(false);
    expect(childrenOfAt(s, P, 1100)).toEqual(['C']);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });
});

// --- B192 の直しで増えた割り方（GPT の審査 2026-11-08 の 1・2） ----------------------------------------
//
// 直轄領は子の境の頂点を子の id で引くので、境の頂点の体が変わる年では直轄領も割らないと、同じ id の体が年の間で
// 食い違う。子が集約地物のとき、(1) 孫の錨の年も候補に入れる、(2) 和の形が同じでも境の上の頂点（隣り合う孫の
// 継ぎ目）が動いたら割る。

/** 集約地物（親 P、子 childIds）を `years` の錨で持つ記録。 */
function aggregateHistory(id: string, years: readonly number[]): FeatureHistory {
  const feature = createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    { parentId: P },
  );
  return {
    featureId: asFeatureId(id),
    series: {
      entries: years.map((year) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${id}-${String(year)}`), { features: [feature], vertices: createVertexStore([]) }),
          Y(year),
          null,
        ),
      ),
    },
  };
}

const citedAt = (root: DomainProject, id: FeatureId, year: number): readonly string[] => {
  const f = at(root, year).find((x) => x.id === id);
  if (f === undefined || f.kind !== FEATURE_KIND.Leaf) return [];
  return f.shape.rings.flatMap((r) => r.vertexIds.map((v) => String(v)));
};

describe.each(WAYS)('B192 — 直轄領を割る年は、子孫の境の頂点が動く年も含む（$name）', ({ options, prepare }) => {
  const D = asFeatureId('D');

  it('子 D が集約地物で、孫 G の角 g3 だけが 1100 年に (20,20) → (18,18) へ動く（D の錨は 1000 年だけ）: 直轄領は 1000・1100 に割れ、g3 を引き、検査は何も言わない', () => {
    const g = (ne: readonly [number, number]) =>
      face('G', 'G', [['g0', 10, 10], ['g1', 20, 10], ['g3', ne[0], ne[1]], ['g2', 10, 20]], D);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      aggregateHistory('D', [1000]),
      history('G', [
        { year: 1000, face: g([20, 20]) },
        { year: 1100, face: g([18, 18]) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(s).not.toBe(root);
    const dd = [...directDomainIds(s)][0]!;
    expect(citedAt(s, dd, 1000)).toContain('g3');
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    // 1100 年の G は (10,10)(20,10)(18,18)(10,20) の 80。直轄領は 1520、P は 1600 のまま。
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1520, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子 D の下の孫 A・B が隣り合い、継ぎ目の頂点 (20,10)(20,20) が 1100 年に経度 22 へ動く（D の和は同じ長方形）: 直轄領は 1100 年でも割れて継ぎ目を引き、検査は何も言わない', () => {
    const a = (x: number) => face('A', 'A', [['a0', 10, 10], ['j0', x, 10], ['j1', x, 20], ['a1', 10, 20]], D);
    const b = (x: number) => face('B', 'B', [['j0', x, 10], ['b0', 30, 10], ['b1', 30, 20], ['j1', x, 20]], D);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      aggregateHistory('D', [1000]),
      history('A', [
        { year: 1000, face: a(20) },
        { year: 1100, face: a(22) },
      ]),
      history('B', [
        { year: 1000, face: b(20) },
        { year: 1100, face: b(22) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(s).not.toBe(root);
    const dd = [...directDomainIds(s)][0]!;
    // 継ぎ目は和で消えるが辺へ戻され、直轄領の穴は j0・j1 を引く。
    expect(citedAt(s, dd, 1000)).toEqual(expect.arrayContaining(['j0', 'j1']));
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('孫の錨が 1100 年で名前だけ変わる（境の頂点は動かない）: 候補が増えても直轄領の錨は増えない', () => {
    const g = (name: string) => face('G', name, [['g0', 10, 10], ['g1', 20, 10], ['g3', 20, 20], ['g2', 10, 20]], D);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      aggregateHistory('D', [1000]),
      history('G', [
        { year: 1000, face: g('G') },
        { year: 1100, face: g('G2') },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(loadIssues(s)).toEqual([]);
  });
});

// --- B200・B205: 直轄領を割る年は、直轄領が引く境の形（座標と id）が変わる年だけ -------------------------------------
//
// 直轄領の形は「元の形 − 全部の子の和」で、境の頂点は子の頂点の id を引く（B192）。割る年の鍵を子ごとの形で作ると、
// 和の内側の継ぎ目の点が動くだけで割れ、中身の同じ錨が増えた（B200）。鍵が座標だけを見ると、子の頂点の id だけが
// 同じ座標で付け替わる年に割れず、直轄領は古い id を引いたまま共有が切れた（B205）。
describe.each(WAYS)('B200・B205 — 直轄領を割る年は、境の形（座標と id）が変わる年だけ（$name）', ({ options, prepare }) => {
  // 子 A（10〜20）と B（20〜30）は緯度 10〜20 で隣り合い、継ぎ目 (20,10)-(20,15)-(20,20) の中の点 m を共有する。
  const a = (m: readonly [number, number]) =>
    face('A', 'A', [['a0', 10, 10], ['j0', 20, 10], ['m', m[0], m[1]], ['j1', 20, 20], ['a1', 10, 20]], P);
  const b = (m: readonly [number, number]) =>
    face('B', 'B', [['j0', 20, 10], ['b0', 30, 10], ['b1', 30, 20], ['j1', 20, 20], ['m', m[0], m[1]]], P);

  it('直接の子 A・B の継ぎ目の中の点 m だけが 1100 年に (20,15) → (22,15) へ動く（和の形は同じ）: 直轄領は 1000 年の 1 本のまま（B200）', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('A', [
        { year: 1000, face: a([20, 15]) },
        { year: 1100, face: a([22, 15]) },
      ]),
      history('B', [
        { year: 1000, face: b([20, 15]) },
        { year: 1100, face: b([22, 15]) },
      ]),
    ]);
    expect(loadIssues(root).filter((i) => !i.startsWith('shape-preservation:leaf-with-children'))).toEqual([]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(s).not.toBe(root);
    // 直轄領は 1 つ（既にある入力では、それを使い回す）。
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(citedAt(s, dd, 1000)).toEqual(expect.arrayContaining(['j0', 'j1']));
    expect(citedAt(s, dd, 1000)).not.toContain('m');
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子の角 l1 の id だけが 1100 年に同じ座標の l1b へ付け替わる: 直轄領も 1100 年で割れ、その年から l1b を引く（B205）', () => {
    const renamed = face('C', 'C', [['l1b', 20, 20], ['c1', 30, 20], ['c2', 30, 30], ['c3', 20, 30]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: renamed },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    // 直轄領は 1 つ（既にある入力では、それを使い回す）。
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(citedAt(s, dd, 1000)).toContain('l1');
    expect(citedAt(s, dd, 1100)).toContain('l1b');
    expect(citedAt(s, dd, 1100)).not.toContain('l1');
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1500, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子の角の id が、鍵の中で仮に振る id と同じ接頭辞を持ち（手で書いたファイル）、1100 年に同じ座標の別の id へ付け替わる: 直轄領も 1100 年で割れ、その年から新しい id を引く（B214）', () => {
    // 鍵の計算では、直轄領を試しに作り、新しく振った点の id を鍵から外す。外す点を接頭辞で見分けていたので、
    // 同じ接頭辞の本物の id は「新しく振った点」と見なされ、付け替わっても鍵が変わらなかった。
    const fake = (n: number) => `\u0000minted:${String(n)}`;
    const child = (corner: string) => face('C', 'C', [[corner, 20, 20], ['c1', 30, 20], ['c2', 30, 30], ['c3', 20, 30]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: child(fake(1)) },
        { year: 1100, face: child(fake(7)) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(citedAt(s, dd, 1000)).toContain(fake(1));
    expect(citedAt(s, dd, 1100)).toContain(fake(7));
    expect(citedAt(s, dd, 1100)).not.toContain(fake(1));
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('親からはみ出す子（交点を新しく振る形）の、親の中の角の id が、鍵が振る仮の id と同じ文字列（1 つ目）で、1100 年に同じ座標のまま 2 つ目と同じ文字列へ付け替わる: 直轄領も 1100 年で割れる（B214。仮の id は本物の id を避けて振る）', () => {
    // 子は親の東の辺（lon=40）をまたぐ (35..45)×(10..20)。直轄領は交点 (40,10)・(40,20) に新しい id を割り
    // 当て、子の角 (35,10)・(35,20) は子の id で参照する。仮の id として本物の id と同じ文字列を割り
    // 当てると、本物の角が「振った点」と見なされる。
    const fake = `\u0000minted:1`;
    const fake2 = `\u0000minted:2`;
    const child = (corner: string) => face('C', 'C', [[corner, 35, 10], ['c1', 45, 10], ['c2', 45, 20], ['c3', 35, 20]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: child(fake) },
        { year: 1100, face: child(fake2) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(citedAt(s, dd, 1000)).toContain(fake);
    expect(citedAt(s, dd, 1100)).toContain(fake2);
    expect(citedAt(s, dd, 1100)).not.toContain(fake);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1550, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    // 直轄領が新しく振った交点は、子の辺にも入る（B324 の C-1）。
    expect(seams(s)).toEqual([]);
  });

  it('子の角 k0 が親の辺の途中の頂点 p4 と同じ座標で、k0 の id だけが 1100 年に k0b へ付け替わる: 直轄領はそこで親の p4 を引くので割れない', () => {
    // 親は南の辺の途中 (20,0) に p4 を持つ。子は (20,0)-(30,10) で、角 k0 が p4 と同じ座標。
    const parentWithMid = face('P', 'P', [['p0', 0, 0], ['p4', 20, 0], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]]);
    const child = (k0: string) => face('C', 'C', [[k0, 20, 0], ['k1', 30, 0], ['k2', 30, 10], ['k3', 20, 10]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentWithMid }]),
      history('C', [
        { year: 1000, face: child('k0') },
        { year: 1100, face: child('k0b') },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    // 同じ座標なら元の面の id が勝つ（B192）ので、直轄領は 1000 年から p4 を引き、k0 も k0b も引かない。
    expect(citedAt(s, dd, 1000)).toContain('p4');
    expect(citedAt(s, dd, 1000)).not.toContain('k0');
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(loadIssues(s)).toEqual([]);
  });

  it('隣り合う子 B・A（並びは B が先）が (20,10) に同じ座標・別 id の角 b・a を持ち、1100 年に B だけが b を b2 へ付け替える: 直轄領は 1100 年もどちらかの子と同じ id を引く（GPT の審査: 鍵と作り方で子の並びが違うと割れなかった）', () => {
    const aFace = face('A', 'A', [['a0', 10, 10], ['a', 20, 10], ['a2', 20, 20], ['a3', 10, 20]], P);
    const bFace = (corner: string) => face('B', 'B', [[corner, 20, 10], ['b1', 30, 10], ['b2x', 30, 20], ['a2', 20, 20]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('B', [
        { year: 1000, face: bFace('b') },
        { year: 1100, face: bFace('b2') },
      ]),
      history('A', [{ year: 1000, face: aFace }]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    for (const year of [1000, 1100]) {
      const children = new Set([...citedAt(s, asFeatureId('A'), year), ...citedAt(s, asFeatureId('B'), year)]);
      const atCorner = citedAt(s, dd, year).filter((v) => ['a', 'b', 'b2'].includes(v));
      expect(atCorner).toHaveLength(1);
      expect(children.has(atCorner[0]!)).toBe(true);
    }
    expect(loadIssues(s)).toEqual([]);
  });

  it('親の外に居る子（B193 の形）が 1100 年に動くだけ: 直轄領は親そのもので変わらないので割れない（GPT の審査）', () => {
    const outside = (x: number) => face('C', 'C', [['o0', x, 10], ['o1', x + 10, 10], ['o2', x + 10, 20], ['o3', x, 20]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: outside(50) },
        { year: 1100, face: outside(55) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
  });

  it('親が 1000・1500 年に錨を持ち（1500 年は名前だけ）、子が親の南の辺をまたぐ: 辺と辺の交点 (5,0)・(15,0) は、直轄領のどの区間でも同じ id（GPT の審査: 区間ごとに採番し直すと、前の区間の id へ吸着した地物と後の区間で共有が切れる）', () => {
    const renamed = face('P', 'P 改名', [['p0', 0, 0], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]]);
    const crossing = face('C', 'C', [['k0', 5, -5], ['k1', 15, -5], ['k2', 15, 15], ['k3', 5, 15]], P);
    const root = project([
      history('P', [
        { year: 1000, face: parentP() },
        { year: 1500, face: renamed },
      ]),
      history('C', [{ year: 1000, face: crossing }]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1500]);
    const idAt = (year: number, lon: number, lat: number): string | undefined => {
      const store = effectiveStateAt(s, Y(year), calendar).store;
      return citedAt(s, dd, year).find((v) => {
        const c = store.byId.get(asVertexId(v))?.coordinate;
        return c !== undefined && c.lon === lon && c.lat === lat;
      });
    };
    for (const [lon, lat] of [[5, 0], [15, 0]] as const) {
      expect(idAt(1000, lon, lat)).toBeDefined();
      expect(idAt(1500, lon, lat)).toBe(idAt(1000, lon, lat));
      // 子も、どの年も同じ id で交点を引く（B324 の C-1）。
      expect(citedAt(s, asFeatureId('C'), 1000)).toContain(idAt(1000, lon, lat));
      expect(citedAt(s, asFeatureId('C'), 1500)).toContain(idAt(1000, lon, lat));
    }
    // 子の記録は 1000 年の 1 本のまま（交点を入れても錨を増やさない）。
    expect(startsOf(s, asFeatureId('C'))).toEqual([1000]);
    expect(loadIssues(s)).toEqual([]);
    expect(seams(s)).toEqual([]);
  });

  it('親からはみ出す子の外の角が、1100 年に同じ直線の上を動く（(45,10) → (50,10)）: 直轄領は割れず（B208）、交点 (40,10) は子の 1100 年の錨にも入る（B324 の C-1）', () => {
    // 1100 年の子の辺 c0–c1 は端 c1 が動いているので、辺に頂点を入れる確定の後ろへの引き継ぎ（端が動いていない
    // 歴史の錨だけ）では入らない。直轄領は割れないので、その年も 1000 年の交点を引く。
    const child = (east: number) =>
      face('C', 'C', [['c0', 35, 10], ['c1', east, 10], ['c2', 45, 20], ['c3', 35, 20]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: child(45) },
        { year: 1100, face: child(50) },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(startsOf(s, asFeatureId('C'))).toEqual([1000, 1100]);
    const crossing = citedAt(s, dd, 1000).find((v) => {
      const c = effectiveStateAt(s, Y(1000), calendar).store.byId.get(asVertexId(v))?.coordinate;
      return c?.lon === 40 && c.lat === 10;
    });
    expect(crossing).toBeDefined();
    expect(citedAt(s, asFeatureId('C'), 1000)).toContain(crossing);
    expect(citedAt(s, asFeatureId('C'), 1100)).toContain(crossing);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600 + 50 + 25, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(seams(s)).toEqual([]);
  });

  it('親からはみ出す子が 1100 年に名前だけ変える: 交点は子の 1100 年の錨にも入る（B324 の C-1）', () => {
    const child = (name: string) =>
      face('C', name, [['c0', 35, 10], ['c1', 45, 10], ['c2', 45, 20], ['c3', 35, 20]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: child('C') },
        { year: 1100, face: child('C 改名') },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(prepare(root), P, calendar, options);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, asFeatureId('C'))).toEqual([1000, 1100]);
    const ddCited = new Set(citedAt(s, dd, 1000));
    for (const year of [1000, 1100]) {
      // 子は直轄領と 4 点を共有する（内の角 2 つと交点 2 つ）。
      expect(citedAt(s, asFeatureId('C'), year).filter((v) => ddCited.has(v))).toHaveLength(4);
    }
    expect(seams(s)).toEqual([]);
  });
});

