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
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  referencedVertexIds,
  type Feature,
} from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../domain/geo/geodesy';
import { buildForest } from '../domain/hierarchy/forest';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import {
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  projectsEqual,
  serialize,
  type FeatureHistory,
} from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { detectTerminalOverlaps } from '../domain/spatial/index';
import { extractTerminalShapes } from '../domain/spatial/terminals';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { buildChangeStartIntent, buildSetEndIntent } from './property/index';
import { preSave } from './fixtures-vanish-shape';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { featuresAt, verticesAt } from './live-lookup';
import { RING_BREAK, ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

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
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});

const ADD_YEAR = 2000;

/** 「頂点」の道具で頂点を動かす確定（形はそのまま、体だけ）。 */
function move(root: DomainRoot, piece: Piece, year: number, bodies: readonly Vertex[]): DomainRoot {
  const snapshot: FeatureSnapshot = { feature: piece.feature, vertices: bodies };
  return applyEditProposal(root, createEditProposal(piece.feature.id, timePointYear(year), snapshot), calendar);
}

function addProposal(piece: Piece, year = ADD_YEAR) {
  const snapshot: AddSnapshot = {
    feature: piece.feature,
    vertices: piece.vertices,
    sharedCandidateIds: new Map<VertexId, FeatureId>(),
  };
  return createEditProposal(piece.feature.id, timePointYear(year), snapshot);
}

/**
 * `prefix` は新しく作る頂点と輪の id の接頭辞（1 つの筋で何度も削るときに、別の削りと id が
 * 重複しないようにする）。
 */
function bindingFor(root: DomainRoot, prefix = 'new') {
  let n = 0;
  return createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${prefix}-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`${prefix}-r-${String((n += 1))}`),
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
  const result = applyToEnd(binding, proposal)(
    first.conflicts.map((c) => {
      const other = [c.a, c.b].find((p) => p.featureId !== piece.feature.id);
      if (other === undefined) throw new Error('相手が居ない');
      return { conflictId: c.id, priorityFeatureId: other.featureId, adjustFeatureId: piece.feature.id };
    }),
  );
  return { conflicts: first.conflicts, result };
}

/** 面 `piece` を `year` 年に足して板を出し、足した面を全部優先にして、前から居る相手を削る。 */
function addAndTrimOthers(root: DomainRoot, piece: Piece, year: number): ProcessResult<DomainRoot> {
  const proposal = addProposal(piece, year);
  const binding = bindingFor(root, `new-${String(piece.feature.id)}`);
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
  return applyToEnd(binding, proposal)(
    first.conflicts.map((c) => {
      const other = [c.a, c.b].find((p) => p.featureId !== piece.feature.id);
      if (other === undefined) throw new Error('相手が居ない');
      return { conflictId: c.id, priorityFeatureId: piece.feature.id, adjustFeatureId: other.featureId };
    }),
  );
}

