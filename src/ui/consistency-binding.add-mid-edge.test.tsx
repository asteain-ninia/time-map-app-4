// 吸着して足した面の辺の途中に、隣の面の頂点が乗る形（B324 の段 3 の C-3）。
//
// 隣の面の辺 p–v–q（v は一直線上の途中の頂点）の両端 p・q へ吸着して面を足すと、足した面の辺 q–p は v を
// 通る。足した面が v を引かないと、v は足した面の辺の途中に乗る（T 字の継ぎ目）。後で隣の v を動かすと、
// 足した面は付いて来ず、隙間か重なりができる。追加の確定は、その v を同じ id のまま足した面の輪へ入れる
// （所有者の裁定 2026-11-08「吸着先が後で動けば一緒に動く」。入れた v は既存の id なので、後の年の動きにも
// 吸着した角と同じ後追いが付く）。
//
// 「吸着した」は、足した面の頂点がほかの記録の頂点の id をそのまま持つこと（`add/proposal.ts` の
// `buildGeometry`）。提案の `sharedCandidateIds` は誰も読まないので、判定に使わない。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);

type Corner = readonly [id: string, lon: number, lat: number];
interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 頂点の id を指定した面（吸着した角は既存の頂点の id をそのまま持つ）。存在期間は［from, 9999］。 */
function face(id: string, corners: readonly Corner[], from: number): Face {
  const vertices = corners.map(([vid, lon, lat]) => createVertex(asVertexId(vid), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, from, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

function history(owner: string, entries: ReadonlyArray<{ readonly year: number; readonly face: Face }>): FeatureHistory {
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
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
}

/** 追加の確定（板が出たら失敗）。`shared` は提案の `sharedCandidateIds`（吸着先の地物。判定には使わない）。 */
function add(root: DomainRoot, added: Face, year: number, shared: ReadonlyArray<readonly [string, string]> = []): DomainRoot {
  const proposal = createEditProposal(added.feature.id, Y(year), {
    feature: added.feature,
    vertices: added.vertices,
    sharedCandidateIds: new Map(shared.map(([v, f]) => [asVertexId(v), asFeatureId(f)] as const)),
  });
  const result = createLiveAddBinding(access(root)).startProcess(proposal);
  if (result.status !== PROCESS_STATUS.Committed) {
    const why = result.status === PROCESS_STATUS.Rejected ? ` ${result.kind} ${result.message}` : '';
    throw new Error(`確定しない: ${result.status}${why}`);
  }
  return result.state;
}

/** 共有頂点でつながっていない境の行（形・地物の組・年）。 */
const seams = (root: DomainRoot): readonly string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).map(
    (i) => `${i.detail ?? ''}:${i.featureNames.join('|')}@${String(i.atTime?.year)}`,
  );

/** その年のその面が引く頂点（id@経度,緯度）を輪の順に。 */
function citedAt(root: DomainRoot, owner: string, year: number): readonly string[] {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, Y(year), calendar);
  if (r.kind !== 'present') return [];
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(owner))!;
  return referencedVertexIds(f).map((id) => {
    const c = getVertex(r.entry.anchor.snapshot.vertices, id)?.coordinate;
    return `${String(id)}@${String(c?.lon)},${String(c?.lat)}`;
  });
}

