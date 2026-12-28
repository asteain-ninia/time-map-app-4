// B198 の残り: 重なりのダイアログで削った面の角が、優先した面の辺の途中に乗る形（T 字）。
//
// 三角形の王国 K の斜めの辺をまたぐ四角 X を描き、重なりのダイアログで K を優先して X を削る。そのあと、X を K の
// 下位領域にする所属変更を、画面と同じ道（追加の束ね → ダイアログの削り → 所属変更の提案 → 所属変更の束ね）で通す。
//
//   npx vitest run src/ui/reparent/b198-trimmed-corner.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { midEdgeIndexOnRing } from '../../domain/promotion/mid-edge-contact';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveEditBinding } from '../consistency-binding';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { applyToEnd } from '../../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const YEAR = 1000;
const Y = (y: number) => timePointYear(y);
const K = asFeatureId('K');
const X = asFeatureId('X');

type Corner = readonly [lon: number, lat: number];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, corners: readonly Corner[]): Face {
  const p = id.toLowerCase();
  const vertices = corners.map(([lon, lat], i) =>
    createVertex(asVertexId(`${p}${String(i)}`), quantizeCoordinate({ lon, lat })),
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, YEAR, YEAR),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

/** 同じ形の錨を `years` の年に並べた記録。 */
function history(owner: string, f: Face, years: readonly number[] = [YEAR]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: years.map((year) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(year)}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          Y(year),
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

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

const issues = (root: DomainProject): string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** 削った X の頂点のうち、K の辺の途中に乗っている（K が頂点を持たない）もの。 */
function tJunctions(root: DomainProject): string[] {
  const features = featuresAt(root, YEAR);
  const k = features.find((f) => f.id === K);
  const x = features.find((f) => f.id === X);
  if (k?.kind !== 'leaf' || x?.kind !== 'leaf') return ['K か X が面でない'];
  const store = createVertexStore(verticesAt(root, YEAR));
  const out: string[] = [];
  for (const ring of x.shape.rings) {
    for (const id of ring.vertexIds) {
      const p = getVertex(store, id)?.coordinate;
      if (p !== undefined && k.shape.rings.some((r) => midEdgeIndexOnRing(p, r, store) >= 0)) out.push(`T 字: ${String(id)}`);
    }
  }
  return out;
}

function access(root: DomainProject) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  };
}

/**
 * X を描き、重なりのダイアログで相手をすべて優先して X を削る。ダイアログが出ない場合や確定しない場合は理由の
 * 文字列を返す。
 */
function drawAndTrim(root: DomainProject, x: Face): DomainProject | string {
  const proposal = createEditProposal(X, Y(YEAR), {
    feature: x.feature,
    vertices: x.vertices,
    sharedCandidateIds: new Map<never, never>(),
  });
  const binding = createLiveAddBinding(access(root));
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) return `ダイアログが出ない: ${first.status}`;
  const result = applyToEnd(binding, proposal)(
    first.conflicts.map((c) => ({
      conflictId: c.id,
      priorityFeatureId: c.a.featureId === X ? c.b.featureId : c.a.featureId,
      adjustFeatureId: X,
    })),
  );
  return result.status === PROCESS_STATUS.Committed ? result.state : `削れない: ${result.status}`;
}

/** 画面と同じ道で、X を K の下位領域にする所属変更。 */
function reparentXUnderK(root: DomainProject): ProcessResult<DomainProject> | string {
  const r = buildAffiliationProposalForTargets(featuresAt(root, YEAR), [X], parentExisting(K), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, YEAR)),
  });
  if (r.status !== 'proposal') return `提案で断る: ${r.kind}（${r.message}） ${JSON.stringify((r as { detail?: unknown }).detail ?? null)}`;
  return createLiveAffiliationBinding(access(root)).startProcess(toAffiliationEditProposal(r.proposal, Y(YEAR)));
}

