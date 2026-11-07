// B154 — 追加の道具で既存の頂点へ吸着したとき、吸着先が後の年に動いていると記録が食い違う。
//
// 手順（バグ狩り 2026-11-08 の 1-1）: 0 年に甲を描く → 3000 年に甲の角を動かす → 2000 年に乙を描き、
// 甲の角へ吸着させる。直す前は、乙の錨が「2000 年から終わりなし」の 1 本で甲の角の id を 2000 年の
// 座標のまま持つので、3000 年に甲の錨（動いた座標）と同じ id の体が食い違い、開き直すと修復を聞かれた。
// 画面でも 3000 年の甲の角が元の位置に戻って見えた（頂点の表を全部の歴史から集めるとき古い体が勝つ）。
//
// 決まりは「頂点」で引いて吸着した場合（G1）と同じ: 吸着先が動く年の手前は共有し、その年から先は
// 自分の頂点を吸着した時の座標で持つ（その年で錨を割る）。確定の本物の経路（createLiveAddBinding）を通す。
//
// 分けるの新しい片も同じ穴を持っていた（片は元の地物の座標の変わらない頂点の id を使い回す。B136）。
// 隣と共有する角が後の年に動くと、片の 1 本の錨が古い座標のまま残る。末尾の describe。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import type { AddSnapshot } from '../domain/add/proposal';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  referencedVertexIds,
  type Feature,
} from '../domain/feature';
import { createCoordinate } from '../domain/coordinate';
import { createGeoParams } from '../domain/geo/geo-params';
import { freshIdPorts as knifeIds } from '../domain/knife/fixtures';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoice,
  INHERITANCE_SIDE,
  toEditProposal as splitToEdit,
} from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding, createLiveKnifeBinding, type DomainRoot } from './consistency-binding';
import { verticesAt } from './live-lookup';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Corner = readonly [id: string, lon: number, lat: number];
const face = (name: string, list: readonly Corner[]) => ({
  feature: createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
const history = (
  owner: string,
  entries: ReadonlyArray<{ readonly year: number; readonly features: readonly Feature[]; readonly vertices: readonly Vertex[] }>,
): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: entries.map((e) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
          features: e.features,
          vertices: createVertexStore(e.vertices),
        }),
        timePointYear(e.year),
      ),
    ),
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

// 甲（K）: 0 年の四角。3000 年に右上の角 k1 を内側へ動かす（乙と重ならない向き）。
const K = face('K', [['k0', 0, 10], ['k1', 10, 10], ['k2', 10, 0], ['k3', 0, 0]]);
const Kmoved = face('K', [['k0', 0, 10], ['k1', 8, 8], ['k2', 10, 0], ['k3', 0, 0]]);
// 丙（H）: 甲の右に離れて居る四角。2500 年に左上の角 h0 を内側へ動かす。
const H = face('H', [['h0', 20, 10], ['h1', 30, 10], ['h2', 30, 0], ['h3', 20, 0]]);
const Hmoved = face('H', [['h0', 22, 8], ['h1', 30, 10], ['h2', 30, 0], ['h3', 20, 0]]);

const kMovesAt3000 = (): DomainRoot =>
  project([
    history('K', [
      { year: 0, features: [K.feature], vertices: K.vertices },
      { year: 3000, features: [Kmoved.feature], vertices: Kmoved.vertices },
    ]),
  ]);

const ADD_YEAR = timePointYear(2000);

function addProposal(feature: Feature, vertices: readonly Vertex[], shared: ReadonlyArray<readonly [string, string]>) {
  const snapshot: AddSnapshot = {
    feature,
    vertices,
    sharedCandidateIds: new Map(shared.map(([v, f]) => [asVertexId(v), asFeatureId(f)] as [VertexId, FeatureId])),
  };
  return createEditProposal(feature.id, ADD_YEAR, snapshot);
}

function committed(result: ProcessResult<DomainRoot>) {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result;
}

