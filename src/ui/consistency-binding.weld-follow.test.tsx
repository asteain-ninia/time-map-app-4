// 重なりの板で削った面を相手の頂点へ揃えるとき、相手の頂点が後の年に動くなら、削った面も **その年から一緒に動く**
// （所有者の裁定 2026-11-08 午後。利用者が自分で吸着したのと同じ扱い）。
//
// 直す前は、相手の頂点が後の年に動くなら別の id で同じ場所に置いていた（`withoutVerticesMovingAfter`）。
// 相手と一緒に動かないので、後の年に隙間か重なりができた。新しい決まりでは相手の id を共有し、後の年は
// 相手の動いた先の座標で持つ。「先に削ってから後の年に相手の頂点を動かした」記録（共有頂点の移動が
// 一緒に動かす）と同じ形になる。一緒に動いた結果の重なりは今までの確定の検査（重なりの板）に乗せる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import {
  PROCESS_STATUS,
  createEditProposal,
  type Conflict,
  type ProcessResult,
} from '../domain/consistency/index';
import type { AddSnapshot } from '../domain/add/proposal';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { multiPolygonAreaKm2 } from '../domain/geo/geodesy';
import { createGeoParams } from '../domain/geo/geo-params';
import { buildForest } from '../domain/hierarchy/forest';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { detectTerminalOverlaps } from '../domain/spatial/index';
import { extractTerminalShapes } from '../domain/spatial/terminals';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding, type DomainRoot } from './consistency-binding';
import { featuresAt, verticesAt } from './live-lookup';
import { ringShapeViolationsIntroduced } from './ring-hierarchy-gate';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Corner = readonly [id: string, lon: number, lat: number];
interface Piece {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
const face = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });
const history = (owner: string, year: number, piece: Piece): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: [
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), {
          features: [piece.feature],
          vertices: createVertexStore(piece.vertices),
        }),
        timePointYear(year),
      ),
    ],
  },
});
const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: {
    calendarId: 'gregorian',
    geo: createGeoParams(40000, 0.0034),
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});

const ADD_YEAR = timePointYear(2000);

/** 「頂点」の道具で頂点を動かす確定（形はそのまま、体だけ）。 */
function move(root: DomainRoot, piece: Piece, year: number, bodies: readonly Vertex[]): DomainRoot {
  const snapshot: FeatureSnapshot = { feature: piece.feature, vertices: bodies };
  return applyEditProposal(root, createEditProposal(piece.feature.id, timePointYear(year), snapshot), calendar);
}

function addProposal(piece: Piece) {
  const snapshot: AddSnapshot = {
    feature: piece.feature,
    vertices: piece.vertices,
    sharedCandidateIds: new Map<VertexId, FeatureId>(),
  };
  return createEditProposal(piece.feature.id, ADD_YEAR, snapshot);
}

function bindingFor(root: DomainRoot) {
  let n = 0;
  return createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  });
}

/** 面 `piece` を足して板を出し、相手を全部優先にして削る。 */
function addAndTrim(root: DomainRoot, piece: Piece): {
  readonly conflicts: readonly Conflict[];
  readonly result: ProcessResult<DomainRoot>;
} {
  const proposal = addProposal(piece);
  const binding = bindingFor(root);
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
  const result = binding.applyResolutionsFor(proposal)(
    first.conflicts.map((c) => {
      const other = [c.a, c.b].find((p) => p.featureId !== piece.feature.id);
      if (other === undefined) throw new Error('相手が居ない');
      return { conflictId: c.id, priorityFeatureId: other.featureId, adjustFeatureId: piece.feature.id };
    }),
  );
  return { conflicts: first.conflicts, result };
}

function committed(result: ProcessResult<DomainRoot>) {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result;
}

