// B154 — 追加の道具で既存の頂点へ吸着したとき、吸着先が後の年に動いていると記録が食い違う。
//
// 手順（バグ狩り 2026-11-08 の 1-1）: 0 年に甲を描く → 3000 年に甲の角を動かす → 2000 年に乙を描き、
// 甲の角へ吸着させる。直す前は、乙の錨が「2000 年から終わりなし」の 1 本で甲の角の id を 2000 年の
// 座標のまま持つので、3000 年に甲の錨（動いた座標）と同じ id の体が食い違い、開き直すと修復を聞かれた。
// 画面でも 3000 年の甲の角が元の位置に戻って見えた（頂点の表を全部の歴史から集めるとき古い体が勝つ）。
//
// 決まり（所有者の裁定 2026-11-08）は「頂点」で引いて吸着した場合（G1）と同じ: 吸着先が動く年の手前は
// 吸着した時の座標で共有し、**その年から先は吸着先と一緒に動く**（その年で錨を割り、先の片は動いた座標で
// 持つ）。先に吸着してから後の年に吸着先を動かした記録と同じ形になる。確定の本物の経路（createLiveAddBinding）
// を通す。順番を入れ替えて記録を比べる検査は `domain/editing/apply-proposal.snap-follow.test.ts`。
//
// 分けるの新しい片も同じ穴を持っていた（片は元の地物の座標の変わらない頂点の id を使い回す。B136）。
// 隣と共有する角が後の年に動くと、片の 1 本の錨が古い座標のまま残る。末尾の describe。

import { describe, expect, it, vi } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, createEditProposal, type ProcessResult, type ProcessProgress } from '../domain/consistency/index';
import type { AddSnapshot } from '../domain/add/proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import {
  createLeafFeature,
  createLineFeature,
  referencedVertexIds,
  type Feature,
} from '../domain/feature';
import { createCoordinate } from '../domain/coordinate';
import { freshIdPorts as knifeIds } from '../domain/knife/fixtures';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import {
  createInheritanceChoice,
  createInheritanceChoiceAt,
  INHERITANCE_SIDE,
  toEditProposal as splitToEdit,
} from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, projectsEqual, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { participantDisplayName } from './conflict/participant-name';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { createLiveAddBinding, createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { verticesAt } from './live-lookup';
import { RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';
import { formatTimePoint } from './timeline/time-display';
import { applyToEnd } from '../test-support/apply-to-end';
import { splitOnScreen } from '../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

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
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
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

function bindingFor(root: DomainRoot) {
  let n = 0;
  return createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  });
}

