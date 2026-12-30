import { describe, expect, it } from 'vitest';
import { isDirectDomainLeaf, FEATURE_KIND } from '../domain/feature';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import type { AddSnapshot } from '../domain/add/index';
import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId } from '../domain/ids';
import { createLiveAddBinding, createLiveAffiliationBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, aggOf, hist, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildChangeStartIntent } from './property/index';

type Corner = readonly [id: string, lon: number, lat: number];

/** 両端とも -180 度で記録した普通の輪。 */
const SEAM_TO_SEAM: Corner[] = [
  ['a0', -180, -70], ['a1', -90, -70], ['a2', 0, -70], ['a3', 90, -70], ['a4', -180, -70],
  ['a5', -180, -90], ['a6', 90, -90], ['a7', 0, -90], ['a8', -90, -90], ['a9', -180, -90],
];
/** 東の端を経度 179.99999 度で止めた面。 */
const SHORT_OF_SEAM: Corner[] = SEAM_TO_SEAM.map(([id, lon, lat]) =>
  id === 'a4' || id === 'a5' ? [id, 179.99999, lat] : [id, lon, lat],
);
/** 外周が a0 と a5 を 2 回ずつ参照している面（この検査が入る前に記録された形）。 */
const ALREADY_REVISITING = ['a5', 'a8', 'a7', 'a6', 'a5', 'a0', 'a3', 'a2', 'a1', 'a0'];

const CHILD: Corner[] = [['b0', 0, -88], ['b1', 1, -88], ['b2', 1, -87], ['b3', 0, -87]];

const faceA = (corners: readonly Corner[], ring: readonly string[] = corners.map((c) => c[0])) =>
  hist('A', [{ year: 0, features: [leafOf('A', ring)], vertices: verts(corners.filter((c) => ring.includes(c[0]))) }]);

/** 面 A を上位領域にして、A の中に下位領域 B を追加する。 */
function addChildUnder(root: DomainRoot, child = CHILD, id = 'B', year = 100): ProcessResult<DomainRoot> {
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  });
  const snapshot: AddSnapshot = {
    feature: leafOf(id, child.map((c) => c[0]), { parent: 'A' }),
    vertices: verts(child),
    sharedCandidateIds: new Map(),
  };
  return binding.startProcess(createEditProposal(F(id), Y(year), snapshot));
}

/** 面 A から離れた所にある面 C。 */
const APART: Corner[] = [['c0', 0, 0], ['c1', 10, 0], ['c2', 10, 10], ['c3', 0, 10]];
const faceC = hist('C', [{ year: 0, features: [leafOf('C', APART.map((c) => c[0]))], vertices: verts(APART) }]);

/** 面 C を、面 A の下位領域にする所属変更。 */
function moveUnder(root: DomainRoot): ProcessResult<DomainRoot> {
  const planned = buildAffiliationProposalForTargets(featuresAt(root, Y(100)), [F('C')], parentExisting(F('A')), {
    idState: createIdGeneratorState(1, 0),
    now: () => 1,
    vertexStore: verticesAt(root, Y(100)),
  });
  if (planned.status !== 'proposal') throw new Error('所属変更の提案を作れない');
  let n = 0;
  const binding = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  });
  return binding.startProcess(toAffiliationEditProposal(planned.proposal, Y(100)));
}

const anyRingRevisits = (root: DomainRoot): boolean =>
  [...shapesAt(root, Y(100)).values()].some((rings) => rings.some((ring) => new Set(ring.map((v) => v.id)).size !== ring.length));