/** 保存して読み直したものを読み込みの検査に掛ける。 */
function issuesAfterReload(root: DomainRoot): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}`,
  );
}

// 隣（N）: 0 年から居る四角。東の辺 q(10,0)–v(10,5)–p(10,10) の途中に v を持つ。
const N_CORNERS: readonly Corner[] = [['n0', 0, 0], ['q', 10, 0], ['v', 10, 5], ['p', 10, 10], ['n1', 0, 10]];
// 足す面（T）: N の角 p と q へ吸着して、東の外側に描く三角。辺 q→p が v を通る。
const T_CORNERS: readonly Corner[] = [['p', 10, 10], ['y', 15, 5], ['q', 10, 0]];

describe('吸着して足した面の辺の途中に乗る隣の頂点を、足した面も引く（B324 の C-3）', () => {
  it('隣の辺 p–v–q の両端へ吸着して足すと、足した面は辺 q–p の途中に v を引き、継ぎ目の行は出ない', () => {
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000, [['p', 'N'], ['q', 'N']]);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(seams(done)).toEqual([]);
    expect(issuesAfterReload(done)).toEqual([]);
  });

  it('提案に吸着先の地物が書いてなくても（頂点の id が同じだけでも）同じに入る', () => {
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(seams(done)).toEqual([]);
  });

  it('対照: v にも吸着して描いたなら、輪はそのまま（v を 2 度引かない）', () => {
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }])]);
    const T = face('T', [['p', 10, 10], ['y', 15, 5], ['q', 10, 0], ['v', 10, 5]], 1000);
    const done = add(root, T, 1000, [['p', 'N'], ['q', 'N'], ['v', 'N']]);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(seams(done)).toEqual([]);
  });

  it('辺の途中に隣の頂点が 2 つあれば、辺の向きに沿った順で両方入る', () => {
    const N = face('N', [['n0', 0, 0], ['q', 10, 0], ['v1', 10, 3], ['v2', 10, 7], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: N }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v1@10,3', 'v2@10,7']);
    expect(seams(done)).toEqual([]);
  });

  it('隣の輪で p と q の間に別の向きへ曲がる頂点があるなら、何も入れない', () => {
    // N の東の辺は q(10,0)→w(8,5)→p(10,10) と内へ折れる。足した面の辺 q–p は w を通らない。
    const N = face('N', [['n0', 0, 0], ['q', 10, 0], ['w', 8, 5], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: N }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0']);
    expect(seams(done)).toEqual([]);
  });

  it('隣の輪の p から q への道が、途中まで辺の上を通ってから折れるなら、何も入れない（仮決定。継ぎ目の行は残る）', () => {
    // N の東の境は q(10,0)→w(8,3)→v(10,5)→p(10,10)。v は足した面の辺 q–p の上にあるが、q との間の w で折れる。
    // 隣とのあいだに三角の隙間 q–w–v があり、境を共有していない。
    const N = face('N', [['n0', 0, 0], ['q', 10, 0], ['w', 8, 3], ['v', 10, 5], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: N }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0']);
    expect(seams(done)).toEqual(['t-junction:N国|T国@1000']);
  });

  it('入れた v が後の年に動くなら、足した面もその年から一緒に動く（所有者の裁定 2026-11-08）', () => {
    const moved = face('N', [['n0', 0, 0], ['q', 10, 0], ['v', 11, 5], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }, { year: 2000, face: moved }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(citedAt(done, 'T', 2000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@11,5']);
    expect(seams(done)).toEqual([]);
    expect(issuesAfterReload(done)).toEqual([]);
  });

  it('入れた v が後の年に別の頂点へ吸着し直されるなら、足した面もその年から吸着先を引く', () => {
    // 2000 年に N の v を、別の頂点 w(11,5) へ吸着し直した記録（書き置きつき）。
    const nAt2000 = face('N', [['n0', 0, 0], ['q', 10, 0], ['w', 11, 5], ['p', 10, 10], ['n1', 0, 10]], 0);
    const base = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }, { year: 2000, face: nAt2000 }])]);
    const root: DomainRoot = { ...base, snapMarks: [{ at: Y(2000), from: asVertexId('v'), to: asVertexId('w') }] };
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(citedAt(done, 'T', 2000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'w@11,5']);
    expect(seams(done)).toEqual([]);
  });

  it('隣の頂点が足した面の年に居らず後の年にだけ居るなら入れない（後の年の継ぎ目の行は残る。進め役の判断待ち）', () => {
    // N は 0 年は p–q をまっすぐ持ち、2000 年から v を足す。1000 年に足した面は v を引かず、2000 年に v が
    // 足した面の辺の途中に乗る。先に足してから 2000 年に N の辺へ v を足す順（辺に頂点を足す確定）なら、
    // 足した面も 2000 年から v を引くので、順番で記録が違う。後ろの錨のどこまで入れるかは B198 の (ア) と同じ問い。
    const straight = face('N', [['n0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: straight }, { year: 2000, face: face('N', N_CORNERS, 0) }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0']);
    expect(citedAt(done, 'T', 2000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0']);
    expect(seams(done)).toEqual(['t-junction:N国|T国@2000']);
  });

  it('隣が後の年に v を落としても、足した面は v を引き続ける（その年から継ぎ目の行が出る。進め役の判断待ち）', () => {
    // N は 0 年は v を持ち、2000 年から p–q をまっすぐ持つ。足した面は 1000 年に v を引き、落とした頂点は
    // 追わない（B196 と同じ）ので、2000 年からは v が N の辺の途中に乗る。直す前は 1000 年から足した面の辺の
    // 途中に N の v が乗っていたので、行は 1000 年から 2000 年へ移っただけである。
    const straight = face('N', [['n0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['n1', 0, 10]], 0);
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }, { year: 2000, face: straight }])]);
    const done = add(root, face('T', T_CORNERS, 1000), 1000);
    expect(citedAt(done, 'T', 2000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
    expect(seams(done)).toEqual(['t-junction:N国|T国@2000']);
  });

  it('両側の隣が辺の途中に同じ座標の別の頂点を持つなら、その座標には 1 つだけ入れる（長さ 0 の辺を作らない）', () => {
    // 西の N は途中に v(10,5)、東の M は途中に別の id の w(10,5) を持つ（同じ座標・別の id。読み込みの検査を
    // 通る形）。M の上に p・q へ吸着して T を足し、重なりのダイアログで T を優先する。両方入れると T の輪に
    // v–w の長さ 0 の辺ができ、確定が断られる（審査の指摘）。見つけた順の先の v だけを入れる。
    const M = face('M', [['q', 10, 0], ['m0', 20, 0], ['m1', 20, 10], ['p', 10, 10], ['w', 10, 5]], 0);
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }]), history('M', [{ year: 0, face: M }])]);
    const T = face('T', T_CORNERS, 1000);
    const proposal = createEditProposal(T.feature.id, Y(1000), {
      feature: T.feature,
      vertices: T.vertices,
      sharedCandidateIds: new Map(),
    });
    const binding = createLiveAddBinding(access(root));
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    expect(first.conflicts.map((c) => c.id)).toEqual(['M__T']);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('T'), adjustFeatureId: asFeatureId('M') })),
    );
    if (result.status !== PROCESS_STATUS.Committed) {
      const why = result.status === PROCESS_STATUS.Rejected ? ` ${result.kind} ${result.message}` : '';
      throw new Error(`確定しない: ${result.status}${why}`);
    }
    expect(citedAt(result.state, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
  });

  it('同じ提案を当て直しても、輪は変わらない（v を 2 度入れない）', () => {
    const root = project([history('N', [{ year: 0, face: face('N', N_CORNERS, 0) }])]);
    const once = add(root, face('T', T_CORNERS, 1000), 1000);
    const proposal = createEditProposal(asFeatureId('T'), Y(1000), {
      feature: face('T', T_CORNERS, 1000).feature,
      vertices: face('T', T_CORNERS, 1000).vertices,
      sharedCandidateIds: new Map(),
    });
    // 束ねは調整した提案を同じ口（applyAddProposal）へ当て直す。T の履歴は置き換わる。
    const twice = applyAddProposal(once, proposal, calendar);
    expect(citedAt(twice, 'T', 1000)).toEqual(['p@10,10', 'y@15,5', 'q@10,0', 'v@10,5']);
  });
});