function add(root: DomainRoot, proposal: ReturnType<typeof addProposal>) {
  return committed(bindingFor(root).startProcess(proposal));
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
  it('面の 1 点を甲の角へ吸着: 動く年の手前は吸着した時の座標で共有し、その年から先は甲の角と一緒に動く', () => {
    const root = kMovesAt3000();
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const result = add(root, addProposal(O.feature, O.vertices, [['k1', 'K']]));
    const after = result.state;

    // 3000 年の甲の角は動いたまま（戻って見えない）。
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    // 2000〜2999 年は甲の角を吸着した時の座標で共有する。
    expect(citedAt(after, 'O', 2000)).toContain('k1@10,10');
    // 3000 年からも甲の角の id を引き、動いた座標で持つ（一緒に動く）。
    expect(citedAt(after, 'O', 3000)).toContain('k1@8,8');
    expect(startsOf(after, 'O')).toEqual([2000, 3000]);
    // 甲の履歴には触らない。
    expect(after.histories.find((h) => h.featureId === asFeatureId('K'))).toBe(root.histories[0]);
    // 保存して開き直しても何も聞かれない。
    expect(issuesAfterReload(after)).toEqual([]);
    // 取り消し 1 回で元に戻る。
    expect(result.command.undo(after).state).toBe(root);
  });

  it('面の 2 点を甲の辺の両端へ吸着（動くのは片方だけ）: 動かない側はそのまま、動く側だけ一緒に動く', () => {
    const root = kMovesAt3000();
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 0], ['k2', 10, 0]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K'], ['k2', 'K']])).state;
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(citedAt(after, 'O', 2000)).toEqual(expect.arrayContaining(['k1@10,10', 'k2@10,0']));
    expect(citedAt(after, 'O', 3000)).toEqual(expect.arrayContaining(['k1@8,8', 'k2@10,0']));
    expect(startsOf(after, 'O')).toEqual([2000, 3000]);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('吸着先が別々の年に動く 2 点: 年の早い順に割り、それぞれの年の座標で持つ', () => {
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
    expect(citedAt(after, 'O', 2500)).toEqual(expect.arrayContaining(['k1@10,10', 'h0@22,8']));
    expect(citedAt(after, 'O', 3000)).toEqual(expect.arrayContaining(['k1@8,8', 'h0@22,8']));
    expect(bodyAt(after, 2500, 'h0')).toEqual({ lon: 22, lat: 8 });
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 8, lat: 8 });
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('吸着先が何度も動く: 動くたびに錨が増え、座標の変わらない錨では増えない', () => {
    const Kagain = face('K', [['k0', 0, 10], ['k1', 6, 6], ['k2', 10, 0], ['k3', 0, 0]]);
    const root = project([
      history('K', [
        { year: 0, features: [K.feature], vertices: K.vertices },
        { year: 3000, features: [Kmoved.feature], vertices: Kmoved.vertices },
        { year: 3500, features: [Kmoved.feature], vertices: Kmoved.vertices },
        { year: 4000, features: [Kagain.feature], vertices: Kagain.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K']])).state;
    expect(startsOf(after, 'O')).toEqual([2000, 3000, 4000]);
    expect(citedAt(after, 'O', 3500)).toContain('k1@8,8');
    expect(citedAt(after, 'O', 4000)).toContain('k1@6,6');
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('線の追加で、3000 年に動く川（線）の端へ吸着しても同じ（線情報どうしの共有）', () => {
    const river = createLineFeature(asFeatureId('R'), createBasicAttributes('R', 0, 9999), COLOR, [
      asVertexId('r0'),
      asVertexId('r1'),
    ]);
    const riverAt = (end: readonly [number, number]) => [
      createVertex(asVertexId('r0'), { lon: 0, lat: 30 }),
      createVertex(asVertexId('r1'), { lon: end[0], lat: end[1] }),
    ];
    const root = project([
      history('R', [
        { year: 0, features: [river], vertices: riverAt([10, 30]) },
        { year: 3000, features: [river], vertices: riverAt([8, 28]) },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const L = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 9999), COLOR, [
      asVertexId('r1'),
      asVertexId('l1'),
    ]);
    const vertices = [createVertex(asVertexId('r1'), { lon: 10, lat: 30 }), createVertex(asVertexId('l1'), { lon: 20, lat: 40 })];
    const after = add(root, addProposal(L, vertices, [['r1', 'R']])).state;
    expect(bodyAt(after, 3000, 'r1')).toEqual({ lon: 8, lat: 28 });
    expect(citedAt(after, 'L', 2000)).toEqual(['r1@10,30', 'l1@20,40']);
    expect(citedAt(after, 'L', 3000)).toEqual(['r1@8,28', 'l1@20,40']);
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('一緒に動いた乙が 3000 年に第三の面と重なる: 板で聞き、第三の面を残すと乙が削られ、開き直しても何も聞かれない', () => {
    // 3000 年に k1 を左上 (5,15) へ動かす。乙は 3000 年からその角を (5,15) に持つので、2000 年には乙の
    // 外にあった小さな面 W（経度 6〜9、緯度 15〜18）を 3000 年に覆う。甲と W は重ならない。
    const Kout = face('K', [['k0', 0, 10], ['k1', 5, 15], ['k2', 10, 0], ['k3', 0, 0]]);
    const W = face('W', [['w0', 6, 15], ['w1', 9, 15], ['w2', 9, 18], ['w3', 6, 18]]);
    const root = project([
      history('K', [
        { year: 0, features: [K.feature], vertices: K.vertices },
        { year: 3000, features: [Kout.feature], vertices: Kout.vertices },
      ]),
      history('W', [{ year: 0, features: [W.feature], vertices: W.vertices }]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const proposal = addProposal(O.feature, O.vertices, [['k1', 'K']]);
    const binding = bindingFor(root);
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    expect(first.conflicts.map((c) => (c.slices ?? []).map((t) => t.year))).toEqual([[3000]]);
    expect(first.conflicts[0]!.id).toBe('O__W');
    const result = committed(
      applyToEnd(binding, proposal)(
        first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('W'), adjustFeatureId: O.feature.id })),
      ),
    );
    const after = result.state;
    expect(citedAt(after, 'O', 2000)).toContain('k1@10,10');
    // 3000 年の乙は甲の角の id を動いた座標で持ち、W のぶんが削られている。
    expect(citedAt(after, 'O', 3000)).toContain('k1@5,15');
    expect(citedAt(after, 'O', 3000).length).toBeGreaterThan(4);
    expect(bodyAt(after, 3000, 'k1')).toEqual({ lon: 5, lat: 15 });
    // W の歴史の錨は増えない（B368）。乙の削った角 (6,16)・(8,18) は W の西と北の辺の途中に乗るので、W は 0 年の
    // 錨にその角を同じ id の頂点として持つ（共有頂点。B198）。一直線上の頂点なので、2000 年の W も形は同じで、元の 4
    // つの角もそのまま参照する。
    expect(startsOf(after, 'W')).toEqual([0]);
    expect(citedAt(after, 'W', 2000)).toEqual(citedAt(after, 'W', 3000));
    expect(citedAt(after, 'W', 2000).filter((c) => c.startsWith('w'))).toEqual(citedAt(root, 'W', 2000));
    const cornersOnW = citedAt(after, 'W', 3000).filter((c) => !c.startsWith('w'));
    expect(cornersOnW.sort()).toEqual(citedAt(after, 'O', 3000).filter((c) => /@(6,16|8,18)$/.test(c)).sort());
    expect(cornersOnW).toHaveLength(2);
    expect(issuesAfterReload(after)).toEqual([]);
    expect(result.command.undo(after).state).toBe(root);
  });

  it('一緒に動いた乙の輪が 3000 年に自分と交わる: 確定を断る（先に吸着して後で動かす順で編集の関門が断るのと同じ）', () => {
    // 甲は細い三角で、頂点 k1 が 3000 年に (32,14) へ動く。乙は k1 を左の角に持つ凧形で、k1 が右へ抜けると
    // 乙の辺 (20,8)–k1 が辺 (20,20)–(30,10) と交わる。甲と乙はどの年も重ならない（接するだけ）。
    const Kthin = face('K', [['k1', 10, 10], ['k2', 34, -20], ['k3', 30, -20]]);
    const KthinMoved = face('K', [['k1', 32, 14], ['k2', 34, -20], ['k3', 30, -20]]);
    const root = project([
      history('K', [
        { year: 0, features: [Kthin.feature], vertices: Kthin.vertices },
        { year: 3000, features: [KthinMoved.feature], vertices: KthinMoved.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 20], ['o2', 30, 10], ['o3', 20, 8]]);
    const result = bindingFor(root).startProcess(addProposal(O.feature, O.vertices, [['k1', 'K']]));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error(result.status);
    expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
    // メッセージは追加のツールがそのまま返すため、どの面のどの年の形がどう壊れるかを示す（文言の
    // 表から）。
    expect(result.message).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedCreate(
        RING_BREAK_PHRASE_TEXT.selfCross,
        RING_HIERARCHY_GATE_STRINGS.where(
          participantDisplayName(O.feature, ADD_YEAR),
          formatTimePoint(timePointYear(3000)),
        ),
      ),
    );
  });

  it('線の隣り合う 2 点が後の年に同じ点になる: 確定を断る（B420 の残り）', () => {
    // 甲の角 k1 (10,10) が 3000 年に k2 (10,0) の点へ動く。2000 年に k1→k2 の線を描くと、描いた
    // 年は正しいが 3000 年から長さ 0 の辺になる。面の自己交差と同じ検査で拒否する。
    const Kcorner = face('K', [['k0', 0, 10], ['k1', 10, 0], ['k2', 10, 0], ['k3', 0, 0]]);
    const root = project([
      history('K', [
        { year: 0, features: [K.feature], vertices: K.vertices },
        { year: 3000, features: [Kcorner.feature], vertices: Kcorner.vertices },
      ]),
    ]);
    const L = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 9999), COLOR, [
      asVertexId('k1'),
      asVertexId('k2'),
    ]);
    const vertices = [
      createVertex(asVertexId('k1'), { lon: 10, lat: 10 }),
      createVertex(asVertexId('k2'), { lon: 10, lat: 0 }),
    ];
    const result = bindingFor(root).startProcess(
      addProposal(L, vertices, [
        ['k1', 'K'],
        ['k2', 'K'],
      ]),
    );
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error(result.status);
    expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(result.message).toContain(RING_BREAK_PHRASE_TEXT.lineZeroLengthEdge);
  });

  it('吸着先が後の年に動かないなら、今までどおり 1 本の錨で共有する', () => {
    const root = project([history('K', [{ year: 0, features: [K.feature], vertices: K.vertices }])]);
    const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const after = add(root, addProposal(O.feature, O.vertices, [['k1', 'K']])).state;
    expect(startsOf(after, 'O')).toEqual([2000]);
    expect(citedAt(after, 'O', 5000)).toContain('k1@10,10');
    expect(issuesAfterReload(after)).toEqual([]);
  });

  it('吸着先が動いた後の年に吸着する: 動いた後の座標へ吸着しているので割らない', () => {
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

describe('分けるの新しい片の角を共有する隣が、後の年に動く（B154 の同じ穴）', () => {
  it('隣と共有する角を隣が先に後の年へ動かしてある: 片は動かず、動いた分の土地は元の地物に残り、開き直しても何も聞かれない', () => {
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
    // 1000 年に経度 4 で縦に分割し、東側を新しい地物にする。a1・a2 は 1500 年の記録でも参照されているので、東側の
    // 地物は新しい頂点を参照する。
    const store = createVertexStore(A.vertices);
    const split = splitOnScreen(root, timePointYear(1000), {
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
      applyToEnd(binding, proposal)(
        first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: piece, adjustFeatureId: A.feature.id })),
      ),
    );
    const after = result.state;
    const name = String(piece);
    // 1000 年は、片と隣が同じ頂点を引く。
    const corner = citedAt(after, name, 1000).find((x) => x.endsWith('@10,0'));
    expect(corner).not.toBe('a1@10,0');
    expect(citedAt(after, 'N', 1000)).toContain(corner);
    // 1500 年に隣は動き、片は動かない。片と隣の間の土地は A が持つ。
    expect(startsOf(after, name)).toEqual([1000]);
    expect(citedAt(after, 'N', 1500)).toContain('a1@12,-1');
    expect(citedAt(after, 'A', 1500)).toEqual(expect.arrayContaining(['a1@12,-1', corner]));
    expect(bodyAt(after, 1500, 'a1')).toEqual({ lon: 12, lat: -1 });
    expect(issuesAfterReload(after)).toEqual([]);
    expect(result.command.undo(after).state).toBe(root);
  });

  it('隣がもともと自分の辺に触れている面でも、共有辺の途中で分けるだけなら断らない（GPT の審査 2）', () => {
    // S と N は辺 a–b を共有する。N は頂点 x が辺 a–b の途中に触れている（もとから自己接触）。S を
    // 経度 5 で分割すると N の辺 a–b に切り口が入り、触れている辺の組が 2 から 4 に増えて見えるが、N
    // の形は変わっていない。形状のチェックは分割した片だけを確認する。
    const S = face('S', [['a', 0, 0], ['f', 0, -10], ['g', 10, -10], ['b', 10, 0]]);
    const N = face('N', [['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['x', 5, 0], ['d', 0, 10]]);
    const root = project([
      history('S', [{ year: 1000, features: [S.feature], vertices: S.vertices }]),
      history('N', [{ year: 1000, features: [N.feature], vertices: N.vertices }]),
    ]);
    const store = createVertexStore(S.vertices);
    const split = splitOnScreen(root, timePointYear(1000), {
      target: S.feature,
      store: store.byId,
      result: executeSplit(S.feature, store, createOpenKnifeLine([createCoordinate(5, -11), createCoordinate(5, 1)]))!,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: createBasicAttributes('片', 0, 9999), color: COLOR },
      ids: knifeIds(),
    });
    let n = 0;
    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const result = committed(binding.startProcess(splitToEdit(split, timePointYear(1000))));
    // N には切り口が 1 つ入る（5 点 → 6 点）。
    expect(citedAt(result.state, 'N', 1000)).toHaveLength(6);
    expect(issuesAfterReload(result.state)).toEqual([]);
  });
});

// B213 の約束の範囲 (d): 吸着の確定が残す「吸着したことの記録」は、取り消し・やり直しで記録と一緒に戻る。取り消した
// 後に、より古い年に吸着した地物を足しても、取り消した再吸着には追従しない。実際の確定経路（「頂点」の道具の
// createLiveShapeEditBinding と、追加の道具の createLiveAddBinding）を通す。年順の形状記録の比較は
// `domain/editing/apply-proposal.snap-scope.test.ts`。
describe('吸着したことの記録は、取り消し・やり直しで一緒に戻る（B213 の約束の範囲 (d)）', () => {
  // 吸着し直す先は面（右下へ細く延びる三角 E の角 e）。甲の右上に角 k1 で接する三角 P を 2000 年に追加の道具で
  // 足す。k1 が e へ移っても、甲・E・P は角 1 点で接するだけで重ならない（共有頂点を作れるのは、面情報どうしと
  // 線情報どうしだけ）。
  const Eface = face('E', [['e', 12, 12], ['ef1', 30, 8], ['ef2', 30, 4]]);
  const beforeFaces = project([
    history('K', [{ year: 0, features: [K.feature], vertices: K.vertices }]),
    history('E', [{ year: 0, features: [Eface.feature], vertices: Eface.vertices }]),
  ]);
  /** 3000 年に、甲の右上の角 k1 を「頂点」の道具で面 E の角 e へ吸着する。 */
  function snapK1ToE(root: DomainRoot) {
    const snapshot: FeatureSnapshot = {
      feature: K.feature,
      vertices: [createVertex(asVertexId('k1'), { lon: 11.8, lat: 11.9 })],
      sharePair: { dragged: asVertexId('k1'), target: asVertexId('e') },
    };
    let n = 0;
    const binding = createLiveShapeEditBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`snap-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`snap-r-${String((n += 1))}`),
    }, UI_COMMAND_LABEL.VertexMove);
    return committed(binding.startProcess(createEditProposal(K.feature.id, timePointYear(3000), snapshot)));
  }
  const P = face('P', [['k1', 10, 10], ['p1', 20, 25], ['p2', 10, 25]]);
  const addP = (root: DomainRoot): DomainRoot => add(root, addProposal(P.feature, P.vertices, [['k1', 'K']])).state;

  it('確定で記録が 1 つ残り、取り消すと記録ごと前の状態に戻り、やり直すと戻る', () => {
    const result = snapK1ToE(beforeFaces);
    const after = result.state;
    expect(after.snapMarks).toEqual([{ at: timePointYear(3000), from: asVertexId('k1'), to: asVertexId('e') }]);
    expect(result.command.undo(after).state).toBe(beforeFaces);
    expect(beforeFaces.snapMarks).toBeUndefined();
    expect(result.command.redo(beforeFaces).state).toBe(after);
  });

  it('取り消したあとで k1 へ吸着した面を足すと、3000 年も k1 のまま。やり直した記録に足すと 3000 年から e を引く', () => {
    expect(issuesAfterReload(beforeFaces)).toEqual([]);
    const result = snapK1ToE(beforeFaces);
    expect(result.state.snapMarks).toEqual([{ at: timePointYear(3000), from: asVertexId('k1'), to: asVertexId('e') }]);
    expect(result.command.undo(result.state).state).toBe(beforeFaces);
    const undone = result.command.undo(result.state).state;
    expect(citedAt(addP(undone), 'P', 3000)[0]).toBe('k1@10,10');
    const redone = result.command.redo(undone).state;
    expect(citedAt(addP(redone), 'P', 2000)[0]).toBe('k1@10,10');
    expect(citedAt(addP(redone), 'P', 3000)[0]).toBe('e@12,12');
    expect(issuesAfterReload(addP(redone))).toEqual([]);
  });
});

// B278 の修正（a9343ac4）に対する GPT の審査の指摘 1・2: 分割の後に、継承先や隣の面の角へ吸着した面が、その角のより
// 新しい年の記録に追従するかを検証する。分割はより新しい歴史の錨で頂点の id を新しい id へ付け替える。そのため、付け
// 替えた年と付け替えない年で同じ角が別の id になると、その間に吸着した面は付け替えた id に追従し、付け替えない年から
// 角と離れてしまう。
describe('分割の後に、継承先や隣の面の角へ吸着した面が、その角の後の年の記録を追う（B278 の審査）', () => {
  // P = (0,0)-(20,20)。1200 年に y=10 で南北に分け、南を継承先にする（競合解決では新しい北の片を優先）。
  const P = face('P', [
    ['p0', 0, 0],
    ['p1', 20, 0],
    ['p2', 20, 20],
    ['p3', 0, 20],
  ]);

  function splitSouth(root: DomainRoot): DomainRoot {
    const at = timePointYear(1200);
    const store = createVertexStore(P.vertices);
    const result = executeSplit(P.feature, store, createOpenKnifeLine([createCoordinate(-5, 10), createCoordinate(21, 10)]));
    if (result === undefined) throw new Error('分けられない線');
    const south = (result.pieces ?? []).findIndex((piece) => piece.area.flat(2).every((point) => point.lat <= 10));
    expect(south).toBeGreaterThanOrEqual(0);
    const ids = knifeIds();
    const split = splitOnScreen(root, at, {
      target: P.feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(south),
      nonInherited: { attributes: createBasicAttributes('北の片', 0, 9999), color: COLOR },
      ids,
    });
    const proposal = splitToEdit(split, at);
    const binding = createLiveKnifeBinding({ getRoot: () => root, ...ids });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) return committed(first).state;
    return committed(
      applyToEnd(binding, proposal)(
        first.conflicts.map((conflict) => ({
          conflictId: conflict.id,
          priorityFeatureId: split.newFeature.id,
          adjustFeatureId: P.feature.id,
        })),
      ),
    ).state;
  }

  /** 2000 年に、地物 `owner` の (0,0) の角へ吸着した三角 O を西に描く。 */
  function addWest(root: DomainRoot, owner: string): DomainRoot {
    expect(issuesAfterReload(root)).toEqual([]);
    const corner = citedAt(root, owner, 2000).find((vertex) => vertex.endsWith('@0,0'));
    expect(corner).toBeDefined();
    const id = corner!.split('@')[0]!;
    const O = face('O', [
      [id, 0, 0],
      ['o1', -4, 4],
      ['o2', -4, 1],
    ]);
    const state = add(root, addProposal(O.feature, O.vertices, [[id, owner]])).state;
    expect(issuesAfterReload(state)).toEqual([]);
    expect(citedAt(state, 'O', 2000)).toContain(corner);
    return state;
  }

  /** その年に地物 `owner` が座標 (lon,lat) で引く頂点の「id@座標」。 */
  const cornerAt = (root: DomainRoot, owner: string, year: number, lon: number, lat: number) =>
    citedAt(root, owner, year).find((vertex) => vertex.endsWith(`@${String(lon)},${String(lat)}`));

  it('継承先の角へ吸着した面は、継承先の角が後の年（3000 年）に動くと一緒に動く', () => {
    const renamed = { ...P.feature, attributes: createBasicAttributes('改名後の P', 0, 9999) };
    const moved = P.vertices.map((vertex) =>
      vertex.id === asVertexId('p0') ? createVertex(vertex.id, createCoordinate(0, 2)) : vertex,
    );
    const root = project([
      history('P', [
        { year: 1000, features: [P.feature], vertices: P.vertices },
        { year: 1400, features: [renamed], vertices: P.vertices },
        { year: 3000, features: [renamed], vertices: moved },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const state = addWest(splitSouth(root), 'P');
    const pCorner = cornerAt(state, 'P', 3000, 0, 2);
    expect(pCorner).toBeDefined();
    expect(citedAt(state, 'O', 3000)).toContain(pCorner);
  });

  it('分割した元の地物が後の年に終わっても、残る隣の面の角への吸着は続く', () => {
    const N = face('N', [
      ['p0', 0, 0],
      ['n1', -4, 0],
      ['n2', -4, -4],
    ]);
    const renamed = { ...N.feature, attributes: createBasicAttributes('改名後の N', 0, 9999) };
    const p = history('P', [{ year: 1000, features: [P.feature], vertices: P.vertices }]);
    const root = project([
      { ...p, series: { entries: [createAnchorEntry(p.series.entries[0]!.anchor, timePointYear(1000), timePointYear(2500))] } },
      history('N', [
        { year: 1000, features: [N.feature], vertices: N.vertices },
        { year: 3500, features: [renamed], vertices: N.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const state = addWest(splitSouth(root), 'N');
    expect(citedAt(state, 'P', 2500)).toEqual([]);
    for (const year of [2500, 3600]) {
      const nCorner = cornerAt(state, 'N', year, 0, 0);
      expect(nCorner, `${String(year)} 年`).toBeDefined();
      expect(citedAt(state, 'O', year), `${String(year)} 年`).toContain(nCorner);
    }
  });

  // お手紙 file-zukan 2026-12-10 の指摘 4: 分割した年より新しい「吸着したことの記録」（分割前に確定したもの）が指す
  // 角の名前と、記録が参照する角の名前が違うと、その記録を使う追従処理で、後から追加した地物が追従しない。分割は、
  // 新しくできた地物が参照しない角の名前を変更しない（B368 の S6）ので、どちらも元の名前のまま一致する。
  it('後の年（1500 年）に継承先の角へ吸着してから、前の年（1200 年）に分割しても、吸着した角へ後から吸着した面は 1500 年から付いて行く', () => {
    // 甲（K）: P の西の三角。角 k1 (-1,-1) を 1500 年に P の角 p0 (0,0) へ吸着する。
    const Kw = face('K', [['k1', -1, -1], ['ka', -10, -5], ['kb', -10, 5]]);
    const root = project([
      history('P', [{ year: 1000, features: [P.feature], vertices: P.vertices }]),
      history('K', [{ year: 1000, features: [Kw.feature], vertices: Kw.vertices }]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const snapToP = (r: DomainRoot): DomainRoot => {
      const snapshot: FeatureSnapshot = {
        feature: Kw.feature,
        vertices: [createVertex(asVertexId('k1'), { lon: -0.1, lat: -0.1 })],
        sharePair: { dragged: asVertexId('k1'), target: asVertexId('p0') },
      };
      let n = 0;
      const binding = createLiveShapeEditBinding(
        {
          getRoot: () => r,
          nextVertexId: () => asVertexId(`snap-v-${String((n += 1))}`),
          nextRingId: () => asRingId(`snap-r-${String((n += 1))}`),
        },
        UI_COMMAND_LABEL.VertexMove,
      );
      return committed(binding.startProcess(createEditProposal(Kw.feature.id, timePointYear(1500), snapshot))).state;
    };
    // 乙（O）: 1300 年に甲の角 k1 へ吸着した、南西の三角。
    const O = face('O', [['k1', -1, -1], ['o1', -5, -10], ['o2', 2, -10]]);
    const addO = (r: DomainRoot): DomainRoot => {
      const snapshot: AddSnapshot = {
        feature: O.feature,
        vertices: O.vertices,
        sharedCandidateIds: new Map([[asVertexId('k1'), asFeatureId('K')]]),
      };
      return committed(bindingFor(r).startProcess(createEditProposal(O.feature.id, timePointYear(1300), snapshot))).state;
    };
    // 先に追加した場合: 乙を足す → 1500 年に吸着 → 1200 年に分割。
    const first = splitSouth(snapToP(addO(root)));
    // 最後に追加した場合: 1500 年に吸着 → 1200 年に分割 → 乙を足す。
    const last = addO(splitSouth(snapToP(root)));
    expect(issuesAfterReload(last)).toEqual([]);
    const kCorner = cornerAt(last, 'K', 1500, 0, 0);
    expect(kCorner).toBeDefined();
    expect(cornerAt(first, 'O', 1500, 0, 0)).toBe(cornerAt(first, 'K', 1500, 0, 0));
    expect(citedAt(last, 'O', 1500)).toContain(kCorner);
    // 採番の順が違うので、新しい id の番号は比べず座標で比べる。
    const coordinates = (r: DomainRoot) => citedAt(r, 'O', 1500).map((v) => v.split('@')[1]);
    expect(coordinates(last)).toEqual(coordinates(first));
  });

  it('後の年（1500 年）に継承先の角を別の面の角へ吸着してから、前の年（1200 年）に分割しても、分割より前の年に継承先の角へ吸着した面は 1500 年から付いて行く', () => {
    // 面 E の角 e (-1,1) へ、1500 年に P の角 p0 (0,0) を吸着する（記録は p0→e）。隣の N も p0 を参照し、1300 年に
    // 名前を変えた歴史の錨を持つ。新しくできた地物は p0 を参照しないので、分割は p0 の名前を変更せず（B368 の S6）、
    // 記録も元のまま残る。1100 年に p0 へ吸着した面は、1500 年の吸着に従って e に追従する。
    const E = face('E', [['e', -1, 1], ['ea', -10, 5], ['eb', -10, 10]]);
    const N = face('N', [['p0', 0, 0], ['n1', -4, 0], ['n2', -4, -4]]);
    const renamedN = { ...N.feature, attributes: createBasicAttributes('改名後の N', 0, 9999) };
    const root = project([
      history('P', [{ year: 1000, features: [P.feature], vertices: P.vertices }]),
      history('E', [{ year: 1000, features: [E.feature], vertices: E.vertices }]),
      history('N', [
        { year: 1000, features: [N.feature], vertices: N.vertices },
        { year: 1300, features: [renamedN], vertices: N.vertices },
      ]),
    ]);
    expect(issuesAfterReload(root)).toEqual([]);
    const snapP = (r: DomainRoot): DomainRoot => {
      const snapshot: FeatureSnapshot = {
        feature: P.feature,
        vertices: [createVertex(asVertexId('p0'), { lon: -0.9, lat: 0.9 })],
        sharePair: { dragged: asVertexId('p0'), target: asVertexId('e') },
      };
      let n = 0;
      const binding = createLiveShapeEditBinding(
        {
          getRoot: () => r,
          nextVertexId: () => asVertexId(`snap-v-${String((n += 1))}`),
          nextRingId: () => asRingId(`snap-r-${String((n += 1))}`),
        },
        UI_COMMAND_LABEL.VertexMove,
      );
      return committed(binding.startProcess(createEditProposal(P.feature.id, timePointYear(1500), snapshot))).state;
    };
    const O = face('O', [['p0', 0, 0], ['o1', 5, -10], ['o2', 10, -10]]);
    const addO = (r: DomainRoot): DomainRoot => {
      const snapshot: AddSnapshot = {
        feature: O.feature,
        vertices: O.vertices,
        sharedCandidateIds: new Map([[asVertexId('p0'), asFeatureId('P')]]),
      };
      return committed(bindingFor(r).startProcess(createEditProposal(O.feature.id, timePointYear(1100), snapshot))).state;
    };
    const snapped = snapP(root);
    const split = splitSouth(snapped);
    for (const owner of ['P', 'N']) expect(cornerAt(split, owner, 1300, 0, 0)).toBe('p0@0,0');
    expect(split.snapMarks).toEqual([{ at: timePointYear(1500), from: asVertexId('p0'), to: asVertexId('e') }]);
    const last = addO(split);
    expect(issuesAfterReload(last)).toEqual([]);
    expect(cornerAt(last, 'P', 1500, -1, 1)).toBe('e@-1,1');
    expect(citedAt(last, 'O', 1500)).toContain('e@-1,1');
  });
});

describe('B4 progress live binding: same domain decisions with cooperative steps', () => {
  const overlap = face('new-X', [['x0',5,2],['x1',15,2],['x2',15,6],['x3',5,6]]);
  const proposal = addProposal(overlap.feature, overlap.vertices, []);

  it('追加と重なりの解決は、区切りのたびに画面へ譲っても、譲らずに進めたときと同じ試しの記録・確定した記録になる', async () => {
    const root = kMovesAt3000();
    const unyielding = bindingFor(root);
    const first = unyielding.startProcess(proposal);
    expect(first.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error('no conflict');
    const policies = first.conflicts.map(c => ({
      conflictId:c.id, priorityFeatureId:K.feature.id,
      adjustFeatureId:overlap.feature.id,
    }));
    const expected = applyToEnd(unyielding, proposal)(policies);
    expect(expected.status).toBe(PROCESS_STATUS.Committed);
    if (expected.status !== PROCESS_STATUS.Committed) throw new Error('not resolved');
    const serial = serialize(root);
    const stepped = bindingFor(root);
    let elapsed = 0;
    const stages: ProcessProgress[] = [];
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => { elapsed += 130; return elapsed; });
    try {
      const pending = await new Promise<ProcessResult<DomainRoot> | undefined>((onFinished) => stepped.startProcessWithProgress(proposal, {
        isCurrent: () => true, onProgress: (p) => { stages.push(p); }, onFinished,
      }));
      expect(pending?.status).toBe(PROCESS_STATUS.ConflictsPending);
      if (pending?.status !== PROCESS_STATUS.ConflictsPending) throw new Error('no pending');
      expect(pending.conflicts).toEqual(first.conflicts);
      expect(projectsEqual(pending.trialState, first.trialState)).toBe(true);
      const result = await new Promise<ProcessResult<DomainRoot> | undefined>((onFinished) =>
        stepped.applyResolutionsWithProgressFor(proposal)(policies, { isCurrent: () => true,
          onProgress: (p) => { stages.push(p); }, onFinished }));
      expect(result?.status).toBe(PROCESS_STATUS.Committed);
      if (result?.status !== PROCESS_STATUS.Committed) throw new Error('no result');
      expect(projectsEqual(result.state, expected.state)).toBe(true);
      expect(issuesAfterReload(result.state)).toEqual([]);
      expect(stages.some(p => p.stage === 'detect' && p.slice?.total === 2)).toBe(true);
      expect(stages.some(p => p.stage === 'trim')).toBe(true);
      expect(stages.some(p => p.stage === 'final-check')).toBe(true);
      expect(serialize(root)).toEqual(serial); // binding never changes the committed root
    } finally { spy.mockRestore(); }
  });

  it('real live binding rejects a replaced root between stages, without producing a trial or command', async () => {
    const original = kMovesAt3000();
    let root = original;
    let elapsed = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => { elapsed += 130; return elapsed; });
    try {
      const live = createLiveAddBinding({ getRoot: () => root });
      const stages: ProcessProgress[] = [];
      const result = await new Promise<ProcessResult<DomainRoot> | undefined>((onFinished) =>
        live.startProcessWithProgress(proposal, {
          isCurrent: () => true,
          onProgress: (p) => { stages.push(p); root = { ...original }; },
          onFinished,
        }));
      expect(stages).toHaveLength(1);
      expect(result).toBeUndefined();
      expect(projectsEqual(root, original)).toBe(true);
    } finally { spy.mockRestore(); }
  });
});