/** 探針と同じ 5 つの三角形（(0,0)・a・b）。斜めの辺 a–b の上の 40 か所に、辺をまたぐ四角を置く。 */
const TRIANGLES: readonly (readonly [number, number, number, number])[] = [
  [7, 0, 0, 3],
  [13, 0, 0, 7],
  [11, 1, 1, 9],
  [9.3, 0, 0.7, 5.1],
  [50, -3, 2, 31],
];

interface CaseResult {
  readonly label: string;
  readonly outcome: string;
  readonly trimIssues: readonly string[];
}

function runCase(tri: readonly [number, number, number, number], i: number): CaseResult {
  const [ax, ay, bx, by] = tri;
  const t = i / 47;
  const mx = ax + (bx - ax) * t;
  const my = ay + (by - ay) * t;
  const size = Math.hypot(bx - ax, by - ay) * 0.08;
  const label = `(${String(ax)},${String(ay)})-(${String(bx)},${String(by)}) i=${String(i)}`;
  const root = project([history('K', face('K', [[0, 0], [ax, ay], [bx, by]]))]);
  const x = face('X', [
    [mx - size, my - size],
    [mx + size, my - size],
    [mx + size, my + size],
    [mx - size, my + size],
  ]);
  const trimmed = drawAndTrim(root, x);
  if (typeof trimmed === 'string') return { label, outcome: trimmed, trimIssues: [] };
  const trimIssues = [...issues(trimmed), ...tJunctions(trimmed)];
  const result = reparentXUnderK(trimmed);
  if (typeof result === 'string') return { label, outcome: result, trimIssues };
  if (result.status === PROCESS_STATUS.Committed) {
    const after = issues(result.state);
    return { label, outcome: after.length === 0 ? '通る' : `通るが検査が言う: ${after.join(' / ')}`, trimIssues };
  }
  const detail = 'detail' in result ? String((result as { detail?: unknown }).detail ?? '') : '';
  const message = 'message' in result ? String((result as { message?: unknown }).message ?? '') : '';
  return { label, outcome: `${result.status}: ${message} ${detail}`.slice(0, 300), trimIssues };
}

describe('B198 の残り — ダイアログで削った面を、優先した面の下位領域にする所属変更', () => {
  // 直す前は 200 通りのうち 143 通りが拒否された（提案の検証で 138、確定時の作り替えで 5）。削った角が K の辺の
  // 途中に乗る T 字のままで、目盛りへ丸めた角が K の辺からわずかに外れるためである。削る処理で K の辺にも同じ頂点を
  // 入れて共有頂点にしてからは、すべて通る。
  it('5 つの三角形 × 40 か所: 削りのあと T 字は残らず、読み込みの検査は何も言わず、所属変更はすべて通り、その後も検査は何も言わない', () => {
    const results: CaseResult[] = [];
    for (const tri of TRIANGLES) for (let i = 1; i <= 40; i += 1) results.push(runCase(tri, i));
    expect(results).toHaveLength(200);
    expect(results.filter((r) => r.trimIssues.length > 0).map((r) => `${r.label}: ${r.trimIssues.join(' / ')}`)).toEqual([]);
    expect(results.filter((r) => r.outcome !== '通る').map((r) => `${r.label}: ${r.outcome}`)).toEqual([]);
  });
});

/** その年にその面が引く頂点の id と座標（`id@lon,lat`）。 */
function citedAt(root: DomainProject, id: string, year: number): string[] {
  const f = featuresAt(root, year).find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') return [];
  const store = createVertexStore(verticesAt(root, year));
  return f.shape.rings.flatMap((ring) =>
    ring.vertexIds.map((vid) => {
      const c = getVertex(store, vid)?.coordinate;
      return `${String(vid)}@${String(c?.lon)},${String(c?.lat)}`;
    }),
  );
}

const box = (w: number, s: number, e: number, n: number): Corner[] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];

