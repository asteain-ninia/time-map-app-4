// B190: 子を持つ末端を集約地物 ＋ 直轄領に作り替えるとき、親（末端）の錨を割る年は「下位領域の集合が実際に
// 変わる年」だけ。子の錨が後の年で割れていても（吸着先と一緒に動く B154、名前の変更）、親の時間軸に利用者が
// 置いていない錨を増やさない。直轄領の区間は、子の形が変わる年でも割る（動いて広がった子と重ならない）。
//
// 読み込みの修復（`persistence/repair.ts`）と追加の確定の後始末（`editing/settle-after-add.ts`）が同じ 1 本を
// 使うので、ここで関数を直接呼んで両方を押さえる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { alignMultiPolygon } from '../geo/index';
import { createGeoParams } from '../geo/geo-params';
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
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { effectiveStateAt, materializeDirectDomainOverTime } from './materialize-over-time';
import { netLonLatArea } from './subtract-across-seam';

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
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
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

const startsOf = (root: DomainProject, id: FeatureId): readonly number[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);

const endsOf = (root: DomainProject, id: FeatureId): readonly (number | null)[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.end?.year ?? null);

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

/** 読み込みの修復（使い回し無し）と追加の後始末（使い回し有り）の両方の呼び方で確かめる。 */
const WAYS = [
  { name: '読み込みの修復', options: {} },
  { name: '追加の後始末', options: { reuseExistingDirectDomain: true } },
] as const;

describe.each(WAYS)('B190 — 親の錨を割る年は下位領域の集合が変わる年だけ（$name）', ({ options }) => {
  it('子の錨が 1100 年で形だけ変わる（角が動いて広がる）: 親は 1000 年の 1 本のまま。直轄領は 1100 年でも割れ、その年の子の形で作られる', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: childAt([18, 18]) }, // (18,18)(30,20)(30,30)(20,30) の 120。
      ]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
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
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C 改名', 'P 直轄領'].sort());
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1500, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('1100 年に 2 人目の子が現れる（集合が変わる）: 親は 1000・1100 の 2 本、直轄領も 2 本', () => {
    const c2 = face('C2', 'C2', [['d0', 2, 2], ['d1', 8, 2], ['d2', 8, 8], ['d3', 2, 8]], P); // 36
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [{ year: 1000, face: childAt([20, 20]) }]),
      history('C2', [{ year: 1100, face: c2 }]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'C2', 'P 直轄領'].sort());
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1464, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('子が 1200 年に居なくなる（集合が変わる）: 親は 1000・1200 の 2 本で、1200 年からは元の末端のまま。直轄領は［1000, 1200）の 1 本', () => {
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [{ year: 1000, end: 1200, face: childAt([20, 20]) }]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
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

  it('子の形が 1100 年から親を覆い尽くす（直轄領が要らなくなる）: 親はその年で割れ、1100 年からは直轄領の無い集約地物', () => {
    const covering = face('C', 'C', [['l1', 0, 0], ['c1', 40, 0], ['c2', 40, 40], ['c3', 0, 40]], P);
    const root = project([
      history('P', [{ year: 1000, face: parentP() }]),
      history('C', [
        { year: 1000, face: childAt([20, 20]) },
        { year: 1100, face: covering },
      ]),
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000, 1100]);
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
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
    expect(startsOf(s, P)).toEqual([1000]);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(childrenOfAt(s, P, 1100)).toEqual(['C 改名', 'P 直轄領'].sort());
    // 入力には 900 年の「親の居ない年に親を指す」と、1000・1100 年の「子を持つ末端」がある。作り替えで後者は
    // 消え、前者（作り替えの対象外）だけが残る。新しい不整合は増えない。
    expect(loadIssues(root)).toEqual([
      'tree-topology:dangling-parent',
      'shape-preservation:leaf-with-children',
      'shape-preservation:leaf-with-children',
    ]);
    expect(loadIssues(s)).toEqual(['tree-topology:dangling-parent']);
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
    const s = materializeDirectDomainOverTime(root, P, calendar, options);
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
      { parentId: P, directDomain: true },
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
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    expect(startsOf(s, D)).toEqual([1000]);
    expect(endsOf(s, D)).toEqual([1100]);
    expect(at(s, 1100).some((f) => f.id === D)).toBe(false);
    expect(childrenOfAt(s, P, 1100)).toEqual(['C']);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });
});