function committed(result: ProcessResult<DomainRoot>) {
  if (result.status !== PROCESS_STATUS.Committed) {
    const pending = result.status === PROCESS_STATUS.ConflictsPending ? result.conflicts.map((c) => c.id).join(',') : '';
    throw new Error(`確定しない: ${result.status} ${pending}`);
  }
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

/** 面積を比べるための測地の値（比べるのは面積どうしなので、値そのものは結果に効かない）。 */
const AREA_GEO = createGeoParams(40075, 0);

/** その年のその面の面積（km²）。 */
function areaAt(root: DomainRoot, owner: string, year: number): number {
  const t = timePointYear(year);
  const f = featuresAt(root, t).find((x) => x.id === asFeatureId(owner));
  if (f === undefined || f.kind !== 'leaf') return Number.NaN;
  const shape = resolveLeafShape(f.shape, verticesAt(root, t));
  return shape === undefined ? Number.NaN : multiPolygonAreaKm2(shape, AREA_GEO);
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
    // 相手の記録は錨が増えない（B368）。乙の削った角 (5,10)・(10,5) は甲の北と東の辺の途中に乗るので、甲は 0 年の錨に
    // その角を同じ id の頂点として持つ（共有頂点。B198。一直線上の頂点なので、削る前の年に入っても形は同じ）。3000 年の
    // 甲の記録（k1 を動かした錨）は、辺の端が動いているので触らない。取り消し 1 回で元に戻る。
    expect(startsOf(reverse, 'K')).toEqual([0, 3000]);
    const zCorners = citedAt(reverse, 'Z', 2000).filter((c) => /@(5,10|10,5)$/.test(c));
    expect(zCorners).toHaveLength(2);
    for (const c of zCorners) {
      expect(citedAt(reverse, 'K', 2000)).toContain(c);
      expect(citedAt(reverse, 'K', 1000)).toContain(c);
    }
    expect(citedAt(reverse, 'K', 3000)).toEqual(citedAt(moved, 'K', 3000));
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
    // 両方の相手を引いてから角の動きをまとめて反映するので、3000 年も同じ土地になる。
    for (const year of [2000, 2500, 3000]) expect(areaAt(reverse, 'Z', year)).toBeCloseTo(areaAt(forward, 'Z', year), 6);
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
    // 3000 年の錨は削る前の形（自分の頂点だけ）なので、k1 の動きに追従する頂点が無い。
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

// B196（横断レビューのお手紙 2026-11-21 の指摘 1）: 既存の面を板で削ると、その面が元から共有していた頂点まで
// 後追いの候補に入り、判定から自分の記録が外れていた。そのため、隣が後の年に削られて落としただけの頂点を「付け
// 替え」と見なしていた。後追いするのは、この削りで新しく参照するようになった相手の頂点だけである。
describe('前から居る面を板で削っても、元から共有していた頂点は後の年に付け替わらない（B196）', () => {
  // 戊（F, 左）と己（N, 右）は 0 年から辺 p–v–q を共有する。
  const F = face('F', [['f0', 0, 0], ['q', 10, 0], ['v', 10, 5], ['p', 10, 10], ['f1', 0, 10]]);
  const N = face('N', [['q', 10, 0], ['n1', 20, 0], ['n2', 20, 10], ['p', 10, 10], ['v', 10, 5]]);
  // 庚（P）: 3000 年に N の角 p と q へ吸着して、N の中へ突き出す三角。板で P を優先にし、N を削る（N から v が落ちる）。
  // P の辺 q–p は v を通るので、追加の確定が v を P の輪へ入れる（B324 の C-3）。N が v を落とした後も、v は F と P の
  // 共有頂点で、F の辺の途中にも P の辺の途中にも乗らない。
  const P = face('P', [['p', 10, 10], ['y', 13, 5], ['q', 10, 0]]);
  // 辛（Z）: 2000 年に F の左下の隅（v から遠い所）に重なる四角。板で Z を優先にし、F を削る。
  const Zc = face('Z', [['z0', -5, -5], ['z1', 3, -5], ['z2', 3, 3], ['z3', -5, 3]]);
  const trimN = (root: DomainRoot): DomainRoot => committed(addAndTrimOthers(root, P, 3000)).state;
  const trimF = (root: DomainRoot): DomainRoot => committed(addAndTrimOthers(root, Zc, 2000)).state;

  it('後の年に隣を削ってから前の年に自分を削る: 3000 年も v を引き、錨は増えず、どの年も重ならない（逆の順と同じ記録）', () => {
    const base = project([history('F', 0, F), history('N', 0, N)]);
    const nTrimmed = trimN(base);
    expect(citedAt(nTrimmed, 'N', 3000).map((s) => s.split('@')[0])).not.toContain('v');
    const forward = trimF(nTrimmed);
    const reverse = trimN(trimF(base));

    expect(startsOf(forward, 'F')).toEqual([0, 2000]);
    expect(citedAt(forward, 'F', 3000)).toContain('v@10,5');
    expect(citedAt(forward, 'P', 3000)).toEqual(['p@10,10', 'y@13,5', 'q@10,0', 'v@10,5']);
    for (const year of [2000, 3000]) expect(overlapsAt(forward, year)).toEqual([]);
    expect(issuesAfterReload(forward)).toEqual([]);
    expect(recordOf(forward)).toEqual(recordOf(reverse));
  });

  it('自分が後の年に名前だけ変えた錨を持つ: その錨の v も付け替えない', () => {
    const renamed: Piece = {
      feature: createLeafFeature(
        asFeatureId('F'),
        createBasicAttributes('F2', 0, 9999),
        COLOR,
        createShape([createTerritoryRing(asRingId('r-F'), ['f0', 'q', 'v', 'p', 'f1'].map((id) => asVertexId(id)))]),
      ),
      vertices: F.vertices,
    };
    const fHistory: FeatureHistory = {
      featureId: asFeatureId('F'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-F-0'), { features: [F.feature], vertices: createVertexStore(F.vertices) }),
            timePointYear(0),
            timePointYear(3500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-F-3500'), {
              features: [renamed.feature],
              vertices: createVertexStore(renamed.vertices),
            }),
            timePointYear(3500),
          ),
        ],
      },
    };
    const after = trimF(trimN(project([fHistory, history('N', 0, N)])));
    expect(startsOf(after, 'F')).toEqual([0, 2000, 3500]);
    expect(citedAt(after, 'F', 3000)).toContain('v@10,5');
    expect(citedAt(after, 'F', 3500)).toContain('v@10,5');
    expect(citedAt(after, 'P', 3500)).toContain('v@10,5');
    for (const year of [2000, 3000, 3500]) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('隣が後の年に v を自分で削除し、同じ隣に別の頂点を置く（削除した頂点の体は残らない）: それでも v を引き続ける', () => {
    // 己の 3000 年の輪は q, n1, n2, p, w。v を消して、p と q の間に w を置いた形。
    const nRedrawn = face('N', [['q', 10, 0], ['n1', 20, 0], ['n2', 20, 10], ['p', 10, 10], ['w', 12, 5]]);
    const redrawn = move(project([history('F', 0, F), history('N', 0, N)]), nRedrawn, 3000, [v('w', 12, 5)]);
    expect(citedAt(redrawn, 'N', 3000).map((s) => s.split('@')[0])).toEqual(['q', 'n1', 'n2', 'p', 'w']);
    const after = trimF(redrawn);
    expect(startsOf(after, 'F')).toEqual([0, 2000]);
    expect(citedAt(after, 'F', 3000)).toContain('v@10,5');
    for (const year of [2000, 3000]) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: 前から居る面を「頂点」の道具で隣へ押し込んで削ると、新しく共有した隣の角は後の年に一緒に動く（逆の順と同じ記録）', () => {
    // 戊（F2）: 甲の右上に離れた四角。2000 年に左下の角 f0 を (5,5) へ引くと甲に重なる。板で甲を優先にし、F2 を削る。
    // 削った形は甲の角 k1 を角に持つ。k1 は 3000 年に (9,9) へ動く。
    const F2 = face('F2', [['f0', 12, 12], ['f1', 20, 12], ['f2', 20, 20], ['f3', 12, 20]]);
    const pushAndTrim = (root: DomainRoot): DomainRoot => {
      const proposal = createEditProposal(F2.feature.id, timePointYear(2000), {
        feature: F2.feature,
        vertices: [v('f0', 5, 5)],
      } satisfies FeatureSnapshot);
      let n = 0;
      const binding = createLiveShapeEditBinding({
        getRoot: () => root,
        nextVertexId: () => asVertexId(`push-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`push-r-${String((n += 1))}`),
      }, UI_COMMAND_LABEL.VertexMove);
      const first = binding.startProcess(proposal);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
      return committed(
        applyToEnd(binding, proposal)(
          first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('K'), adjustFeatureId: F2.feature.id })),
        ),
      ).state;
    };
    const base = project([history('K', 0, K), history('F2', 0, F2)]);
    const reverse = pushAndTrim(move(base, K, 3000, [v('k1', 9, 9)]));
    const forward = move(pushAndTrim(base), K, 3000, [v('k1', 9, 9)]);

    expect(citedAt(reverse, 'F2', 2000)).toContain('k1@10,10');
    expect(citedAt(reverse, 'F2', 3000)).toContain('k1@9,9');
    expect(startsOf(reverse, 'F2')).toEqual([0, 2000, 3000]);
    for (const year of [2000, 3000]) expect(overlapsAt(reverse, year)).toEqual([]);
    expect(issuesAfterReload(reverse)).toEqual([]);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
  });
});

// 重なりの競合解決で削った面情報の角 d が、同じ座標にある相手の角 e に置き換わったら、利用者が d を e へ吸着したのと
// 同じ確定処理にする（所有者の答え 2026-12-10: 吸着と同じく、d を使っている全部の面情報を e に付け替える）。その年に
// d を参照する面情報を e へ付け替え、より新しい年の錨へも吸着と同じ規則で持ち込み、e のより新しい年の動きに
// 追従させ、吸着したことの記録を残す。線情報・点情報は付け替えない。
describe('競合解決で削った面情報の角を相手の角に揃えたら、その角を使うほかの面情報も付け替える（所有者の答え 2026-12-10）', () => {
  // 四つの面情報が (10,10) で接する。A（左下）と C（右下）は角 d を共有し、D（右上）は同じ座標に別の頂点 e を持つ。
  // B（左上）は 2000 年に D の e と b1 を参照して追加する面情報で、A の上の縁に食い込む（A と重なる）。競合解決で B
  // を優先にして A を削ると、A の角 d は B の角 e に揃う。四つの和は 0〜20 の四角（隙間も重なりも無い）。
  const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
  const C = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
  const D = face('D', [['e', 10, 10], ['c2', 20, 10], ['x', 20, 20], ['b1', 10, 20]]);
  const B = face('B', [['e', 10, 10], ['b1', 10, 20], ['b2', 0, 20], ['b3', 0, 8]]);
  const lineOf = (name: string, list: readonly Corner[]): Piece => ({
    feature: createLineFeature(
      asFeatureId(name),
      createBasicAttributes(name, 0, 9999),
      COLOR,
      list.map(([id]) => asVertexId(id)),
    ),
    vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
  });
  const addAt = (root: DomainRoot, year: number, piece: Piece): DomainRoot =>
    applyAddProposal(
      root,
      createEditProposal(piece.feature.id, timePointYear(year), {
        feature: piece.feature,
        vertices: piece.vertices,
        sharedCandidateIds: new Map<VertexId, FeatureId>(),
      } satisfies AddSnapshot),
      calendar,
    );
  const trimA = (root: DomainRoot): DomainRoot => committed(addAndTrimOthers(root, B, 2000)).state;
  const base = (): DomainRoot => project([history('A', 0, A), history('C', 0, C), history('D', 0, D)]);
  const ids = (root: DomainRoot, owner: string, year: number): readonly string[] =>
    citedAt(root, owner, year).map((s) => s.split('@')[0]!);
  /** その年の面情報の面積の和（km²）。四つの和の外形は年によらず同じなので、和が同じなら隙間も重なりも無い。 */
  const totalArea = (root: DomainRoot, owners: readonly string[], year: number): number =>
    owners.reduce((sum, owner) => sum + areaAt(root, owner, year), 0);
  const MARK = { at: timePointYear(2000), from: asVertexId('d'), to: asVertexId('e') };

  it('C も e を引き（歴史の錨は増えず、0 年の錨から。B368）、吸着したことの記録が 1 つ残る。取り消し・やり直しで記録ごと戻り、開き直しても何も言わない', () => {
    const before = base();
    const result = committed(addAndTrimOthers(before, B, 2000));
    const after = result.state;
    expect(ids(after, 'A', 2000)).toContain('e');
    expect(ids(after, 'A', 2000)).not.toContain('d');
    expect(citedAt(after, 'C', 2000)).toEqual(['a1@10,0', 'c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(citedAt(after, 'C', 1000)).toEqual(['a1@10,0', 'c1@20,0', 'c2@20,10', 'e@10,10']);
    // 削る前の年の A も同じ点を e で引く（C とだけ付け替えると、前の年に A と C の共有が切れる）。
    expect(citedAt(after, 'A', 1000)).toEqual(['a0@0,0', 'a1@10,0', 'e@10,10', 'a3@0,10']);
    expect(startsOf(after, 'C')).toEqual([0]);
    expect(after.snapMarks).toEqual([MARK]);
    for (const year of [1000, 2000]) expect(overlapsAt(after, year)).toEqual([]);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(after))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    expect(projectsEqual(manifestToProject(parsed.manifest), after)).toBe(true);
    const undone = result.command.undo(after).state;
    expect(undone).toBe(before);
    expect(undone.snapMarks).toBeUndefined();
    const redone = result.command.redo(before).state;
    expect(redone).toBe(after);
    expect(redone.snapMarks).toEqual([MARK]);
  });

  it('削った後で、後の年に e を動かす: A・B・C・D が一緒に動き隙間ができない', () => {
    const after = move(trimA(base()), D, 3000, [v('e', 11, 11)]);
    for (const owner of ['A', 'B', 'C', 'D']) expect(citedAt(after, owner, 3000)).toContain('e@11,11');
    expect(citedAt(after, 'C', 2000)).toContain('e@10,10');
    for (const year of [2000, 3000]) expect(overlapsAt(after, year)).toEqual([]);
    const owners = ['A', 'B', 'C', 'D'];
    expect(totalArea(after, owners, 3000)).toBeCloseTo(totalArea(after, owners, 2000), 6);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('先に e だけを 3000 年に動かしてあると、A を削っても A と C は d のまま。3000 年の C は変わらず、A の角も動かない（B642）', () => {
    const moved = move(base(), D, 3000, [v('e', 11, 11)]);
    const after = trimA(moved);
    expect(recordOf(after).find((h) => h.feature === 'C')).toEqual(recordOf(moved).find((h) => h.feature === 'C'));
    for (const year of [2000, 3000]) {
      expect(citedAt(after, 'A', year)).toContain('d@10,10');
      expect(overlapsAt(after, year)).toEqual([]);
    }
    expect(after.snapMarks).toEqual(moved.snapMarks);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('e だけが動いた 3000 年の隙間に別の面情報 F が居る: C は d のまま動かないので、触っていない C と F の重なりを聞かない（B642）', () => {
    // 先に D が 3000 年に e を (11,11) へ動かしてあり、C と D の間に三角の隙間がある。F は 3000 年からその隙間に居る。
    const F = face('F', [['f0', 12, 10.2], ['f1', 16, 10.2], ['f2', 12, 10.8]]);
    const moved = move(project([history('A', 0, A), history('C', 0, C), history('D', 0, D), history('F', 3000, F)]), D, 3000, [v('e', 11, 11)]);
    expect(overlapsAt(moved, 3000)).toEqual([]);
    const proposal = addProposal(B, 2000);
    const binding = bindingFor(moved, 'pf');
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    const again = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: B.feature.id, adjustFeatureId: asFeatureId('A') })),
    );
    const after = committed(again).state;
    expect(citedAt(after, 'C', 3000)).toEqual(citedAt(moved, 'C', 3000));
    expect(overlapsAt(after, 3000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('d を共有する面情報が 2 つ: どちらも e に付け替える', () => {
    const C1 = face('C1', [['a1', 10, 0], ['c1', 20, 0], ['d', 10, 10]]);
    const C2 = face('C2', [['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const root = project([history('A', 0, A), history('C1', 0, C1), history('C2', 0, C2), history('D', 0, D)]);
    const after = trimA(root);
    expect(citedAt(after, 'C1', 2000)).toEqual(['a1@10,0', 'c1@20,0', 'e@10,10']);
    expect(citedAt(after, 'C2', 2000)).toEqual(['c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(after.snapMarks).toEqual([MARK]);
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('前の年に (10,10) の角へ吸着した面情報を、削る前に追加しても削った後に追加しても同じ記録になり、e を引く', () => {
    // C1 は 0 年から、C2 は 1000 年に追加する（C1 の角 (10,10) と c1、D の c2 へ吸着して）。角は、削る前は d、削った
    // 後は 1000 年でも e（前の年の錨も付け替わる。B368）なので、追加する年に C1 が参照している id で追加する。
    const C1 = face('C1', [['a1', 10, 0], ['c1', 20, 0], ['d', 10, 10]]);
    const C2 = face('C2', [['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const root = project([history('A', 0, A), history('C1', 0, C1), history('D', 0, D)]);
    const forward = trimA(addAt(root, 1000, C2));
    const trimmed = trimA(root);
    expect(ids(trimmed, 'C1', 1000)).toEqual(['a1', 'c1', 'e']);
    const reverse = addAt(trimmed, 1000, face('C2', [['c1', 20, 0], ['c2', 20, 10], ['e', 10, 10]]));
    expect(citedAt(reverse, 'C2', 1000)).toEqual(['c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(citedAt(reverse, 'C2', 2000)).toEqual(['c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(reverse.snapMarks).toEqual(forward.snapMarks);
    expect(issuesAfterReload(reverse)).toEqual([]);
  });

  it('付け替えるのは面情報だけ: 読み込みの検査が言う壊れた形（線情報 L が面情報の頂点 d を引く。画面からは作れない）でも、L は付け替えず、検査の言うことは増えない', () => {
    const L = lineOf('L', [['d', 10, 10], ['l1', 30, -10]]);
    const root = project([history('A', 0, A), history('C', 0, C), history('D', 0, D), history('L', 0, L)]);
    const kinds = (r: DomainRoot) => checkConsistency(r, calendar).inconsistencies.map((i) => i.kind);
    expect(kinds(root)).toContain('forbidden-shared-vertex');
    const after = trimA(root);
    expect(citedAt(after, 'L', 2000)).toEqual(['d@10,10', 'l1@30,-10']);
    expect(startsOf(after, 'L')).toEqual([0]);
    expect(citedAt(after, 'C', 2000)).toContain('e@10,10');
    // d を参照する面情報はどの年にも無くなるので、線情報と面情報が頂点を共有しているという行も
    // 無くなる。
    expect(kinds(after)).toEqual([]);
  });

  it('削る面が上位領域の下位領域で、上位領域の直轄領が d を共有する: 直轄領も e に付け替える', () => {
    // 上位領域 P（集約地物）の下に A と直轄領 DD（C と同じ形）。DD は A と a1・d を共有する。
    const P = asFeatureId('P');
    const aChild = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 9999),
      COLOR,
      createShape([createTerritoryRing(asRingId('r-A'), ['a0', 'a1', 'd', 'a3'].map((id) => asVertexId(id)))]),
      { parentId: P },
    );
    const dd = createLeafFeature(
      asFeatureId('DD'),
      createBasicAttributes('P 直轄領', 0, 9999),
      COLOR,
      createShape([createTerritoryRing(asRingId('r-DD'), ['a1', 'c1', 'c2', 'd'].map((id) => asVertexId(id)))]),
      { parentId: P, directDomain: true },
    );
    const pAgg = createAggregateFeature(P, createBasicAttributes('P', 0, 9999), COLOR);
    const root = project([
      history('P', 0, { feature: pAgg, vertices: [] }),
      history('A', 0, { feature: aChild, vertices: A.vertices }),
      history('DD', 0, { feature: dd, vertices: C.vertices }),
      history('D', 0, D),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const after = trimA(root);
    expect(ids(after, 'A', 2000)).toContain('e');
    expect(citedAt(after, 'DD', 2000)).toEqual(['a1@10,0', 'c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(after.snapMarks).toEqual([MARK]);
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('競合解決が複数の年に及ぶ（A が 2500 年に自分の別の角を動かした錨を持つ）: 2500 年の錨の d も e に付け替わり、書き置きは 1 つ', () => {
    const A2500 = face('A', [['a0', 0, -1], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
    const aHistory: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-A-0'), { features: [A.feature], vertices: createVertexStore(A.vertices) }),
            timePointYear(0),
            timePointYear(2500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-A-2500'), { features: [A2500.feature], vertices: createVertexStore(A2500.vertices) }),
            timePointYear(2500),
          ),
        ],
      },
    };
    const root = project([aHistory, history('C', 0, C), history('D', 0, D)]);
    const result = addAndTrimOthers(root, B, 2000);
    const after = committed(result).state;
    expect(startsOf(after, 'A')).toEqual([0, 2000, 2500]);
    for (const year of [2000, 2500]) {
      expect(ids(after, 'A', year)).toContain('e');
      expect(ids(after, 'A', year)).not.toContain('d');
      expect(ids(after, 'C', year)).toContain('e');
      expect(overlapsAt(after, year)).toEqual([]);
    }
    expect(after.snapMarks).toEqual([MARK]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('重なりが 2500 年に終わる（B153）: 削りは 2500 年で止まり A は元の形に戻るが、d の付け替えは吸着と同じく 2500 年の錨にも及ぶ（同じ座標のまま e を引く）', () => {
    // A は 2500 年に左上の角を (0,7) へ下げた錨を持ち、そこからは B と角 (10,10) でしか接しない。
    const A2500 = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 7]]);
    const aHistory: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-A-0'), { features: [A.feature], vertices: createVertexStore(A.vertices) }),
            timePointYear(0),
            timePointYear(2500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-A-2500'), { features: [A2500.feature], vertices: createVertexStore(A2500.vertices) }),
            timePointYear(2500),
          ),
        ],
      },
    };
    const after = trimA(project([aHistory, history('C', 0, C), history('D', 0, D)]));
    expect(startsOf(after, 'A')).toEqual([0, 2000, 2500]);
    expect(citedAt(after, 'A', 2500)).toEqual(['a0@0,0', 'a1@10,0', 'e@10,10', 'a3@0,7']);
    expect(citedAt(after, 'C', 2500)).toEqual(['a1@10,0', 'c1@20,0', 'c2@20,10', 'e@10,10']);
    expect(after.snapMarks).toEqual([MARK]);
    for (const year of [2000, 2500]) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('A と C が 2500 年に d を別の座標へ動かしている:付け替えは 2500 年の錨で止まり（吸着と同じ）、そこからは d を引く', () => {
    const A2500 = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 9], ['a3', 0, 10]]);
    const moved = move(base(), A2500, 2500, [v('d', 10, 9)]);
    expect(citedAt(moved, 'C', 2500)).toContain('d@10,9');
    const after = trimA(moved);
    expect(ids(after, 'C', 2000)).toContain('e');
    expect(citedAt(after, 'C', 2500)).toContain('d@10,9');
    expect(citedAt(after, 'A', 2500)).toContain('d@10,9');
    expect(after.snapMarks).toEqual([MARK]);
    for (const year of [2000, 2500]) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('d が目盛りからわずかに外れた座標にある: 同じ点として e に付け替え、C は e の座標を持つ', () => {
    const off = 10.00000002;
    const Aoff = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', off, 10], ['a3', 0, 10]]);
    const Coff = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', off, 10]]);
    const after = trimA(project([history('A', 0, Aoff), history('C', 0, Coff), history('D', 0, D)]));
    expect(citedAt(after, 'C', 2000)).toEqual(['a1@10,0', 'c1@20,0', 'c2@20,10', 'e@10,10']);
    // 前の年の錨も e の座標になる（目盛り 1 つ未満のずれなので、どの年にも新しい重なりはできない）。
    expect(citedAt(after, 'C', 1000)).toContain('e@10,10');
    expect(overlapsAt(after, 1000)).toEqual([]);
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  // 上の A・B・C・D を経度で 170 ずらし、(10,10) を日付変更線の上に置いた形。d は経度 179.99999996（量子化すると
  // 180 になり、-180 に折り返すと e と同じ点）。C は 2500 年に右下の角 c1 を動かした錨を持ち、d はそのまま。
  const seam = () => {
    const dLon = 179.99999996;
    const As = face('A', [['a0', 170, 0], ['a1', -180, 0], ['d', dLon, 10], ['a3', 170, 10]]);
    const Cs = face('C', [['a1', -180, 0], ['c1', -170, 0], ['c2', -170, 10], ['d', dLon, 10]]);
    const Cs2500 = face('C', [['a1', -180, 0], ['c1', -169, 0], ['c2', -170, 10], ['d', dLon, 10]]);
    const Ds = face('D', [['e', -180, 10], ['c2', -170, 10], ['x', -170, 20], ['b1', -180, 20]]);
    const Bs = face('B', [['e', -180, 10], ['b1', -180, 20], ['b2', 170, 20], ['b3', 170, 8]]);
    const cHistory: FeatureHistory = {
      featureId: asFeatureId('C'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-C-0'), { features: [Cs.feature], vertices: createVertexStore(Cs.vertices) }),
            timePointYear(0),
            timePointYear(2500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-C-2500'), { features: [Cs2500.feature], vertices: createVertexStore(Cs2500.vertices) }),
            timePointYear(2500),
          ),
        ],
      },
    };
    const root = project([history('A', 0, As), cHistory, history('D', 0, Ds)]);
    return { root, As, Bs };
  };

  it('日付変更線のすぐ手前の目盛りの外にある d と、同じ緯度の -180 の e: 解決した年も、C の後の錨も e に付け替える（GPT の審査の指摘 1）', () => {
    const { root, Bs } = seam();
    expect(issuesAfterReload(root)).toEqual([]);
    const after = committed(addAndTrimOthers(root, Bs, 2000)).state;
    expect(ids(after, 'A', 2000)).toContain('e');
    expect(ids(after, 'C', 2000)).toContain('e');
    expect(ids(after, 'C', 2500)).toContain('e');
    expect(ids(after, 'C', 2500)).not.toContain('d');
    expect(after.snapMarks).toEqual([MARK]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: 同じ日付変更線の形で「頂点」の道具で d を e へ吸着すると、C の後の錨まで e に付け替わる（吸着は旧座標とビットで一致する後の錨へ吸着先の座標を先に書くので、持ち込みの「同じ点か」の見方によらない）', () => {
    const { root, As } = seam();
    const snapped = applyEditProposal(
      root,
      createEditProposal(As.feature.id, timePointYear(2000), {
        feature: As.feature,
        vertices: [v('d', -180, 10)],
        sharePair: { dragged: asVertexId('d'), target: asVertexId('e') },
      } satisfies FeatureSnapshot),
      calendar,
    );
    expect(ids(snapped, 'C', 2000)).toContain('e');
    expect(ids(snapped, 'C', 2500)).toContain('e');
    expect(ids(snapped, 'C', 2500)).not.toContain('d');
    expect(snapped.snapMarks).toEqual([MARK]);
    expect(issuesAfterReload(snapped)).toEqual([]);
  });

  // A（経度 170〜180）と C（継ぎ目の向こうの -180〜-170）は、継ぎ目の上の辺 s–d を共有する。B は A を西・南・北から
  // 囲む形で、北の腕が A の左上を覆う（A と重なる）。B の角 e は d と、角 q は s と同じ点にある別の頂点。B を
  // 優先にして A を削ると、A の角は s → q、d → e に揃い、削った A の輪は a0・q・e・b3。e の角の隣の q は、削る前の
  // d の隣 s と同じ点なので、e の角は d の角の続きである。`sLon` は A・C の記録の中の経度 180 の表記（読み込んだ
  // 記録は 180 をそのまま持つ。B の頂点は画面で置いたので -180 に折り返されている）。
  const wrapped = (sLon: number) => {
    const Aw = face('A', [['a0', 170, 0], ['s', sLon, 0], ['d', sLon, 10], ['a3', 170, 10]]);
    const Cw = face('C', [['s', sLon, 0], ['c1', -170, 0], ['c2', -170, 10], ['d', sLon, 10]]);
    const Bw = face('B', [
      ['e', -180, 10],
      ['b1', -180, 20],
      ['b2', 165, 20],
      ['b4', 165, -5],
      ['b5', -180, -5],
      ['q', -180, 0],
      ['w1', 169, 0],
      ['b3', 170, 8],
    ]);
    return { root: project([history('A', 0, Aw), history('C', 0, Cw)]), Bw };
  };

  it.each([
    ['A・C の記録が経度 180 を -180 と書いている（B の頂点と同じ表記）', -180],
    ['A・C の記録が経度 180 をそのまま書いている（B の頂点と別の表記）', 180],
  ])('削った角の隣が、削る前の角の隣と同じ点にある別の頂点: 表記によらず d を e に付け替える（%s）', (_name, sLon) => {
    const { root, Bw } = wrapped(sLon);
    expect(issuesAfterReload(root)).toEqual([]);
    const after = committed(addAndTrimOthers(root, Bw, 2000)).state;
    expect(ids(after, 'A', 2000)).toEqual(['a0', 'q', 'e', 'b3']);
    expect(ids(after, 'C', 2000)).toEqual(['q', 'c1', 'c2', 'e']);
    expect(ids(after, 'C', 1000)).toEqual(['q', 'c1', 'c2', 'e']);
    expect(ids(after, 'A', 1000)).toEqual(['a0', 'q', 'e', 'a3']);
    expect(overlapsAt(after, 1000)).toEqual([]);
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('削る面の 2 つの輪が 1 点で接し、その点を別々の頂点 d1・d2 で持つ。d1 の輪が削りで丸ごと消える: d1 を共有する C は付け替えない（GPT の審査の指摘 5）', () => {
    const A2 = (() => {
      const feature = createLeafFeature(
        asFeatureId('A'),
        createBasicAttributes('A', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-A1'), ['a0', 'a1', 'd1', 'a3'].map((id) => asVertexId(id))),
          createTerritoryRing(asRingId('r-A2'), ['d2', 'g1', 'g2', 'g3'].map((id) => asVertexId(id))),
        ]),
      );
      return {
        feature,
        vertices: [v('a0', 0, 0), v('a1', 10, 0), v('d1', 10, 10), v('a3', 0, 10), v('d2', 10, 10), v('g1', 20, 10), v('g2', 20, 20), v('g3', 10, 20)],
      };
    })();
    const C1 = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d1', 10, 10]]);
    // P は A の 1 つ目の輪を丸ごと覆い、2 つ目の輪とは角 e (10,10) で接する。
    const Pcover = face('P', [['p0', -1, -1], ['p1', 10, -1], ['e', 10, 10], ['p3', -1, 10]]);
    const root = project([history('A', 0, A2), history('C', 0, C1)]);
    const after = committed(addAndTrimOthers(root, Pcover, 2000)).state;
    expect(ids(after, 'A', 2000)).toEqual(['e', 'g1', 'g2', 'g3']);
    expect(citedAt(after, 'C', 2000)).toContain('d1@10,10');
    expect(after.snapMarks).toEqual([{ at: timePointYear(2000), from: asVertexId('d2'), to: asVertexId('e') }]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('足した面情報が、角どうしで接する 2 つの面情報に重なる: 1 つ目の相手から入った角 x が 2 つ目の相手の角 y に揃うので、x を使う 1 つ目の相手も y に付け替え、後の年に y を動かしても隙間ができない', () => {
    // P1（0〜10）の右上の角 x と P2（10〜20）の左下の角 y は、同じ座標 (10,10) にある別の頂点。Z は両方に重なる。1
    // つ目の相手 P1 で削ると Z は x を参照し、2 つ目の相手 P2 で削ると x は y に揃う。x を使う P1 を付け替えないと、
    // 後の年に y を動かしたとき、Z と P2 は動き P1 は動かないので、Z と P1 の間に隙間ができる。
    const P1 = face('P1', [['x0', 0, 0], ['x1', 10, 0], ['x', 10, 10], ['x3', 0, 10]]);
    const P2 = face('P2', [['y', 10, 10], ['y1', 20, 10], ['y2', 20, 20], ['y3', 10, 20]]);
    const Zp = face('Z', [['z0', 5, 5], ['z1', 15, 5], ['z2', 15, 15], ['z3', 5, 15]]);
    const before = project([history('P1', 0, P1), history('P2', 0, P2)]);
    const after = committed(addAndTrim(before, Zp).result).state;
    expect(ids(after, 'Z', ADD_YEAR)).toContain('y');
    expect(ids(after, 'Z', ADD_YEAR)).not.toContain('x');
    expect(ids(after, 'P1', ADD_YEAR)).toContain('y');
    expect(ids(after, 'P1', ADD_YEAR)).not.toContain('x');
    // 前の年の P1 も y を引く（歴史の錨を増やさずに付け替える。B368）。
    expect(ids(after, 'P1', 1000)).toContain('y');
    expect(startsOf(after, 'P1')).toEqual([0]);
    expect(after.snapMarks).toEqual([{ at: timePointYear(ADD_YEAR), from: asVertexId('x'), to: asVertexId('y') }]);
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    // P2 の輪は削りで Z の角が入っている（B198）ので、確定の後の形のまま y だけを動かす。
    const p2Now = featuresAt(after, timePointYear(ADD_YEAR)).find((f) => f.id === asFeatureId('P2'))!;
    const moved = move(after, { feature: p2Now, vertices: [] }, 3000, [v('y', 11, 11)]);
    for (const owner of ['P1', 'P2', 'Z']) expect(citedAt(moved, owner, 3000)).toContain('y@11,11');
    expect(overlapsAt(moved, 3000)).toEqual([]);
    const owners = ['P1', 'P2', 'Z'];
    expect(totalArea(moved, owners, 3000)).toBeCloseTo(totalArea(after, owners, ADD_YEAR), 6);
  });

  it('付け替えた面情報が e と一緒に後の年に動くと穴が外周の外へ出る: 付け替えず、削った A も穴と d を共有したまま、確定した記録は読み込みの検査を通る（GPT の審査の指摘 6）', () => {
    // C は 0〜40 の四角に 10〜30 の穴。穴の角 d は、穴の中の A（0〜2500 年）と共有する。P は 2500〜2800 年に穴の
    // 中にあり、同じ座標に別の頂点 e を持つ。面 E は 0 年から穴の中で e を角に持つ細い三角で、3000 年に e ごと C の
    // 外周の外へ移る（E はどの年もほかの面と重ならない）。P の開始年を 2000 年へ早めると A と重なり、P を優先にして A
    // を削る。A の角 d と C の穴を e に付け替えると、3000 年に穴が外周を横切る（存続期間の編集の確定は、確定する形の
    // 輪の検査を通らない）。
    const cFeature = createLeafFeature(
      asFeatureId('C'),
      createBasicAttributes('C', 0, 9999),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-C'), ['o0', 'o1', 'o2', 'o3'].map((id) => asVertexId(id))),
        createHoleRing(asRingId('h-C'), ['d', 'h1', 'h2', 'h3'].map((id) => asVertexId(id)), asRingId('r-C')),
      ]),
    );
    const cVertices = [v('o0', 0, 0), v('o1', 40, 0), v('o2', 40, 40), v('o3', 0, 40), v('d', 10, 10), v('h1', 30, 10), v('h2', 30, 30), v('h3', 10, 30)];
    const Ain = face('A', [['d', 10, 10], ['a1', 20, 12], ['a2', 12, 20]]);
    const Pin = face('P', [['e', 10, 10], ['p1', 28, 12], ['p2', 16, 13]]);
    const E = face('E', [['e', 10, 10], ['q1', 10.3, 14], ['q2', 10.1, 14]]);
    const E3000 = face('E', [['e', -5, -5], ['q1', -2, -5], ['q2', -5, -2]]);
    const entry = (owner: string, year: number, piece: Piece, end?: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), { features: [piece.feature], vertices: createVertexStore(piece.vertices) }),
        timePointYear(year),
        end === undefined ? null : timePointYear(end),
      );
    const root = project([
      history('C', 0, { feature: cFeature, vertices: cVertices }),
      { featureId: asFeatureId('A'), series: { entries: [entry('A', 0, Ain, 2500)] } },
      { featureId: asFeatureId('P'), series: { entries: [entry('P', 2500, Pin, 2800)] } },
      { featureId: asFeatureId('E'), series: { entries: [entry('E', 0, E, 3000), entry('E', 3000, E3000)] } },
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    let n = 0;
    const binding = createLiveIntervalBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`iv-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`iv-r-${String((n += 1))}`),
    });
    const begun = binding.start(buildChangeStartIntent(asFeatureId('P'), asAnchorId('a-P-2500'), timePointYear(2000)));
    if (!begun.ok) throw new Error('組み立てが断った');
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${begun.result.status}`);
    const after = committed(
      applyToEnd(binding, begun.proposal)(
        begun.result.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('P'), adjustFeatureId: asFeatureId('A') })),
      ),
    ).state;
    expect(ids(after, 'A', 2000)).toContain('d');
    expect(ids(after, 'C', 2000)).toContain('d');
    expect(ids(after, 'C', 3000)).toContain('d');
    expect(after.snapMarks).toBeUndefined();
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('削る面の別の輪が前から e を引いている: d を e に置き換えた輪では組にし、C も e に付け替える（GPT の審査の指摘）', () => {
    // A は南西の四角の輪（角 d (0,0) を南東の C と共有）と、北東の飛び地の輪（原点に別の頂点 e を持つ三角）を持つ。
    // 2 つの輪は原点で点で接するだけ。B は e に吸着した三角で、A の南西の輪の北の縁だけに食い込む。B を優先して A を
    // 削ると、南西の輪では d に接する元の辺 (0,-10)→d が残り、角が e に置き換わる。
    const aFeature = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 9999),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-A'), ['a0', 'a1', 'd', 'a3'].map((id) => asVertexId(id))),
        createTerritoryRing(asRingId('r-A2'), ['e', 'n1', 'n2'].map((id) => asVertexId(id))),
      ]),
    );
    const aVertices = [v('a0', -10, -10), v('a1', 0, -10), v('d', 0, 0), v('a3', -10, 0), v('e', 0, 0), v('n1', 8, 2), v('n2', 2, 8)];
    const C2 = face('C', [['a1', 0, -10], ['c1', 10, -10], ['c2', 10, 0], ['d', 0, 0]]);
    const B2 = face('B', [['e', 0, 0], ['b1', -8, -8], ['b2', -8, 0]]);
    const root = project([history('A', 0, { feature: aFeature, vertices: aVertices }), history('C', 0, C2)]);
    expect(issuesAfterReload(root)).toEqual([]);
    const after = committed(addAndTrimOthers(root, B2, 2000)).state;
    expect(ids(after, 'A', 2000)).not.toContain('d');
    expect(ids(after, 'C', 2000)).toContain('e');
    expect(ids(after, 'C', 2000)).not.toContain('d');
    expect(after.snapMarks).toEqual([MARK]);
    expect(overlapsAt(after, 2000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('削る面の別の輪が前から e を引いていて、e が 3000 年に動く: C は d のままで、3000 年の形が変わらない（B642）', () => {
    // 上と同じ配置で、飛び地の輪の角 e が 3000 年に (1,1) へ動く。A はほかの輪で e を参照しているので、溶接の候補に
    // 残る。
    const aFeature = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 9999),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-A'), ['a0', 'a1', 'd', 'a3'].map((id) => asVertexId(id))),
        createTerritoryRing(asRingId('r-A2'), ['e', 'n1', 'n2'].map((id) => asVertexId(id))),
      ]),
    );
    const aVertices = [v('a0', -10, -10), v('a1', 0, -10), v('d', 0, 0), v('a3', -10, 0), v('e', 0, 0), v('n1', 8, 2), v('n2', 2, 8)];
    const C2 = face('C', [['a1', 0, -10], ['c1', 10, -10], ['c2', 10, 0], ['d', 0, 0]]);
    const B2 = face('B', [['e', 0, 0], ['b1', -8, -8], ['b2', -8, 0]]);
    const aPiece = { feature: aFeature, vertices: aVertices };
    const root = move(project([history('A', 0, aPiece), history('C', 0, C2)]), aPiece, 3000, [v('e', 1, 1)]);
    const after = committed(addAndTrimOthers(root, B2, 2000)).state;
    for (const year of [0, 2000, 3000]) expect(citedAt(after, 'C', year)).toEqual(citedAt(root, 'C', year));
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: 前から e だった角の続きは組にしない。d の輪が丸ごと消え、残った輪の e の角の隣がたまたま d の辺の上にあっても、C は d のまま', () => {
    // A は西の輪（原点の角 e）と東の輪（原点の角 d）を持ち、2 つの輪は原点から南へ同じ辺を別々の頂点で持つ（読み
    // 込みの検査では何も検出されない）。C は東の輪の北で d と x1 を共有する。B は e に吸着して東の輪を丸ごと覆う。B
    // を優先して A を削ると東の輪は消え、西の輪の e の角は削る前から e だった角そのものになる。その隣 (0,-10) が d の
    // 辺の端と同じ座標でも、d が e に置き換わったのではない。
    const aFeature = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 9999),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-W'), ['w0', 'wa', 'e', 'w3'].map((id) => asVertexId(id))),
        createTerritoryRing(asRingId('r-E'), ['d', 'x1', 'x2', 'db'].map((id) => asVertexId(id))),
      ]),
    );
    const aVertices = [v('w0', -10, -10), v('wa', 0, -10), v('e', 0, 0), v('w3', -10, 0), v('d', 0, 0), v('x1', 10, 0), v('x2', 10, -10), v('db', 0, -10)];
    const C2 = face('C', [['d', 0, 0], ['x1', 10, 0], ['c2', 10, 10], ['c3', 0, 10]]);
    const B2 = face('B', [['e', 0, 0], ['b1', 11, 0], ['b2', 11, -11], ['b3', 0, -11]]);
    const root = project([history('A', 0, { feature: aFeature, vertices: aVertices }), history('C', 0, C2)]);
    expect(issuesAfterReload(root)).toEqual([]);
    const after = committed(addAndTrimOthers(root, B2, 2000)).state;
    expect(ids(after, 'A', 2000)).toEqual(['w0', 'wa', 'e', 'w3']);
    expect(ids(after, 'C', 2000)).toContain('d');
    expect(ids(after, 'C', 2000)).not.toContain('e');
    expect(after.snapMarks).toBeUndefined();
    expect(issuesAfterReload(after)).toEqual([]);
  });
});

describe('相手の角が後の年に動く記録があるとき、同じ位置の角は付け替えない（B642）', () => {
  // A（右）と B（左）は経度 10 の辺で接し、両端の角は同じ位置の別々の頂点。B は 3000 年に右の辺を経度 6 へ下げる。
  // Z は 2000 年に、A と B の両方に重なる四角として足す。
  const A = face('A', [['a0', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 10, 10]]);
  const Bw = face('B', [['b0', 0, 0], ['b1', 10, 0], ['b2', 10, 10], ['b3', 0, 10]]);
  const shrink = (root: DomainRoot): DomainRoot => move(root, Bw, 3000, [v('b1', 6, 0), v('b2', 6, 10)]);
  const world = (): DomainRoot => shrink(project([history('A', 0, A), history('B', 0, Bw)]));
  it('左右の面の記録順を逆にしても、縮む側の角に引かれない', () => {
    const before = shrink(project([history('B', 0, Bw), history('A', 0, A)]));
    const after = committed(addAndTrim(before, Z).result).state;
    expectSameLand(before, after, ['A', 'B']);
    expect(outline(after, 'Z', 3000)).toEqual(outline(after, 'Z', 2000));
    expect(issuesAfterReload(after)).toEqual([]);
  });
  /** その年の面の、曲がり角だけの座標（辺の途中に入った頂点を除く。並びは最初の角の選び方によらない）。 */
  const outline = (root: DomainRoot, owner: string, year: number): readonly string[] => {
    const points = citedAt(root, owner, year).map((s) => s.split('@')[1]!.split(',').map(Number) as [number, number]);
    return points
      .filter(([x, y], i) => {
        const [px, py] = points[(i + points.length - 1) % points.length]!;
        const [nx, ny] = points[(i + 1) % points.length]!;
        return Math.abs((x - px) * (ny - py) - (y - py) * (nx - px)) > 1e-6;
      })
      .map((c) => c.join(','))
      .sort();
  };
  const YEARS = [0, 1000, 2000, 2999, 3000, 4000];
  const expectSameLand = (before: DomainRoot, after: DomainRoot, owners: readonly string[]): void => {
    for (const owner of owners) for (const year of YEARS) expect([owner, year, outline(after, owner, year)]).toEqual([owner, year, outline(before, owner, year)]);
  };

  it('残した A と B はどの年も形が変わらず、Z は A の角を引いたまま 3000 年も変わらない。取り消し・やり直しで書き置きごと戻る', () => {
    const before = world();
    const result = committed(addAndTrim(before, Z).result);
    const after = result.state;
    expectSameLand(before, after, ['A', 'B']);
    expect(citedAt(after, 'Z', 2000)).toContain('a3@10,10');
    expect(outline(after, 'Z', 3000)).toEqual(outline(after, 'Z', 2000));
    expect(startsOf(after, 'A')).not.toContain(3000);
    expect(after.snapMarks).toEqual(before.snapMarks);
    for (const year of YEARS) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(result.command.undo(after).state).toBe(before);
    expect(result.command.redo(before).state).toBe(after);
  });

  it('A が 3000 年に自分の歴史の錨を持つ: その記録の頂点の番号も座標も、角 a3 では変わらない', () => {
    const before = move(world(), A, 3000, [v('a1', 21, 0)]);
    const after = committed(addAndTrim(before, Z).result).state;
    expectSameLand(before, after, ['A', 'B']);
    expect(citedAt(after, 'A', 3000)).toContain('a3@10,10');
    expect(startsOf(after, 'A').filter((year) => year >= 3000)).toEqual([3000]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('A と B が角だけで接し、B が 3000 年に別の場所へ移る', () => {
    const B2 = face('B', [['b0', 0, 10], ['b1', 10, 10], ['b2', 10, 20], ['b3', 0, 20]]);
    const before = move(project([history('A', 0, A), history('B', 0, B2)]), B2, 3000, [v('b0', 0, 14), v('b1', 10, 14), v('b2', 10, 24), v('b3', 0, 24)]);
    const after = committed(addAndTrim(before, Z).result).state;
    expectSameLand(before, after, ['A', 'B']);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: 同じ 3000 年に A の角も B の角と同じ所へ動いているなら、付け替えて 2000 年は 1 つの共有頂点にする', () => {
    const before = move(world(), A, 3000, [v('a0', 6, 0), v('a3', 6, 10)]);
    const after = committed(addAndTrim(before, Z).result).state;
    expectSameLand(before, after, ['A', 'B']);
    expect(citedAt(after, 'A', 2000)).toContain('b2@10,10');
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: B の角が後の年に動かないなら、これまでどおり A の角も B の角に付け替える', () => {
    const after = committed(addAndTrim(project([history('A', 0, A), history('B', 0, Bw)]), Z).result).state;
    expect(citedAt(after, 'A', 2000)).toContain('b2@10,10');
    expect(citedAt(after, 'Z', 2000)).toContain('b2@10,10');
  });
});

describe('削った面の新しい辺が、優先した面の一直線上の頂点をまたぐと、その頂点を削った面にも入れる（B282）', () => {
  // Q（20〜40 の四角）は西の辺の途中 (20,10) に頂点 qm を持つ（「頂点」の道具で辺に追加しただけで、曲げていない）。A
  // （0〜25 × 2〜18）は Q の西の辺にまたがる。A を追加して Q を優先すると、A の新しい東の辺は Q の西の辺の上を通る。
  // 集合演算は一直線上の qm を削除するため、修正前は A が qm を持たず（T 字）、より新しい年に qm を動かすと A が
  // 追従しなかった。
  const Q = face('Q', [['q0', 20, 0], ['q1', 40, 0], ['q2', 40, 20], ['q3', 20, 20], ['qm', 20, 10]]);
  const A = face('A', [['a0', 0, 2], ['a1', 25, 2], ['a2', 25, 18], ['a3', 0, 18]]);
  const ids = (root: DomainRoot, owner: string, year: number): readonly string[] =>
    citedAt(root, owner, year).map((s) => s.split('@')[0]!);
  const totalArea = (root: DomainRoot, owners: readonly string[], year: number): number =>
    owners.reduce((sum, owner) => sum + areaAt(root, owner, year), 0);
  /** その年のその面情報を、確定の後の形のまま（B198 で頂点が入っていても）頂点だけ動かす。 */
  const moveNow = (root: DomainRoot, owner: string, year: number, bodies: readonly Vertex[]): DomainRoot => {
    const now = featuresAt(root, timePointYear(ADD_YEAR)).find((f) => f.id === asFeatureId(owner))!;
    return move(root, { feature: now, vertices: [] }, year, bodies);
  };

  it('A は 2000 年から qm を同じ id で引き、3000 年に qm を動かすと A も一緒に動く（隙間も重なりもできない）', () => {
    const before = project([history('Q', 0, Q)]);
    const trimmed = addAndTrim(before, A);
    const after = committed(trimmed.result).state;
    expect(citedAt(after, 'A', ADD_YEAR)).toContain('qm@20,10');
    // A の新しい東の辺の頂点は、どれも Q も引く（同じ座標の別の頂点も T 字も無い）。
    const qIds = new Set(ids(after, 'Q', ADD_YEAR));
    expect(citedAt(after, 'A', ADD_YEAR).filter((c) => c.includes('@20,')).every((c) => qIds.has(c.split('@')[0]!))).toBe(true);
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(committed(trimmed.result).command.undo(after).state).toBe(before);

    const moved = moveNow(after, 'Q', 3000, [v('qm', 23, 10)]);
    expect(citedAt(moved, 'A', 3000)).toContain('qm@23,10');
    expect(overlapsAt(moved, 3000)).toEqual([]);
    expect(totalArea(moved, ['A', 'Q'], 3000)).toBeCloseTo(totalArea(moved, ['A', 'Q'], ADD_YEAR), 6);
    expect(issuesAfterReload(moved)).toEqual([]);
  });

  it('先に 3000 年に qm を動かしてから 2000 年に A を足して削る: A は 3000 年から qm を動いた座標で持つ', () => {
    const moved = move(project([history('Q', 0, Q)]), Q, 3000, [v('qm', 23, 10)]);
    const after = committed(addAndTrim(moved, A).result).state;
    expect(citedAt(after, 'A', ADD_YEAR)).toContain('qm@20,10');
    expect(citedAt(after, 'A', 3000)).toContain('qm@23,10');
    for (const year of [ADD_YEAR, 3000]) expect(overlapsAt(after, year)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    const planar = (id: string, at: number) => {
      const t = timePointYear(at);
      const f = featuresAt(after, t).find(x => x.id === asFeatureId(id));
      if (f?.kind !== 'leaf') throw Error('面が無い');
      return netLonLatArea(resolveLeafShape(f.shape, verticesAt(after, t))!);
    };
    expect(planar('Q', 3000)).toBeCloseTo(370, 6);
    expect(planar('A', 3000)).toBeCloseTo(348.8, 6);
  });

  // 画面の「頂点」の道具は、動かした頂点に新しい番号を付け、書き置きを残す。中点をより新しい年の番号で引き
  // 直せないと、隙間が残る。
  for (const renamed of [false, true]) it(`先に中点を2度後の年へ動かしてから面を足す: 優先面の形を変えずに各年の切り口を共有する（動かした頂点の番号を${renamed ? '付け替える' : '替えない'}）`, () => {
    const before = project([history('Q', 0, Q)]);
    const moveMiddle = (root: DomainRoot, year: number, from: string, to: string, lon: number): DomainRoot => {
      if (!renamed) return move(root, Q, year, [v('qm', lon, 10)]);
      const feature = featuresAt(root, timePointYear(year)).find((f) => f.id === asFeatureId('Q'))!;
      return applyEditProposal(root, createEditProposal(feature.id, timePointYear(year), {
        feature, vertices: [v(to, lon, 10)], movedVertexRenames: new Map([[asVertexId(from), asVertexId(to)]]),
      }), calendar);
    };
    const moved = moveMiddle(moveMiddle(before, 3000, 'qm', 'qm2', 23), 4000, 'qm2', 'qm3', 24);
    const after = committed(addAndTrim(moved, A).result).state;
    const planar = (id: string, at: number) => {
      const t = timePointYear(at);
      const f = featuresAt(after, t).find(x => x.id === asFeatureId(id));
      if (f?.kind !== 'leaf') throw Error('面が無い');
      return netLonLatArea(resolveLeafShape(f.shape, verticesAt(after, t))!);
    };
    for (const [year, qArea, aArea, boundary] of [[2000, 400, 320, 20], [3000, 370, 348.8, 20.6], [4000, 360, 358.4, 20.8]] as const) {
      expect(planar('Q', year)).toBeCloseTo(qArea, 6);
      expect(planar('A', year)).toBeCloseTo(aArea, 6);
      const shared = new Set(citedAt(after, 'Q', year));
      for (const lat of [2, 18]) {
        const match = citedAt(after, 'A', year).find(c => c.endsWith(`@${boundary},${lat}`));
        expect(match).toBeDefined();
        expect(shared.has(match!)).toBe(true);
      }
      expect(overlapsAt(after, year)).toEqual([]);
    }
    expect(startsOf(after, 'Q')).toEqual([0, 3000, 4000]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('対照: 先に中点を削る面の側へ動かす場合は従来どおり後の年で削り直す', () => {
    const moved = move(project([history('Q', 0, Q)]), Q, 3000, [v('qm', 17, 10)]);
    const after = committed(addAndTrim(moved, A).result).state;
    const t = timePointYear(3000);
    const f = featuresAt(after, t).find(x => x.id === asFeatureId('A'));
    if (f?.kind !== 'leaf') throw Error('面が無い');
    expect(netLonLatArea(resolveLeafShape(f.shape, verticesAt(after, t))!)).toBeCloseTo(291.2, 6);
    expect(citedAt(after, 'A', 3000)).toContain('qm@17,10');
    expect(overlapsAt(after, 3000)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('Q が A の中に丸ごと入る（A に穴があく）: 穴の輪も qm を引く', () => {
    const Qin = face('Q', [['q0', 10, 10], ['q1', 20, 10], ['q2', 20, 20], ['q3', 10, 20], ['qm', 10, 15]]);
    const Abig = face('A', [['a0', 0, 0], ['a1', 30, 0], ['a2', 30, 30], ['a3', 0, 30]]);
    const after = committed(addAndTrim(project([history('Q', 0, Qin)]), Abig).result).state;
    expect(ids(after, 'A', ADD_YEAR)).toEqual(expect.arrayContaining(['q0', 'q1', 'q2', 'q3', 'qm']));
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('付け替えと同時に起きる: A の角 d が B の角 e に揃って C も e に付け替わり、A の新しい辺の上にある B の一直線上の頂点 bm も A が引く', () => {
    // 上の「付け替える」の形（A・C が d を共有し、D が同じ座標に e を持つ）で、B の斜めの南の辺 (0,8)→(10,10) の
    // 中点 (5,9) に頂点 bm がある。B を優先して A を削ると、A の新しい北の辺はその斜めの辺で、bm を通る。
    const Ad = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
    const C = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const D = face('D', [['e', 10, 10], ['c2', 20, 10], ['x', 20, 20], ['b1', 10, 20]]);
    const B = face('B', [['e', 10, 10], ['b1', 10, 20], ['b2', 0, 20], ['b3', 0, 8], ['bm', 5, 9]]);
    const root = project([history('A', 0, Ad), history('C', 0, C), history('D', 0, D)]);
    const after = committed(addAndTrimOthers(root, B, ADD_YEAR)).state;
    expect(ids(after, 'A', ADD_YEAR)).toEqual(expect.arrayContaining(['e', 'bm', 'b3']));
    expect(ids(after, 'A', ADD_YEAR)).not.toContain('d');
    expect(ids(after, 'C', ADD_YEAR)).toContain('e');
    expect(after.snapMarks).toEqual([{ at: timePointYear(ADD_YEAR), from: asVertexId('d'), to: asVertexId('e') }]);
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);

    const owners = ['A', 'B', 'C', 'D'];
    const moved = moveNow(after, 'B', 3000, [v('bm', 5, 8.5)]);
    expect(citedAt(moved, 'A', 3000)).toContain('bm@5,8.5');
    expect(overlapsAt(moved, 3000)).toEqual([]);
    expect(totalArea(moved, owners, 3000)).toBeCloseTo(totalArea(moved, owners, ADD_YEAR), 6);
    const movedE = moveNow(moved, 'D', 3500, [v('e', 11, 11)]);
    for (const owner of owners) expect(citedAt(movedE, owner, 3500)).toContain('e@11,11');
    expect(totalArea(movedE, owners, 3500)).toBeCloseTo(totalArea(movedE, owners, ADD_YEAR), 6);
    expect(issuesAfterReload(movedE)).toEqual([]);
  });

  it('優先した面の頂点が、足した面の、削られずに残る辺へ外から乗っているだけでも、足した面に入れる（原則 9）', () => {
    // Qt は Q の北に、A の北の辺 (0,18)→(25,18) の途中 (10,18) に先を付けた三角を持つ。A は吸着せずにそこへ接して描いた。
    const Qt = face('Q', [['q0', 20, -5], ['q1', 40, -5], ['q2', 40, 25], ['q3', 20, 25], ['qt', 10, 18], ['q5', 20, 19]]);
    const after = committed(addAndTrim(project([history('Q', 0, Qt)]), A).result).state;
    expect(ids(after, 'A', ADD_YEAR)).toContain('qt');
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  // B310: qm がより新しい年に同じ辺の上を A の新しい角の外まで移動する（3000 年に (20,19)。Q の形は変わらない）。A
  // が qm を共有して追従すると、3000 年の A の東の辺は (20,2)→(20,19)→(20,18) と折り返す。解決対象のすべての年を
  // 削り終えても輪が壊れているなら、その頂点は戻さない（共有しない。B282 の前と同じ形）。
  const slid = (root: DomainRoot, to: readonly [number, number], alsoMoves: readonly Vertex[] = []): DomainRoot =>
    move(root, Q, 3000, [v('qm', to[0], to[1]), ...alsoMoves]);
  /** 面の追加の道: 先に 3000 年に qm を `to` へ動かしてから、2000 年に A を足して Q を優先する。 */
  const addThroughQ = (to: readonly [number, number]) => {
    const before = slid(project([history('Q', 0, Q)]), to);
    return { before, after: committed(addAndTrim(before, A).result).state };
  };
  /**
   * 存続期間のケース: Q は 2500 年に描いて 3000 年に qm を `to` へ動かし、A は 0 年に描いて 2400 年で
   * 終わらせておく。A の終了年を外すと 2500 年から Q と重なるので、Q を優先する。
   */
  const tryExtendThroughQ = (to: readonly [number, number], shape: Piece = A, alsoMoves: readonly Vertex[] = []) => {
    const entry = (owner: string, year: number, piece: Piece, end?: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), { features: [piece.feature], vertices: createVertexStore(piece.vertices) }),
        timePointYear(year),
        end === undefined ? null : timePointYear(end),
      );
    const before = slid(
      project([
        { featureId: asFeatureId('Q'), series: { entries: [entry('Q', 2500, Q)] } },
        { featureId: asFeatureId('A'), series: { entries: [entry('A', 0, shape, 2400)] } },
      ]),
      to,
      alsoMoves,
    );
    expect(issuesAfterReload(before)).toEqual([]);
    let n = 0;
    const binding = createLiveIntervalBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`iv-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`iv-r-${String((n += 1))}`),
    });
    const begun = binding.start(buildSetEndIntent(asFeatureId('A'), asAnchorId('a-A-0'), null));
    if (!begun.ok) throw new Error('組み立てが断った');
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${begun.result.status}`);
    const result = applyToEnd(binding, begun.proposal)(
      begun.result.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('Q'), adjustFeatureId: asFeatureId('A') })),
    );
    return { before, result };
  };
  const extendThroughQ = (to: readonly [number, number], shape: Piece = A) => {
    const { before, result } = tryExtendThroughQ(to, shape);
    return { before, after: committed(result).state };
  };

  it('先に 3000 年に qm を A の角の外まで同じ辺の上で滑らせてから、2000 年に A を足して削る: 確定し、A は qm を引かず、3000 年も折り返さない（B310）', () => {
    const { before, after } = addThroughQ([20, 19]);
    for (const year of [ADD_YEAR, 3000]) {
      expect(ids(after, 'A', year)).not.toContain('qm');
      expect(overlapsAt(after, year)).toEqual([]);
    }
    expect(ringShapeViolationsIntroduced(before, after)).toEqual([]);
    expect(areaAt(after, 'A', 3000)).toBeCloseTo(areaAt(after, 'A', ADD_YEAR), 6);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('同じ形を A の存続期間を延ばして作る: 確定した A の領土リングは 3000 年も折り返さず、A は qm を引かない（B310）', () => {
    const { before, after } = extendThroughQ([20, 19]);
    expect(ringShapeViolationsIntroduced(before, after)).toEqual([]);
    expect(startsOf(after, 'A')).toEqual([0, 2500]);
    for (const year of [2500, 3000]) {
      expect(ids(after, 'A', year)).not.toContain('qm');
      expect(overlapsAt(after, year)).toEqual([]);
    }
    expect(issuesAfterReload(after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
  });

  it('対照: qm が 3000 年に A の側 (19,19) へ動く: 付いて行った途中の A は折り返すが、同じ解決が 3000 年を Q のその年の形で削り直すので、A は qm を共有したまま（B310 の判定は解決の全部の年を削り終えてから）', () => {
    for (const { before, after, from } of [
      { ...addThroughQ([19, 19]), from: ADD_YEAR },
      { ...extendThroughQ([19, 19]), from: 2500 },
    ]) {
      expect(ids(after, 'A', from)).toContain('qm');
      for (const year of [from, 3000]) expect(overlapsAt(after, year)).toEqual([]);
      expect(ringShapeViolationsIntroduced(before, after)).toEqual([]);
      expect(issuesAfterReload(after)).toEqual([]);
    }
  });

  it('B322: 戻さずに削り直しても別の理由で輪が壊れるなら、存続期間を確定しない', () => {
    // A の南の辺が Q の動く角 q0 を引く。一直線上の qm を戻さなくても A は自分と交わる。
    const Abottom = face('A', [['a0', 0, 0], ['a1', 25, 0], ['a2', 25, 18], ['a3', 0, 18]]);
    const { result } = tryExtendThroughQ([20, 19.5], Abottom, [v('q0', 20, 19)]);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.detail).toEqual([expect.objectContaining({
      breaks: RING_BREAK.SelfCross, featureId: asFeatureId('A'), at: timePointYear(3000),
    })]);
  });
  it.each([
    ['削られる元の交差', [['a0', 0, 0], ['a1', 25, 0], ['a2', 30, 10], ['a3', 30, 4], ['a4', 25, 18], ['a5', 0, 18]]],
    ['西に残る元の交差', [['a0', 0, 0], ['a1', 25, 0], ['a2', 25, 18], ['a3', 0, 18], ['a4', -5, 5], ['a5', -5, 12]]],
  ] as const)('B322: %sは後の年の別の交差を隠さない', (_, corners) => {
    const { result } = tryExtendThroughQ([20, 19.5], face('A', corners), [v('q0', 20, 19)]);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.detail).toEqual([expect.objectContaining({
      breaks: RING_BREAK.SelfCross, featureId: asFeatureId('A'), at: timePointYear(3000),
    })]);
  });

});

describe('B311 競合解決の共有中点', () => {
  const vertical = face('Q', [
    ['q0', 20, 0], ['q1', 40, 0], ['q2', 40, 20], ['q3', 20, 20], ['qm', 20, 10],
  ]);
  const slope = face('Q', [
    ['q0', 0, 0], ['qm', 16, 8.03125], ['q1', 32, 16.0625], ['q2', 32, 24], ['q3', 0, 24],
  ]);
  const slopeA = face('A', [['a0', 1, -2], ['a1', 17, -2], ['a2', 17, 12], ['a3', 1, 12]]);

  it.each([1, 2, 3])('元の辺から %s 目盛り内側にある中点を共有する', (cells) => {
    const east = 20 + cells / 10000000;
    const a = face('A', [['a0', 0, 2], ['a1', east, 2], ['a2', east, 18], ['a3', 0, 18]]);
    const root = project([history('Q', 0, vertical)]);
    const { result } = addAndTrim(root, a);
    const after = committed(result).state;
    expect(citedAt(after, 'A', ADD_YEAR)).toContain('qm@20,10');
    expect(citedAt(after, 'Q', ADD_YEAR)).toContain('qm@20,10');
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(committed(result).command.undo(after).state).toBe(root);
  });

  it('未丸めの斜めの切り口にあった中点を共有し、後で動けば両面で同じ id を引く', () => {
    const root = project([history('Q', 0, slope)]);
    const { result } = addAndTrim(root, slopeA);
    const after = committed(result).state;
    expect(citedAt(after, 'A', ADD_YEAR)).toContain('qm@16,8.03125');
    expect(citedAt(after, 'Q', ADD_YEAR)).toContain('qm@16,8.03125');
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(committed(result).command.undo(after).state).toBe(root);
    const now = featuresAt(after, timePointYear(ADD_YEAR)).find((f) => f.id === asFeatureId('Q'))!;
    const moved = move(after, { feature: now, vertices: [] }, 3000, [v('qm', 16, 7.9)]);
    expect(citedAt(moved, 'A', 3000)).toContain('qm@16,7.9');
    expect(citedAt(moved, 'Q', 3000)).toContain('qm@16,7.9');
    expect(overlapsAt(moved, 3000)).toEqual([]);
    expect(issuesAfterReload(moved)).toEqual([]);
  });

  it.each([0, 1, 2])('%s 目盛り外にある別の辺の中点は、接しているとき（0）だけ共有する（原則 9）', (cells) => {
    const east = 20 + cells / 10000000;
    const q = face('Q', [
      ['q0', 15, 0], ['q1', 40, 0], ['q2', 40, 20], ['q3', east, 20], ['qm', east, 15],
      ['q4', east, 10], ['q5', 15, 10],
    ]);
    const a = face('A', [['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const after = committed(addAndTrim(project([history('Q', 0, q)]), a).result).state;
    expect(citedAt(after, 'A', ADD_YEAR).some((c) => c.startsWith('qm@'))).toBe(cells === 0);
    expect(citedAt(after, 'Q', ADD_YEAR).some((c) => c.startsWith('qm@'))).toBe(true);
    expect(overlapsAt(after, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('継ぎ目をまたぐ斜めの切り口も同じ優先面の頂点に溶接する', () => {
    const q = face('Q', [
      ['q0', 170, 0], ['qm', -174, 8.03125], ['q1', -158, 16.0625], ['q2', -158, 24], ['q3', 170, 24],
    ]);
    const a = face('A', [['a0', 171, -2], ['a1', -173, -2], ['a2', -173, 12], ['a3', 171, 12]]);
    const result = committed(addAndTrim(project([history('Q', 0, q)]), a).result).state;
    expect(citedAt(result, 'A', ADD_YEAR)).toContain('qm@-174,8.03125');
    expect(citedAt(result, 'Q', ADD_YEAR)).toContain('qm@-174,8.03125');
    expect(overlapsAt(result, ADD_YEAR)).toEqual([]);
    expect(issuesAfterReload(result)).toEqual([]);
  });
});

describe('B322 の残り: 削りで溶接した角の後追いで面積 0 になったリング', () => {
  // D（0〜10・10〜20）の北東の角 v は 500 年に (11,23) へ動く。100 年に追加する N は (0,10)→
  // (10,10)→(11,23)→(0,20) で、D を優先して削ると (0,20)→(11,23)→(10,10)→v(10,20) が残る。
  // 後追いで v が 500 年に (11,23) へ動くと、同じリングの別の頂点と重なり、往復する面積 0 の
  // リングになる。全域を失う年は地物が存在しなくなる仕様（B77）なので、確定を拒否せず、500 年からは
  // N が存在しない形にする。
  const D = face('D', [['d0', 0, 10], ['d1', 10, 10], ['v', 10, 20], ['d3', 0, 20]]);
  const rootWithMovedCorner = (): DomainRoot =>
    move(project([history('D', 0, D)]), D, 500, [v('v', 11, 23)]);

  function addAt100(root: DomainRoot, piece: Piece) {
    const proposal = addProposal(piece, 100);
    const binding = bindingFor(root);
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    return applyToEnd(binding, proposal)(
      first.conflicts.map((c) => {
        const other = [c.a, c.b].find((p) => p.featureId !== piece.feature.id);
        if (other === undefined) throw new Error('相手が居ない');
        return { conflictId: c.id, priorityFeatureId: other.featureId, adjustFeatureId: piece.feature.id };
      }),
    );
  }

  it('面積 0 のリングだけなら、その年から居なくなり、確定は通る', () => {
    const root = rootWithMovedCorner();
    const N = face('N', [['n0', 0, 10], ['n1', 10, 10], ['n2', 11, 23], ['n3', 0, 20]]);
    const result = addAt100(root, N);
    const after = committed(result).state;
    expect(citedAt(after, 'N', 100)).toContain('v@10,20');
    expect(citedAt(after, 'N', 100)).toContain('n2@11,23');
    expect(citedAt(after, 'N', 499)).not.toEqual([]);
    expect(citedAt(after, 'N', 500)).toEqual([]);
    expect(citedAt(after, 'N', 600)).toEqual([]);
    expect(startsOf(after, 'D')).toEqual([0, 500]);
    expect(citedAt(after, 'D', 600)).toContain('v@11,23');
    expect(overlapsAt(after, 100)).toEqual([]);
    expect(overlapsAt(after, 600)).toEqual([]);
    expect(ringShapeViolationsIntroduced(root, after)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
    expect(committed(result).command.undo(after).state).toBe(root);
  });

  it('面積のある別のリングが残るなら、そのリングだけを残して居続ける', () => {
    const root = rootWithMovedCorner();
    const quad: readonly Corner[] = [['n0', 0, 10], ['n1', 10, 10], ['n2', 11, 23], ['n3', 0, 20]];
    const far: readonly Corner[] = [['f0', 30, 0], ['f1', 40, 0], ['f2', 40, 10], ['f3', 30, 10]];
    const N: Piece = {
      feature: createLeafFeature(
        asFeatureId('N'),
        createBasicAttributes('N', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-N'), quad.map(([id]) => asVertexId(id))),
          createTerritoryRing(asRingId('r-N-far'), far.map(([id]) => asVertexId(id))),
        ]),
      ),
      vertices: [...quad, ...far].map(([id, lon, lat]) => v(id, lon, lat)),
    };
    const after = committed(addAt100(root, N)).state;
    expect(citedAt(after, 'N', 100)).toContain('v@10,20');
    const at600 = citedAt(after, 'N', 600);
    expect(at600).toContain('f0@30,0');
    expect(at600).not.toContain('n2@11,23');
    expect(at600.some((c) => c.startsWith('v@'))).toBe(false);
    expect(overlapsAt(after, 600)).toEqual([]);
    expect(ringShapeViolationsIntroduced(root, after)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
  });
});

describe('削ってできた穴の角が、優先した面と一緒に後の年に外周の外へ動く（B482）', () => {
  const E = face('E', [['e0', 4, 4], ['e1', 8, 4], ['e2', 6, 7]]);
  const N = face('N', [['n0', 0, 0], ['n1', 12, 0], ['n2', 12, 12], ['n3', 0, 12]]);
  /** E の角 e2 を 3500 年に動かしてから、2000 年に E を囲む N を描き、E を残して N を削る。 */
  const surround = (lon: number, lat: number): { readonly root: DomainRoot; readonly after: DomainRoot } => {
    const root = move(project([history('E', 1000, E)]), E, 3500, [v('e0', 4, 4), v('e1', 8, 4), v('e2', lon, lat)]);
    return { root, after: committed(addAndTrim(root, N).result).state };
  };
  const ringsAt = (root: DomainRoot, year: number): number => {
    const n = featuresAt(root, timePointYear(year)).find((f) => f.id === N.feature.id);
    return n?.kind === 'leaf' ? n.shape.rings.length : 0;
  };
  const areaOfN = (root: DomainRoot, year: number): number => {
    const n = featuresAt(root, timePointYear(year)).find((f) => f.id === N.feature.id);
    if (n?.kind !== 'leaf') return 0;
    return netLonLatArea(resolveLeafShape(n.shape, verticesAt(root, timePointYear(year)))!);
  };

  // E の 3500 年の三角形のうち N（0〜12 の四角形）に入るのは、辺 e0-e1 と N の外周のあいだだけ。
  it.each([
    ['下の辺の外', 6, -3, 144 - ((4 + 12 / 7) / 2) * 4],
    ['角の斜め外', -2, -2, 144 - ((4 + 4 / 3) / 2) * 4],
  ])('%s: 3500 年は E のその年の形で削り直し、穴は外周につながる切り欠きになる', (_name, lon, lat, area) => {
    const { root, after } = surround(lon, lat);
    expect(ringsAt(after, 2000)).toBe(2);
    expect(ringsAt(after, 3500)).toBe(1);
    expect(areaOfN(after, 3500)).toBeCloseTo(area, 5);
    expect(overlapsAt(after, 3500)).toEqual([]);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(ringShapeViolationsIntroduced(root, after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
  });

  it.each([
    ['中で動く', 6, 8],
    ['外周の角にちょうど着く', 0, 0],
  ])('対照: %s。領土リングは壊れないので、穴の角は E と一緒に動いたまま（所有者の裁定 2026-11-08）', (_name, lon, lat) => {
    const { after } = surround(lon, lat);
    expect(ringsAt(after, 3500)).toBe(2);
    expect(citedAt(after, 'N', 3500)).toEqual(expect.arrayContaining(citedAt(after, 'E', 3500) as string[]));
    expect(issuesAfterReload(after)).toEqual([]);
  });
});
