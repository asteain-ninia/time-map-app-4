// B671: 穴・飛び地の追加で、追加した輪郭が既存の頂点を参照する確定（`FeatureSnapshot.reusedVertices`）。地物の追加で
// 吸着したときと同じ後処理になることを確認する: 吸着先を参照する隣の記録は変わらない／吸着した 2 つの頂点の間にある
// 隣の頂点を輪郭へ入れる／吸着先がより新しい年に動けば、その年から一緒に動く。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import { createEditProposal } from '../consistency/types';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { fid, history, leafTile } from '../deletion/fixtures';
import { FEATURE_KIND, type LeafFeature } from '../feature';
import { asRingId, asVertexId, type RingId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { RING_ADD_MODE } from '../ring-edit/auto-mode';
import { RING_COMMAND_STATUS, addRing, type RingIdPorts } from '../ring-edit/commands';
import { snapshotForLeaf } from '../ring-edit/confirm';
import type { RingVertexShare } from '../ring-edit/draft';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { applyEditProposal } from './apply-proposal';
import { buildSnapshot } from './edit-flow';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 採番の口（足した輪は `r-new`、採番した頂点は `n0`, `n1`, …）。 */
function ports(): RingIdPorts {
  let n = 0;
  return { nextRingId: (): RingId => asRingId('r-new'), nextVertexId: (): VertexId => asVertexId(`n${String(n++)}`) };
}

type Placed = readonly [lon: number, lat: number, sharedId?: string];

/** `year` の記録で、面 `id` に飛び地を足して確定する。`placed` の 3 つ目は、その点が吸着した既存の頂点。 */
function addEnclaveAt(root: DomainProject, id: string, year: number, placed: readonly Placed[]): DomainProject {
  const at = timePointYear(year);
  const bodies = new Map<VertexId, Vertex>();
  let leaf: LeafFeature | undefined;
  for (const h of root.histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') continue;
    for (const v of r.entry.anchor.snapshot.vertices.byId.values()) bodies.set(v.id, v);
    const own = r.entry.anchor.snapshot.features.find((f) => f.id === fid(id));
    if (own?.kind === FEATURE_KIND.Leaf) leaf = own;
  }
  if (leaf === undefined) throw new Error(`${id} が ${String(year)} 年に無い`);
  const store = createVertexStore([...bodies.values()]);
  const shares: (RingVertexShare | null)[] = placed.map(([, , shared]) => {
    if (shared === undefined) return null;
    const held = getVertex(store, asVertexId(shared));
    if (held === undefined) throw new Error(`${shared} が ${String(year)} 年に無い`);
    return { vertexId: held.id, bodyCoordinate: held.coordinate };
  });
  const result = addRing(leaf, RING_ADD_MODE.Enclave, placed.map(([lon, lat]) => createCoordinate(lon, lat)), store, ports(), shares);
  if (result.status !== RING_COMMAND_STATUS.Ok) throw new Error(`輪を足せない: ${result.reason}`);
  return applyEditProposal(
    root,
    createEditProposal(fid(id), at, snapshotForLeaf(result.feature, result.vertices, result.reusedVertices)),
    calendar,
  );
}

/**
 * `year` の記録の面 `id` の輪郭を「頂点の番号: 経度,緯度」の列で読む（頂点の実体は、その地物自身の歴史の錨から
 * 取得する）。
 */
function ringsAt(root: DomainProject, id: string, year: number): string[][] {
  const own = root.histories.find((h) => h.featureId === fid(id));
  if (own === undefined) throw new Error(`${id} の歴史が無い`);
  const r = resolveAt(own.series, timePointYear(year), calendar);
  if (r.kind !== 'present') throw new Error(`${id} が ${String(year)} 年に無い`);
  const feature = r.entry.anchor.snapshot.features.find((f) => f.id === fid(id));
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} が面情報でない`);
  const at = (v: VertexId): string => {
    const c: WorldCoordinate | undefined = getVertex(r.entry.anchor.snapshot.vertices, v)?.coordinate;
    return c === undefined ? `${String(v)}: 体が無い` : `${String(v)}: ${String(c.lon)},${String(c.lat)}`;
  };
  return feature.shape.rings.map((ring) => ring.vertexIds.map(at));
}

const historyOf = (root: DomainProject, id: string): FeatureHistory | undefined =>
  root.histories.find((h) => h.featureId === fid(id));
const starts = (root: DomainProject, id: string): number[] =>
  (historyOf(root, id)?.series.entries ?? []).map((e) => e.start.year);

/** 面 a（0〜40 度）と、離れた隣の面 c（経度 60〜70・緯度 0〜10。角は v-c-0 (60,0)・v-c-1 (70,0)・v-c-2 (70,10)・v-c-3 (60,10)）。 */
const a = leafTile('a', 0, 0, 40, 40);
const c = leafTile('c', 60, 0, 10, 10);
const base = (): DomainProject =>
  project([
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
  ]);

describe('B671: 足した輪が既存の頂点を引く確定', () => {
  it('吸着した頂点は隣と同じ頂点になり、隣の記録は変わらない（歴史の錨も増えない）', () => {
    const before = base();
    const after = addEnclaveAt(before, 'a', 1150, [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]]);
    expect(ringsAt(after, 'a', 1150)[1]).toEqual(['n0: 50,0', 'v-c-0: 60,0', 'v-c-3: 60,10', 'n1: 50,10']);
    expect(historyOf(after, 'c')).toBe(historyOf(before, 'c'));
    expect(starts(after, 'a')).toEqual([1000, 1150]);
    expect(ringsAt(after, 'a', 1100)).toHaveLength(1);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkConsistency(after, calendar).notices ?? []).toEqual([]);
  });

  it('吸着した 2 つの頂点の間にある隣の頂点は、足した輪にも同じ頂点として入る（隣の記録は変わらない）', () => {
    // 隣 c の西の辺 (60,10)–(60,0) の途中に、頂点 v-c-m (60,5) がある。
    const mid = createVertex(asVertexId('v-c-m'), createCoordinate(60, 5));
    const ringId = c.feature.kind === FEATURE_KIND.Leaf ? c.feature.shape.rings[0]!.id : asRingId('?');
    const withMid: LeafFeature = {
      ...(c.feature as LeafFeature),
      shape: createShape([createTerritoryRing(ringId, [...c.vertices.map((v) => v.id), mid.id])]),
    };
    const before = project([
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('c', [{ year: 1000, features: [withMid], vertices: [...c.vertices, mid] }]),
    ]);
    const after = addEnclaveAt(before, 'a', 1150, [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]]);
    expect(ringsAt(after, 'a', 1150)[1]).toEqual(['n0: 50,0', 'v-c-0: 60,0', 'v-c-m: 60,5', 'v-c-3: 60,10', 'n1: 50,10']);
    // 対象の面のもとからの輪は変わらない。
    expect(ringsAt(after, 'a', 1150)[0]).toEqual(ringsAt(before, 'a', 1000)[0]);
    expect(historyOf(after, 'c')).toBe(historyOf(before, 'c'));
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkConsistency(after, calendar).notices ?? []).toEqual([]);
  });

  /** 隣 c の角 v-c-0 が、1200 年から (58,-4) にある記録。 */
  const cMovingAt1200 = (): FeatureHistory =>
    history('c', [
      { year: 1000, features: [c.feature], vertices: c.vertices },
      {
        year: 1200,
        features: [c.feature],
        vertices: c.vertices.map((v) => (v.id === asVertexId('v-c-0') ? createVertex(v.id, createCoordinate(58, -4)) : v)),
      },
    ]);

  it('吸着先がより新しい年に動く記録では、足した輪もその年から一緒に動く（地物の追加と同じ。B154）', () => {
    const before = project([history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]), cMovingAt1200()]);
    const after = addEnclaveAt(before, 'a', 1150, [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]]);
    expect(starts(after, 'a')).toEqual([1000, 1150, 1200]);
    expect(ringsAt(after, 'a', 1150)[1]).toEqual(['n0: 50,0', 'v-c-0: 60,0', 'v-c-3: 60,10', 'n1: 50,10']);
    expect(ringsAt(after, 'a', 1200)[1]).toEqual(['n0: 50,0', 'v-c-0: 58,-4', 'v-c-3: 60,10', 'n1: 50,10']);
    expect(historyOf(after, 'c')).toBe(historyOf(before, 'c'));
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('先に輪を足してから、より新しい年に吸着先を動かした記録と同じになる（操作の順番によらない）', () => {
    const drawnFirst = addEnclaveAt(base(), 'a', 1150, [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]]);
    const movedLater = applyEditProposal(
      drawnFirst,
      createEditProposal(
        fid('c'),
        timePointYear(1200),
        buildSnapshot({ feature: c.feature, vertices: [createVertex(asVertexId('v-c-0'), createCoordinate(58, -4))] }),
      ),
      calendar,
    );
    const movedFirst = addEnclaveAt(
      project([history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]), cMovingAt1200()]),
      'a',
      1150,
      [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]],
    );
    for (const id of ['a', 'c']) {
      expect(starts(movedLater, id)).toEqual(starts(movedFirst, id));
      for (const year of [1000, 1150, 1200]) expect(ringsAt(movedLater, id, year)).toEqual(ringsAt(movedFirst, id, year));
    }
  });

  it('対象の面のより新しい年の歴史の錨は書き換えない（足した輪は次の歴史の錨の前まで。吸着先の動きにはその間だけ付いて行く）', () => {
    const renamed: LeafFeature = { ...(a.feature as LeafFeature), attributes: { ...a.feature.attributes, name: 'a-later' } };
    const before = project([
      history('a', [
        { year: 1000, features: [a.feature], vertices: a.vertices },
        { year: 1300, features: [renamed], vertices: a.vertices },
      ]),
      cMovingAt1200(),
    ]);
    const after = addEnclaveAt(before, 'a', 1150, [[50, 0], [60, 0, 'v-c-0'], [60, 10, 'v-c-3'], [50, 10]]);
    expect(starts(after, 'a')).toEqual([1000, 1150, 1200, 1300]);
    expect(ringsAt(after, 'a', 1200)[1]).toEqual(['n0: 50,0', 'v-c-0: 58,-4', 'v-c-3: 60,10', 'n1: 50,10']);
    expect(historyOf(after, 'a')!.series.entries[3]).toBe(historyOf(before, 'a')!.series.entries[1]);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('同じ地物の別の輪の頂点へ吸着した飛び地は、その頂点を 2 つの輪が引く（FR-32 は同じ輪の中だけを禁じる）', () => {
    const after = addEnclaveAt(base(), 'a', 1150, [[50, 5], [40, 0, 'v-a-1'], [50, -5]]);
    expect(ringsAt(after, 'a', 1150)[0]).toContain('v-a-1: 40,0');
    expect(ringsAt(after, 'a', 1150)[1]).toEqual(['n0: 50,5', 'v-a-1: 40,0', 'n1: 50,-5']);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('同じ面情報の別の輪の辺の両端へ吸着した飛び地には、その辺の途中の頂点も同じ頂点として入る（もとの輪は変わらない）', () => {
    // 外周 (0,0)-(60,60) の中に、南の辺の途中に頂点 h1 (30,15) を持つ穴がある面。
    const outer = leafTile('a', 0, 0, 60, 60);
    const rim = [
      createVertex(asVertexId('h0'), createCoordinate(15, 15)),
      createVertex(asVertexId('h1'), createCoordinate(30, 15)),
      createVertex(asVertexId('h2'), createCoordinate(45, 15)),
      createVertex(asVertexId('h3'), createCoordinate(45, 45)),
      createVertex(asVertexId('h4'), createCoordinate(15, 45)),
    ];
    const outerRing = (outer.feature as LeafFeature).shape.rings[0]!;
    const holed: LeafFeature = {
      ...(outer.feature as LeafFeature),
      shape: createShape([outerRing, createHoleRing(asRingId('r-hole'), rim.map((v) => v.id), outerRing.id)]),
    };
    const before = project([history('a', [{ year: 1000, features: [holed], vertices: [...outer.vertices, ...rim] }])]);
    const after = addEnclaveAt(before, 'a', 1150, [[30, 30], [15, 15, 'h0'], [45, 15, 'h2']]);
    const rings = ringsAt(after, 'a', 1150);
    expect(rings[2]).toEqual(['n0: 30,30', 'h0: 15,15', 'h1: 30,15', 'h2: 45,15']);
    expect(rings.slice(0, 2)).toEqual(ringsAt(before, 'a', 1000));
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });
});