/** 開き直したときの検査（保存して読み直してから見る）。 */
function issuesAfterReload(root: DomainRoot): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}`,
  );
}

/** 記録の形（履歴ごとの錨の開始・終わり・id、地物が引く id の並び、頂点の体）。比べるための写し。 */
function recordOf(root: DomainRoot) {
  return [...root.histories]
    .sort((a, b) => String(a.featureId).localeCompare(String(b.featureId)))
    .map((h) => ({
      feature: String(h.featureId),
      entries: h.series.entries.map((e) => ({
        start: e.start.year,
        end: e.end?.year ?? null,
        anchor: String(e.anchor.id),
        features: e.anchor.snapshot.features.map((f) => [String(f.id), ...referencedVertexIds(f).map(String)]),
        vertices: [...e.anchor.snapshot.vertices.byId.values()]
          .map((b) => `${String(b.id)}@${String(b.coordinate.lon)},${String(b.coordinate.lat)}`)
          .sort(),
      })),
    }));
}

/** その年のその地物の、頂点の id と座標の並び。 */
function citedAt(root: DomainRoot, owner: string, year: number): readonly string[] {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') return [];
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(owner))!;
  return referencedVertexIds(f).map((id) => {
    const c = getVertex(r.entry.anchor.snapshot.vertices, id)?.coordinate;
    return `${String(id)}@${String(c?.lon)},${String(c?.lat)}`;
  });
}
const startsOf = (root: DomainRoot, owner: string): readonly number[] =>
  root.histories.find((h) => h.featureId === asFeatureId(owner))!.series.entries.map((e) => e.start.year);

/** その年に重なっている面の組。 */
function overlapsAt(root: DomainRoot, year: number): readonly string[] {
  const t = timePointYear(year);
  const terminals = extractTerminalShapes(buildForest(featuresAt(root, t)), verticesAt(root, t));
  return detectTerminalOverlaps(terminals).map((p) => `${String(p.a)}-${String(p.b)}`);
}

/** その年のその面の面積（km²）。 */
function areaAt(root: DomainRoot, owner: string, year: number): number {
  const t = timePointYear(year);
  const f = featuresAt(root, t).find((x) => x.id === asFeatureId(owner));
  if (f === undefined || f.kind !== 'leaf') return Number.NaN;
  const shape = resolveLeafShape(f.shape, verticesAt(root, t));
  return shape === undefined ? Number.NaN : multiPolygonAreaKm2(shape, root.settings.geo);
}

// 甲（K）: 0 年の四角（0〜10）。右上の角 k1 が削った面と共有になる。
const K = face('K', [['k0', 0, 10], ['k1', 10, 10], ['k2', 10, 0], ['k3', 0, 0]]);
// 乙（Z）: 甲の右上の 4 分の 1 に重なる四角（5〜15）。削ると L 字になり、角に甲の k1 を持つ。
const Z = face('Z', [['z0', 5, 5], ['z1', 15, 5], ['z2', 15, 15], ['z3', 5, 15]]);

describe('重なりの板で削った面は、相手の頂点が後の年に動けば一緒に動く（所有者の裁定 2026-11-08）', () => {
  it('相手の角が 3000 年に内側へ動く: 先に削ってから動かした記録と同じになり、3000 年から相手の角の id を動いた座標で持つ', () => {
    const k0 = project([history('K', 0, K)]);
    // 先に削ってから、後の年に相手の角を動かす（共有頂点の移動が一緒に動かす）。
    const forward = move(committed(addAndTrim(k0, Z).result).state, K, 3000, [v('k1', 9, 9)]);
    // 先に後の年で相手の角を動かしてから、前の年に足して削る。
    const moved = move(k0, K, 3000, [v('k1', 9, 9)]);
    const trimmed = addAndTrim(moved, Z);
    const reverse = committed(trimmed.result).state;

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'Z')).toEqual([2000, 3000]);
    expect(citedAt(reverse, 'Z', 2000)).toContain('k1@10,10');
    expect(citedAt(reverse, 'Z', 3000)).toContain('k1@9,9');
    expect(overlapsAt(reverse, 2000)).toEqual([]);
    expect(overlapsAt(reverse, 3000)).toEqual([]);
    expect(issuesAfterReload(reverse)).toEqual([]);
    // 相手の記録には触らない。取り消し 1 回で元に戻る。
    expect(reverse.histories.find((h) => h.featureId === asFeatureId('K'))).toBe(
      moved.histories.find((h) => h.featureId === asFeatureId('K')),
    );
    expect(committed(trimmed.result).command.undo(reverse).state).toBe(moved);
  });

  it('相手の角が 3000 年に外側へ動き、一緒に動いた削った面が相手と重なる: 同じ解決の中で 3000 年も削り、黙って重なった記録を作らない', () => {
    const moved = move(project([history('K', 0, K)]), K, 3000, [v('k1', 11, 11)]);
    const trimmed = addAndTrim(moved, Z);
    const after = committed(trimmed.result).state;

    expect(citedAt(after, 'Z', 2000)).toContain('k1@10,10');
    expect(citedAt(after, 'Z', 3000)).toContain('k1@11,11');
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(overlapsAt(after, 3000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(committed(trimmed.result).command.undo(after).state).toBe(moved);
  });

  it('相手が 2 つで別々の年に動く（何段にもなる解決）: どちらの年もそれぞれの相手の動いた座標で持ち、どの年も重ならず、開き直しても何も言わない', () => {
    // 丙（H）: 乙の右上に重なる四角（12〜22, 12〜22）。左下の角 h0 が 2500 年に内側へ動く。
    const H = face('H', [['h0', 12, 12], ['h1', 22, 12], ['h2', 22, 22], ['h3', 12, 22]]);
    const base = project([history('K', 0, K), history('H', 0, H)]);
    const edits = (root: DomainRoot): DomainRoot =>
      move(move(root, H, 2500, [v('h0', 13, 13)]), K, 3000, [v('k1', 9, 9)]);
    const forward = edits(committed(addAndTrim(base, Z).result).state);
    const moved = edits(base);
    const trimmed = addAndTrim(moved, Z);
    expect(trimmed.conflicts.map((c) => c.id).sort()).toEqual(['H__Z', 'K__Z']);
    const reverse = committed(trimmed.result).state;

    for (const year of [2000, 2500, 3000]) {
      expect(overlapsAt(reverse, year)).toEqual([]);
      expect(overlapsAt(forward, year)).toEqual([]);
    }
    // 2000 年と 2500 年の形は同じ。3000 年は違ってよい: 先に動かした順では、甲の後追いで挿した 3000 年の錨を
    // 丙の解決がその年の丙の形で削り直す（削りは次の錨まで効き、途中の錨はその年の相手で削る。B153）ので、
    // 丙の角が動いた後の境界に沿う。先に削った順では 2000 年の切り口の角がそのまま残り、丙との間に隙間が残る。
    // どちらも重ならず、記録は食い違わない。
    for (const year of [2000, 2500]) expect(areaAt(reverse, 'Z', year)).toBeCloseTo(areaAt(forward, 'Z', year), 6);
    expect(areaAt(reverse, 'Z', 3000)).toBeGreaterThan(areaAt(forward, 'Z', 3000));
    expect(citedAt(reverse, 'Z', 2000)).toEqual(expect.arrayContaining(['k1@10,10', 'h0@12,12']));
    expect(citedAt(reverse, 'Z', 2500)).toEqual(expect.arrayContaining(['k1@10,10', 'h0@13,13']));
    expect(citedAt(reverse, 'Z', 3000)).toEqual(expect.arrayContaining(['k1@9,9', 'h0@13,13']));
    expect(issuesAfterReload(reverse)).toEqual([]);
    expect(issuesAfterReload(forward)).toEqual([]);
    expect(committed(trimmed.result).command.undo(reverse).state).toBe(moved);
  });

  it('相手の角が 3000 年に削った面を突き抜けて動く: 3000 年は相手のその年の形で削り直し、交わらない輪で確定する', () => {
    // k1 が (16,16) へ動くと、一緒に動いた L 字の辺 (5,10)–k1 は辺 (15,15)–(5,15) と交わるが、甲がその年に
    // 乙と重なるので同じ解決の中で 3000 年も削り、確定する形は交わらない。
    const moved = move(project([history('K', 0, K)]), K, 3000, [v('k1', 16, 16)]);
    const trimmed = addAndTrim(moved, Z);
    const after = committed(trimmed.result).state;
    expect(overlapsAt(after, 3000)).toEqual([]);
    expect(ringShapeViolationsIntroduced(moved, after)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('相手の角が 3000 年に削った面の外へ抜けて重なりが終わる: 削りは重なりの終わる年で止まり（B153）、3000 年からは自分の形に戻るので一緒に動かない', () => {
    // 甲は細い三角で、頂点 k1 が 3000 年に (32,14) へ動く。乙は k1 を囲む凧形で、削ると k1 を角に持つ。
    // 3000 年の甲は乙と重ならないので、重なりの期間は 3000 年で終わり、削る前に乙の系列を 3000 年で割る。
    // 3000 年の錨は削る前の形（自分の頂点だけ）なので、k1 の動きに追う頂点が無い。
    const Kthin = face('K', [['k1', 10, 10], ['k2', 34, -20], ['k3', 30, -20]]);
    const Zkite = face('Z', [['z0', 7, 9], ['z1', 20, 20], ['z2', 30, 10], ['z3', 20, 8]]);
    const moved = move(project([history('K', 0, Kthin)]), Kthin, 3000, [v('k1', 32, 14)]);
    const trimmed = addAndTrim(moved, Zkite);
    expect(trimmed.conflicts.map((c) => (c.time.kind === 'range' ? c.time.spans.map((s) => s.until?.year ?? null) : []))).toEqual([[3000]]);
    const after = committed(trimmed.result).state;
    expect(startsOf(after, 'Z')).toEqual([2000, 3000]);
    expect(citedAt(after, 'Z', 2000)).toContain('k1@10,10');
    expect(citedAt(after, 'Z', 3000)).toEqual(['z0@7,9', 'z1@20,20', 'z2@30,10', 'z3@20,8']);
    expect(overlapsAt(after, 3000)).toEqual([]);
    expect(ringShapeViolationsIntroduced(moved, after)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('相手の頂点が後の年に動かないなら、今までどおり 1 本の錨で相手の角を共有する', () => {
    const root = project([history('K', 0, K)]);
    const after = committed(addAndTrim(root, Z).result).state;
    expect(startsOf(after, 'Z')).toEqual([2000]);
    expect(citedAt(after, 'Z', 2000)).toContain('k1@10,10');
    expect(issuesAfterReload(after)).toEqual([]);
  });
});