describe('B198 の残り — 削った角を優先した面の辺に入れる（年をまたぐ記録・相手が 2 つ）', () => {
  it('優先した面が後の年（1500 年）にも同じ形の錨を持つ: その錨にも同じ頂点が入り、どちらの年も共有頂点。読み込みの検査は何も言わない', () => {
    const root = project([history('K', face('K', box(0, 0, 10, 10)), [YEAR, 1500])]);
    const trimmed = drawAndTrim(root, face('X', box(8, 2, 14, 6)));
    if (typeof trimmed === 'string') throw new Error(trimmed);
    const corners = citedAt(trimmed, 'X', YEAR).filter((c) => /@10,(2|6)$/.test(c));
    expect(corners).toHaveLength(2);
    // 削った後の X の形は 1500 年も続く（X の歴史の錨は 1000 年の 1 つだけ）。K の 1500 年の歴史の錨は辺の端が
    // 動いていないので、同じ頂点が入る。
    expect(citedAt(trimmed, 'X', 1500)).toEqual(citedAt(trimmed, 'X', YEAR));
    for (const year of [YEAR, 1500]) for (const c of corners) expect(citedAt(trimmed, 'K', year)).toContain(c);
    expect(issues(trimmed)).toEqual([]);
  });

  it('X が K と L の両方に重なり、両方を優先して削る: 削った角は K の東の辺にも L の西の辺にも入る', () => {
    const root = project([history('K', face('K', box(0, 0, 10, 10))), history('L', face('L', box(14, 0, 24, 10)))]);
    const trimmed = drawAndTrim(root, face('X', box(8, 2, 16, 6)));
    if (typeof trimmed === 'string') throw new Error(trimmed);
    const x = citedAt(trimmed, 'X', YEAR);
    const onK = x.filter((c) => /@10,(2|6)$/.test(c));
    const onL = x.filter((c) => /@14,(2|6)$/.test(c));
    expect(onK).toHaveLength(2);
    expect(onL).toHaveLength(2);
    for (const c of onK) expect(citedAt(trimmed, 'K', YEAR)).toContain(c);
    for (const c of onL) expect(citedAt(trimmed, 'L', YEAR)).toContain(c);
    expect(tJunctions(trimmed)).toEqual([]);
    expect(issues(trimmed)).toEqual([]);
  });
});

describe('B198 の残り — 後の年に動く角は、優先した面に入れない', () => {
  // C1 の角 c0 (100,10) は削る前から P の東の辺の途中に乗り（T 字）、500 年の錨で (105,10) へ動く。0 年に C1 の角
  // (100,20) を P の中の (90,20) へ動かし、ダイアログで P を優先して C1 を削る。c0 を P に入れると、P の 0 年の
  // 錨の c0 は (100,10) のまま 500 年も続き、C1 の 500 年の c0 (105,10) と食い違う（読み込みの検査が指摘する）。
  // だから c0 は入れず、削る前からの T 字のまま残す。削りで新しく生まれた角 (100,20) は P に入る。
  it('削る前から P の辺の途中に乗り、500 年に動く c0 は P に入れない。新しい角 (100,20) は P と共有する。読み込みの検査は何も言わない', () => {
    const c1 = (c0: Corner) => face('C1', [c0, [120, 10], [120, 20], [100, 20]]);
    const at0 = c1([100, 10]);
    const at500 = c1([105, 10]);
    const root = project([
      history('P', face('P', box(0, 0, 100, 100)), [0]),
      {
        featureId: asFeatureId('C1'),
        series: {
          entries: [
            createAnchorEntry(createAnchor(asAnchorId('a-C1-0'), { features: [at0.feature], vertices: createVertexStore(at0.vertices) }), Y(0)),
            createAnchorEntry(createAnchor(asAnchorId('a-C1-500'), { features: [at500.feature], vertices: createVertexStore(at500.vertices) }), Y(500)),
          ],
        },
      },
    ]);
    expect(issues(root)).toEqual([]);
    const proposal = createEditProposal(asFeatureId('C1'), Y(0), {
      feature: at0.feature,
      vertices: [createVertex(asVertexId('c13'), { lon: 90, lat: 20 })],
    });
    const binding = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove);
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`ダイアログが出ない: ${first.status}`);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('P'), adjustFeatureId: asFeatureId('C1') })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    expect(citedAt(after, 'P', 0).filter((c) => c.startsWith('c10@'))).toEqual([]);
    const fresh = citedAt(after, 'C1', 0).filter((c) => c.endsWith('@100,20'));
    expect(fresh).toHaveLength(1);
    expect(citedAt(after, 'P', 0)).toContain(fresh[0]);
    expect(issues(after)).toEqual([]);
  });
});