function add(root: DomainRoot, proposal: ReturnType<typeof addProposal>) {
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  });
  return committed(binding.startProcess(proposal));
}

/** 開き直したときの検査（保存して読み直してから見る）。 */
function issuesAfterReload(root: DomainRoot): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}`,
  );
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
const bodyAt = (root: DomainRoot, year: number, id: string) =>
  getVertex(verticesAt(root, timePointYear(year)), asVertexId(id))?.coordinate;

describe('追加の道具で吸着した頂点が、後の年に動く（B154）', () => {
  it('面の 1 点を甲の角へ吸着: 動く年の手前は共有し、その年から先は自分の頂点を元の場所に持つ', () => {
    const root = kMovesAt3000();
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const result = add(root, addProposal(O.feature, O.vertices, [['k1', 'K']]));
    const after = result.state;

    // 3000 年の甲の角は動いたまま（戻って見えない）。
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    // 2000〜2999 年は甲の角を共有する。
    expect(citedAt(after, 'O', 2000)).toContain('k1@10,10');
    // 3000 年からは自分の頂点を吸着した時の座標で持ち、甲の角の id を引かない。
    const later = citedAt(after, 'O', 3000);
    expect(later.some((c) => c.startsWith('k1@'))).toBe(false);
    expect(later.filter((c) => c.endsWith('@10,10'))).toHaveLength(1);
    expect(startsOf(after, 'O')).toEqual([2000, 3000]);
    // 甲の履歴には触らない。
    expect(after.histories.find((h) => h.featureId === asFeatureId('K'))).toBe(root.histories[0]);
    // 保存して開き直しても何も聞かれない。
    expect(issuesAfterReload(after)).toEqual([]);
    // 取り消し 1 回で元に戻る。
    expect(result.command.undo(after).state).toBe(root);
  });

  it('面の 2 点を甲の辺の両端へ吸着（動くのは片方だけ）: 動かない側は共有のまま', () => {
    const root = kMovesAt3000();
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 0], ['k2', 10, 0]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K'], ['k2', 'K']])).state;
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(citedAt(after, 'O', 2000)).toEqual(expect.arrayContaining(['k1@10,10', 'k2@10,0']));
    const later = citedAt(after, 'O', 3000);
    expect(later).toContain('k2@10,0');
    expect(later.some((c) => c.startsWith('k1@'))).toBe(false);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('吸着先が別々の年に動く 2 点: 年の早い順に割る', () => {
    const root = project([
      history('K', [
        { year: 0, features: [K.feature], vertices: K.vertices },
        { year: 3000, features: [Kmoved.feature], vertices: Kmoved.vertices },
      ]),
      history('H', [
        { year: 0, features: [H.feature], vertices: H.vertices },
        { year: 2500, features: [Hmoved.feature], vertices: Hmoved.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['h0', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K'], ['h0', 'H']])).state;
    expect(startsOf(after, 'O')).toEqual([2000, 2500, 3000]);
    expect(citedAt(after, 'O', 2000)).toEqual(expect.arrayContaining(['k1@10,10', 'h0@20,10']));
    const at2500 = citedAt(after, 'O', 2500);
    expect(at2500).toContain('k1@10,10');
    expect(at2500.some((c) => c.startsWith('h0@'))).toBe(false);
    expect(at2500.filter((c) => c.endsWith('@20,10'))).toHaveLength(1);
    const at3000 = citedAt(after, 'O', 3000);
    expect(at3000.some((c) => c.startsWith('k1@') || c.startsWith('h0@'))).toBe(false);
    expect(at3000.filter((c) => c.endsWith('@10,10') || c.endsWith('@20,10'))).toHaveLength(2);
    expect(bodyAt(after, 2500, 'h0')).toEqual({ lon: 22, lat: 8 });
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('点の追加で甲の角へ吸着しても同じ', () => {
    const root = kMovesAt3000();
    const P = createPointFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), COLOR, asVertexId('k1'));
    const after = add(root, addProposal(P, [createVertex(asVertexId('k1'), { lon: 10, lat: 10 })], [['k1', 'K']])).state;
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(citedAt(after, 'P', 2000)).toEqual(['k1@10,10']);
    expect(citedAt(after, 'P', 3000)).toHaveLength(1);
    expect(citedAt(after, 'P', 3000)[0]).toMatch(/@10,10$/);
    expect(citedAt(after, 'P', 3000)[0]).not.toMatch(/^k1@/);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('線の追加で甲の角へ吸着しても同じ', () => {
    const root = kMovesAt3000();
    const L = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 9999), COLOR, [
      asVertexId('k1'),
      asVertexId('l1'),
    ]);
    const vertices = [createVertex(asVertexId('k1'), { lon: 10, lat: 10 }), createVertex(asVertexId('l1'), { lon: 20, lat: 20 })];
    const after = add(root, addProposal(L, vertices, [['k1', 'K']])).state;
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(citedAt(after, 'L', 2000)).toEqual(['k1@10,10', 'l1@20,20']);
    expect(citedAt(after, 'L', 3000)[0]).toMatch(/@10,10$/);
    expect(citedAt(after, 'L', 3000)[0]).not.toMatch(/^k1@/);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('甲の角が乙の側へ動く: 3000 年の重なりを板で聞き、甲を残すと乙が削られ、開き直しても何も聞かれない', () => {
    // 3000 年に k1 を乙の内側（12,12）へ動かす。乙は 3000 年から自分の頂点を (10,10) に持つので、甲が食い込む。
    const Kout = face('K', [['k0', 0, 10], ['k1', 12, 12], ['k2', 10, 0], ['k3', 0, 0]]);
    const root = project([
      history('K', [
        { year: 0, features: [K.feature], vertices: K.vertices },
        { year: 3000, features: [Kout.feature], vertices: Kout.vertices },
      ]),
    ]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const proposal = addProposal(O.feature, O.vertices, [['k1', 'K']]);
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    expect(first.conflicts.map((c) => (c.slices ?? []).map((t) => t.year))).toEqual([[3000]]);
    const result = committed(
      binding.applyResolutionsFor(proposal)(
        first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('K'), adjustFeatureId: O.feature.id })),
      ),
    );
    const after = result.state;
    expect(citedAt(after, 'O', 2000)).toContain('k1@10,10');
    // 3000 年の乙は甲の角の id を古い座標で持たない（削った形が甲の動いた角を同じ座標で引くのはよい）。
    expect(citedAt(after, 'O', 3000)).not.toContain('k1@10,10');
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 12, lat: 12 });
    expect(issuesAfterReload(after)).toEqual([]);
    expect(result.command.undo(after).state).toBe(root);
  });

  it('自分の頂点の id が、読み込んだ記録に既にある id と重ならない（GPT の審査）', () => {
    // 別の地物 N が、割った先の id の決まった形（vertex:O@k1）とその次の候補を別の座標で既に持つ。
    const N = face('N', [['vertex:O@k1', 40, 40], ['vertex:O@k1~2', 50, 40], ['n2', 50, 50]]);
    const root = project([
      ...kMovesAt3000().histories,
      history('N', [{ year: 0, features: [N.feature], vertices: N.vertices }]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const proposal = addProposal(O.feature, O.vertices, [['k1', 'K']]);
    const after = add(root, proposal).state;
    const later = citedAt(after, 'O', 3000);
    expect(later.some((c) => c.startsWith('k1@') || c.startsWith('vertex:O@k1@') || c.startsWith('vertex:O@k1~2@'))).toBe(false);
    expect(later.filter((c) => c.endsWith('@10,10'))).toHaveLength(1);
    expect(issuesAfterReload(after)).toEqual([]);
    // 再実行しても同じ id になる（決定的）。
    expect(citedAt(add(root, proposal).state, 'O', 3000)).toEqual(later);
  });

  it('吸着先が後の年に動かないなら、今までどおり 1 本の錨で共有する', () => {
    const root = project([history('K', [{ year: 0, features: [K.feature], vertices: K.vertices }])]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K']])).state;
    expect(startsOf(after, 'O')).toEqual([2000]);
    expect(citedAt(after, 'O', 5000)).toContain('k1@10,10');
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('先に吸着してから後の年に動かす順は、もとから正しい（比べた入力）', () => {
    // 吸着先の角が動く年が、追加の年より前なら割らない（動いた後の座標へ吸着している）。
    const root = kMovesAt3000();
    const O = face('O', [['k1', 8, 8], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const proposal = createEditProposal(O.feature.id, timePointYear(3500), {
      feature: O.feature,
      vertices: O.vertices,
      sharedCandidateIds: new Map([[asVertexId('k1'), asFeatureId('K')]]),
    } satisfies AddSnapshot);
    const after = add(root, proposal).state;
    expect(startsOf(after, 'O')).toEqual([3500]);
    expect(issuesAfterReload(after)).toEqual([]);
  });
});

describe('分けるの新しい片が使い回した角が、後の年に動く（B154 の同じ穴）', () => {
  it('隣と共有する角を隣が後の年に動かす: 片はその年から自分の頂点を元の場所に持ち、開き直しても何も聞かれない', () => {
    // A は 0〜10 の四角（1000 年と 1500 年の錨）。右下の角 a1 を三角の隣 N と共有し、1500 年に N と一緒に動いた。
    const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]);
    const Amoved = face('A', [['a0', 0, 0], ['a1', 12, -1], ['a2', 10, 10], ['a3', 0, 10]]);
    const N = face('N', [['a1', 10, 0], ['n0', 20, 0], ['n1', 20, -5]]);
    const Nmoved = face('N', [['a1', 12, -1], ['n0', 20, 0], ['n1', 20, -5]]);
    const root = project([
      history('A', [
        { year: 1000, features: [A.feature], vertices: A.vertices },
        { year: 1500, features: [Amoved.feature], vertices: Amoved.vertices },
      ]),
      history('N', [
        { year: 1000, features: [N.feature], vertices: N.vertices },
        { year: 1500, features: [Nmoved.feature], vertices: Nmoved.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    // 1000 年に経度 4 で縦に分け、東の片（a1・a2 を使い回す）を新しい地物にする。
    const store = createVertexStore(A.vertices);
    const split = assembleSplitProposal({
      target: A.feature,
      store: store.byId,
      result: executeSplit(A.feature, store, createOpenKnifeLine([createCoordinate(4, -5), createCoordinate(4, 15)]))!,
      choice: createInheritanceChoice(INHERITANCE_SIDE.B),
      nonInherited: { attributes: createBasicAttributes('片', 0, 9999), color: COLOR },
      ids: knifeIds(),
    });
    const piece = split.newFeature.id;
    const proposal = splitToEdit(split, timePointYear(1000));
    let n = 0;
    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    // 1500 年の A（分けていない形）と片が重なるので板が出る。片を残し、A を削る。
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    const result = committed(
      binding.applyResolutionsFor(proposal)(
        first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: piece, adjustFeatureId: A.feature.id })),
      ),
    );
    const after = result.state;
    const name = String(piece);
    expect(citedAt(after, name, 1000)).toContain('a1@10,0');
    const later = citedAt(after, name, 1500);
    expect(later.some((c) => c.startsWith('a1@'))).toBe(false);
    expect(later.filter((c) => c.endsWith('@10,0'))).toHaveLength(1);
    expect(bodyAt(after, 1500, 'a1')).toEqual({ lon: 12, lat: -1 });
    expect(issuesAfterReload(after)).toEqual([]);
    expect(result.command.undo(after).state).toBe(root);
  });
});