function delayChild(root: DomainRoot): DomainRoot {
  const anchor = root.histories.find((h) => h.featureId === F('B'))!.series.entries[0]!.anchor;
  let n = 0;
  const started = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv${String(++n)}`),
    nextRingId: () => asRingId(`ir${String(++n)}`),
  }).start(buildChangeStartIntent(F('B'), anchor.id, Y(200)));
  if (!started.ok) throw new Error(started.reason.code);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(started.result.status);
  return reopen(started.result.state);
}

describe('1 つの輪が同じ頂点を 2 回参照する形を、新しく作らない（B665）', () => {
  it.each(['追加', '所属変更', '直轄領への追加', '国がない年の直轄領への追加'])('%sで帯を一周につないでも隣と同じ頂点を引く', (operation) => {
    for (const ends of [['a4'], ['a0'], ['a0', 'a4']]) {
      const neighbours = ends.map((end) => {
        const east = end === 'a4';
        const id = east ? 'E' : 'W';
        const corners: Corner[] = [[end, -180, -70], [id + '1', east ? 170 : -170, -70], [id + '2', east ? 170 : -170, -60]];
        return hist(id, [{ year: 0, features: [leafOf(id, corners.map(([v]) => v))], vertices: verts(corners) }]);
      });
      const parents = operation === '直轄領への追加' ? [
        hist('A', [{ year: 0, features: [aggOf('A')], vertices: [] }]),
        hist('D', [{ year: 0, features: [leafOf('D', SEAM_TO_SEAM.map(([v]) => v), { parent: 'A', directDomain: true })], vertices: verts(SEAM_TO_SEAM) }]),
      ] : operation === '国がない年の直轄領への追加' ? [
        hist('P', [{ year: 0, end: 50, features: [aggOf('P')], vertices: [] }]),
        hist('A', [{ year: 0, features: [leafOf('A', SEAM_TO_SEAM.map(([v]) => v), { parent: 'P', directDomain: true })], vertices: verts(SEAM_TO_SEAM) }]),
      ] : [faceA(SEAM_TO_SEAM)];
      const root = project([...parents, ...neighbours, faceC]);
      const result = operation === '所属変更' ? moveUnder(root) : addChildUnder(root, CHILD.slice(0, 3));
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
      const saved = reopen(result.state);
      expect(shapesAt(saved, Y(0))).toEqual(shapesAt(root, Y(0)));
      const direct = featuresAt(saved, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
      const ids = direct.shape.rings.flatMap((r) => r.vertexIds);
      for (const end of ends) {
        const id = shapesAt(saved, Y(100)).get(end === 'a4' ? 'E' : 'W')![0]![0]!.id;
        if (ends.length === 1) expect(id).toBe(end);
        expect(ids).toContain(id);
      }
      expect(anyRingRevisits(saved)).toBe(false);
    }
  });

  it.each(['追加', '所属変更'])('%sより新しい年から東端を共有する隣の番号も残す', (operation) => {
    const shifted = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon + 37, lat]);
    const neighbour: Corner[] = [['a4', -143, -70], ['n1', -153, -70], ['n2', -153, -60]];
    const root = project([faceA(shifted), faceC, hist('N', [
      { year: 150, features: [leafOf('N', neighbour.map(([id]) => id))], vertices: verts(neighbour) },
    ])]);
    const result = operation === '追加' ? addChildUnder(root) : moveUnder(root);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const saved = reopen(result.state);
    const direct = featuresAt(saved, Y(150)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(direct.shape.rings.flatMap((r) => r.vertexIds)).toContain('a4');
    expect(shapesAt(saved, Y(150)).get('N')).toEqual(shapesAt(root, Y(150)).get('N'));
  });

  it('一周の形が終わった後の年に隣の土地が変わる付け替えなら、確定しない', () => {
    const later = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, id === 'a0' ? -175 : lon, lat]);
    const west: Corner[] = [['a0', -180, -70], ['w1', -170, -65], ['w2', -170, -60]];
    const westLater = west.map(([id, lon, lat]): Corner => [id, id === 'a0' ? -175 : lon, lat]);
    const east: Corner[] = [['a4', -180, -70], ['e1', 170, -65], ['e2', 170, -60]];
    const at = (id: string, year: number, corners: readonly Corner[]) =>
      ({ year, features: [leafOf(id, corners.map(([v]) => v))], vertices: verts(corners) });
    const root = project([
      hist('A', [at('A', 0, SEAM_TO_SEAM), at('A', 200, later)]),
      hist('W', [at('W', 0, west), at('W', 200, westLater)]),
      hist('E', [at('E', 0, east), at('E', 200, east)]),
      faceC,
    ]);
    expect(addChildUnder(root).status).toBe(PROCESS_STATUS.Rejected);
    expect(moveUnder(root).status).toBe(PROCESS_STATUS.Rejected);
  });

  it('隣の同じ輪が両端を使い、片方へ付け替えられないときは共有を外して確定しない', () => {
    const north = SEAM_TO_SEAM.map(([id, lon, lat]): Corner =>
      lat === -70 ? [id, lon, lat] : ['n' + id, lon, -60]);
    const root = project([faceA(SEAM_TO_SEAM), faceC, hist('N', [
      { year: 150, features: [leafOf('N', north.map(([id]) => id))], vertices: verts(north) },
    ])]);
    expect(addChildUnder(root).status).toBe(PROCESS_STATUS.Rejected);
    expect(moveUnder(root).status).toBe(PROCESS_STATUS.Rejected);
  });

  it.each(['追加', '所属変更', '辺の途中だけ重なる帯'])('%sのときも湾をまたぐ追加で親の土地を広げない', (operation) => {
    const partial = operation === '辺の途中だけ重なる帯';
    const bay = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon,
      id === 'a2' ? -80 : partial && id === 'a4' ? -71 : partial && id === 'a5' ? -88 : Math.max(-89, lat)]);
    let root = project([faceA(bay), faceC]);
    if (!partial) {
      const first = operation === '追加' ? addChildUnder(root) : moveUnder(root);
      if (first.status !== PROCESS_STATUS.Committed) throw new Error(first.status);
      root = reopen(first.state);
    }
    const added = addChildUnder(root, [
      ['e0', -45, -85], ['e1', 45, -85], ['e2', 45, -76], ['e3', -45, -76],
    ], 'E', 200);
    expect(added.status).toBe(PROCESS_STATUS.Rejected);
  });

  it.each([-90, -89])('湾をまたぐ子を追加して上位領域を広げる形は確定しない（南端 %i 度）', (south) => {
    const bay = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon, id === 'a2' ? -80 : Math.max(south, lat)]);
    const direct = leafOf('D', bay.map(([id]) => id), { parent: 'A', directDomain: true });
    const grouped = project([
      hist('A', [{ year: 0, features: [aggOf('A')], vertices: [] }]),
      hist('D', [{ year: 0, features: [direct], vertices: verts(bay) }]),
    ]);
    for (const root of [grouped, project([faceA(bay)])]) {
      const added = addChildUnder(root, [
        ['b0', -45, -85], ['b1', 45, -85], ['b2', 45, -76], ['b3', -45, -76],
      ]);
      expect(added.status).toBe(PROCESS_STATUS.Rejected);
      expect(addChildUnder(root, APART).status).toBe(PROCESS_STATUS.Committed);
    }
  });

  it.each([-90, -89])('子の開始年を新しくすると、親の東西の端が別々の頂点に戻る（南端 %i 度）', (south) => {
    const coast = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon, Math.max(south, lat)]);
    const added = addChildUnder(project([faceA(coast)]));
    if (added.status !== PROCESS_STATUS.Committed) throw new Error(added.status);
    const root = reopen(added.state);
    const saved = delayChild(root);
    expect(shapesAt(saved, Y(100)).get('A')).toEqual(shapesAt(root, Y(0)).get('A'));
    expect(anyRingRevisits(saved)).toBe(false);
    expect(shapesAt(saved, Y(200)).get('B')).toEqual(shapesAt(root, Y(100)).get('B'));
  });

  it('土地を返す年に東西の端がどちらも別の位置で使われていれば、両端に別々の新しい番号を振る', () => {
    // B が全域を覆う。輪の始点をずらして、返す土地にも元の端の位置に頂点がないようにする。
    const child = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => ['b' + id, lon + 45, lat]);
    const apart: Corner[] = [['a0', 0, 0], ['a4', 10, 0], ['c2', 10, 10]];
    const root = project([
      hist('A', [
        { year: 0, features: [leafOf('A', SEAM_TO_SEAM.map(([v]) => v))], vertices: verts(SEAM_TO_SEAM) },
        { year: 100, features: [aggOf('A')], vertices: [] },
      ]),
      hist('B', [{ year: 100, features: [leafOf('B', child.map(([v]) => v), { parent: 'A' })], vertices: verts(child) }]),
      hist('C', [{ year: 100, features: [leafOf('C', apart.map(([v]) => v))], vertices: verts(apart) }]),
    ]);
    const saved = delayChild(root);
    const ring = shapesAt(saved, Y(100)).get('A')![0]!;
    expect(ring.map(({ lon, lat }) => [lon, lat])).toEqual(SEAM_TO_SEAM.map(([, lon, lat]) => [lon, lat]));
    const ends = [ring[0]!.id, ring[4]!.id];
    expect(new Set(ends).size).toBe(2);
    for (const id of ends) expect(['a0', 'a4']).not.toContain(id);
    expect(shapesAt(saved, Y(100)).get('C')).toEqual(shapesAt(root, Y(100)).get('C'));
  });

  it('東の端と西の端が同じ位置で重なる面を上位領域にする下位領域の追加で一周の直轄領を作る', () => {
    const result = addChildUnder(project([faceA(SEAM_TO_SEAM)]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(anyRingRevisits(result.state)).toBe(false);
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(direct.shape.rings[0]!.circlingSide).toBeDefined();
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(7199);
  });

  it('地図の両端をまたぐ子を追加すると、両側から子の土地を引く', () => {
    const result = addChildUnder(project([faceA(SEAM_TO_SEAM)]), [
      ['b0', 175, -84], ['b1', -175, -84], ['b2', -175, -80], ['b3', 175, -80],
    ]);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(direct.shape.rings[0]!.circlingSide).toBeDefined();
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(7160);
    expect(new Set(direct.shape.rings[1]!.vertexIds)).toEqual(new Set(shapesAt(result.state, Y(100)).get('B')![0]!.map(({ id }) => id)));
  });

  it('子を引くと東西の端の辺の途中だけが重なる帯も、一周の直轄領になる', () => {
    const band = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon, id === 'a5' ? -83 : Math.max(lat, -85)]);
    const result = addChildUnder(project([faceA(band)]), [
      ['b0', 170, -75], ['b1', -180, -75], ['b2', -180, -70], ['b3', 170, -70],
    ]);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(5260);
    expect(direct.shape.rings.filter((r) => r.circlingSide !== undefined)).toHaveLength(2);
  });

  it('東西の端が海岸線で触れて離れ、南極の近くで重なる面も、子の分だけ狭くなる', () => {
    const corners: Corner[] = [
      ['a0', -180, -60], ['a1', -90, -70], ['a2', 0, -58], ['a3', 90, -68], ['a4', -180, -60],
      ['d', 170, -75], ['e', -180, -80], ...SEAM_TO_SEAM.slice(5),
    ];
    const before = project([faceA(corners)]);
    const result = addChildUnder(before);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(9259);
  });

  it('両端が一点で接する親は、両端の頂点を直轄領に別々に引き継ぐ', () => {
    const corners = SEAM_TO_SEAM.filter(([id]) => id !== 'a5' && id !== 'a9')
      .map(([id, lon, lat]): Corner => [id, lon, lon === -180 ? -80 : Math.max(-89, lat)]);
    const result = addChildUnder(project([faceA(corners)]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    const ids = direct.shape.rings[0]!.vertexIds;
    for (const [end, neighbor] of [['a0', 'a1'], ['a4', 'a3']] as const) {
      const i = ids.indexOf(asVertexId(end));
      expect(i, JSON.stringify(direct.shape)).toBeGreaterThanOrEqual(0);
      expect([ids.at(i - 1), ids[(i + 1) % ids.length]]).toContain(asVertexId(neighbor));
    }
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(5129);
  });

  it('東の端を経度 179.99999 度で止めた面を上位領域にする下位領域の追加は、確定する', () => {
    const result = addChildUnder(project([faceA(SHORT_OF_SEAM)]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(anyRingRevisits(result.state)).toBe(false);
  });

  it('もとから同じ頂点を 2 回参照している面を上位領域にする下位領域の追加は、確定する（新しく増やしていない）', () => {
    const result = addChildUnder(project([faceA(SEAM_TO_SEAM, ALREADY_REVISITING)]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('東の端と西の端が同じ位置で重なる面を上位領域にする所属変更で一周の直轄領を作る', () => {
    const result = moveUnder(project([faceA(SEAM_TO_SEAM), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(anyRingRevisits(result.state)).toBe(false);
    const direct = featuresAt(result.state, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf).find(isDirectDomainLeaf)!;
    expect(direct.shape.rings[0]!.circlingSide).toBeDefined();
    expect(worldAreaDeg2(resolveWorldArea(direct.shape, verticesAt(result.state, Y(100)))!)).toBe(7200);
  });

  it('東の端を経度 179.99999 度で止めた面を上位領域にする所属変更は、確定する', () => {
    const result = moveUnder(project([faceA(SHORT_OF_SEAM), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(anyRingRevisits(result.state)).toBe(false);
  });

  it('帯を上位領域にする所属変更の後、開き直して両端をまたぐ子を追加できる', () => {
    const band = SEAM_TO_SEAM.map(([id, lon, lat]): Corner => [id, lon, Math.max(-85, lat)]);
    const before = project([faceA(band), faceC]);
    const moved = moveUnder(before);
    expect(moved.status).toBe(PROCESS_STATUS.Committed);
    if (moved.status !== PROCESS_STATUS.Committed) return;
    const added = addChildUnder(reopen(moved.state), [
      ['b0', 170, -84], ['b1', -170, -84], ['b2', -170, -80], ['b3', 170, -80],
    ]);
    expect(added.status).toBe(PROCESS_STATUS.Committed);
    if (added.status !== PROCESS_STATUS.Committed) return;
    const saved = reopen(added.state);
    const leaves = featuresAt(saved, Y(100)).filter((f) => f.kind === FEATURE_KIND.Leaf);
    const direct = leaves.find(isDirectDomainLeaf)!;
    expect(direct.shape.rings.filter((r) => r.circlingSide !== undefined)).toHaveLength(2);
    const store = verticesAt(saved, Y(100));
    const rest = resolveWorldArea(direct.shape, store)!;
    const child = resolveWorldArea(leaves.find((f) => f.id === F('B'))!.shape, store)!;
    expect(worldAreaDeg2(rest)).toBe(5320);
    expect(worldAreaDeg2(child)).toBe(80);
    expect(worldOverlapDeg2(rest, child)).toBe(0);
    const original = resolveWorldArea(leafOf('A', band.map(([id]) => id)).shape, verticesAt(before, Y(100)))!;
    expect(sameWorldLand([...rest, ...child], original)).toBe(true);
  });

  it('もとから同じ頂点を 2 回参照している面を上位領域にする所属変更は、確定する（新しく増やしていない）', () => {
    const result = moveUnder(project([faceA(SEAM_TO_SEAM, ALREADY_REVISITING), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });
});