/** 領土リングを複数持つ面（本土と飛び地）。頂点の id は `{id 小文字}{リング番号}-{番号}`。 */
function multiFace(id: string, rings: readonly (readonly Corner[])[]): Face {
  const p = id.toLowerCase();
  const vertices: Vertex[] = [];
  const territory = rings.map((corners, r) => {
    const ids = corners.map(([lon, lat], i) => {
      const v = createVertex(asVertexId(`${p}${String(r)}-${String(i)}`), quantizeCoordinate({ lon, lat }));
      vertices.push(v);
      return v.id;
    });
    return createTerritoryRing(asRingId(`r-${id}-${String(r)}`), ids);
  });
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, YEAR, YEAR), COLOR, createShape(territory));
  return { feature, vertices };
}

/** 保存して読み直した状態の読み込みの検査。 */
function reloadIssues(root: DomainProject): string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return issues(manifestToProject(parsed.manifest));
}

describe('B198 の残り — 削りでできた角だけを、優先した面の辺に入れる（GPT の審査）', () => {
  it('削りと関係の無い X の飛び地の頂点 (10,8) は、K の辺に 1 点で触れていても K に入れない', () => {
    // K (0,0)–(10,10)。X の本土 (12,2)–(16,4) と、K の東の辺に 1 点で触れる飛び地 (12,7)・(10,8)・(12,9)。
    const x = multiFace('X', [
      [[12, 2], [16, 2], [16, 4], [12, 4]],
      [[12, 7], [10, 8], [12, 9]],
    ]);
    const root = project([history('K', face('K', box(0, 0, 10, 10))), history('X', x)]);
    expect(issues(root)).toEqual([]);
    // X の本土の角 (12,2) を (8,2) へ動かし、ダイアログで K を優先して X を削る。
    const proposal = createEditProposal(X, Y(YEAR), {
      feature: x.feature,
      vertices: [createVertex(asVertexId('x0-0'), { lon: 8, lat: 2 })],
    });
    const binding = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove);
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`ダイアログが出ない: ${first.status}`);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: K, adjustFeatureId: X })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    expect(citedAt(after, 'K', YEAR).filter((c) => c.startsWith('x1-'))).toEqual([]);
    // 削りでできた角（K の東の辺の上）は、今までどおり K と共有する。
    const cut = citedAt(after, 'X', YEAR).filter((c) => c.startsWith('nv-'));
    expect(cut.length).toBeGreaterThan(0);
    for (const c of cut.filter((c) => c.includes('@10,'))) expect(citedAt(after, 'K', YEAR)).toContain(c);
    expect(issues(after)).toEqual([]);
  });

  it('K の本土の辺に入れると同じ K の飛び地と重なる角は入れない。読み直しても検査は何も言わない', () => {
    // K の本土 (0,0)・(12,4)・(12,-6) と、本土の斜辺に辺で接する飛び地 (6,5)・(6,2)・(9,3)。
    const k = multiFace('K', [
      [[0, 0], [12, 4], [12, -6]],
      [[6, 5], [6, 2], [9, 3]],
    ]);
    const root = project([history('K', k)]);
    expect(issues(root)).toEqual([]);
    const trimmed = drawAndTrim(root, face('X', box(2, 0, 5, 3)));
    if (typeof trimmed === 'string') throw new Error(trimmed);
    expect(issues(trimmed)).toEqual([]);
    expect(reloadIssues(trimmed)).toEqual([]);
  });
});
