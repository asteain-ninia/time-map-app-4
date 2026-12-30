// B198: 面情報の頂点が、別の面情報の辺の途中（相手の頂点の無い所）に乗っている形（T 字）のまま所属変更すると、
// 直轄領を作れずに断られることがある。辺の上の点を目盛りへ丸めただけの頂点なら、直轄領を作って共有頂点にできる。
// 頂点が目盛り数個ぶん相手から離れている形の一部は、土地が変わるので作れない。断りの文は、その原因（どの面情報の頂点が、どの面情報の
// 頂点と頂点の間に乗っているか）と直し方（相手のその位置に頂点を足して共有頂点にする）を言う。
//
// 形は直接作る（王国の三角形の斜めの辺の途中に、東州の角 2 つが外から乗るか、わずかに離れる）。確定は画面と同じ道（所属変更の提案
// `buildAffiliationProposalForTargets` → 本物の束ね `createLiveAffiliationBinding`）を通す。
//
//   npx vitest run src/ui/reparent/b198-mid-edge-refusal.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { AffiliationDirectDomainError } from '../../domain/affiliation/direct-domain-refusal';
import {
  MSG_AFFILIATION_INTERNAL,
  MSG_AFFILIATION_REMAINDER_MISMATCH,
  msgAffiliationCommitYearDirectDomain,
  msgAffiliationLaterDirectDomain,
  msgAffiliationMidEdgeVertex,
} from '../../domain/affiliation/messages';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../../domain/consistency/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { MSG_MERGE_OPERATION_NAME } from '../../domain/merge/messages';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { buildForest } from '../../domain/hierarchy/forest';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { findMidEdgeContact } from '../../domain/promotion/mid-edge-contact';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveMergeBinding } from '../consistency-binding';
import { rejectionOfThrow } from '../rejection-of-throw';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const KINGDOM = asFeatureId('K');
const PROVINCE = asFeatureId('C1');

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 頂点の id と座標の並びから、領土リング 1 本の面。 */
function face(id: string, name: string, corners: readonly (readonly [string, WorldCoordinate])[]): Face {
  const vertices = corners.map(([vid, c]) => createVertex(asVertexId(vid), c));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

const q = (lon: number, lat: number): WorldCoordinate => quantizeCoordinate({ lon, lat });

/** 2 つの角が王国の外へ離れる量（度。目盛り 2〜3 つぶん）。 */
const GAP: readonly [WorldCoordinate, WorldCoordinate] = [
  { lon: 0, lat: 3e-7 },
  { lon: 2e-7, lat: 1e-7 },
];
const NO_GAP: typeof GAP = [
  { lon: 0, lat: 0 },
  { lon: 0, lat: 0 },
];

/**
 * 斜めの辺 (7,0)–(0,3) の上の 2 点（辺に沿った割合 t1・t2、目盛りへ丸める）から `gap` だけずらした点を角に持つ
 * 東州と、その辺を持つ王国。`shared` なら王国も同じ id の頂点を辺の途中に持つ（共有頂点。文が示す直し方をした
 * 形）。
 */
function tShape(t1: number, shared: boolean, tag: string, gap = GAP): { kingdom: Face; province: Face } {
  const t2 = Math.min(0.97, t1 + 0.17);
  const p1 = q(7 - 7 * t1 + gap[0].lon, 3 * t1 + gap[0].lat);
  const p2 = q(7 - 7 * t2 + gap[1].lon, 3 * t2 + gap[1].lat);
  const kingdom = face('K', '王国', [
    [`k0${tag}`, q(0, 0)],
    [`k1${tag}`, q(7, 0)],
    ...(shared ? ([[`c0${tag}`, p1], [`c3${tag}`, p2]] as const) : []),
    [`k2${tag}`, q(0, 3)],
  ]);
  const province = face('C1', '東州', [
    [`c0${tag}`, p1],
    [`c1${tag}`, q(p1.lon + 3, p1.lat + 3)],
    [`c2${tag}`, q(p2.lon + 3, p2.lat + 3)],
    [`c3${tag}`, p2],
  ]);
  return { kingdom, province };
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

/** 画面と同じ道で、`year` に東州を王国の下位領域にする所属変更。提案で断られたら、その断りの文。 */
function reparent(root: DomainProject, year: number): ProcessResult<DomainProject> | { readonly proposalRefused: string } {
  const r = buildAffiliationProposalForTargets(featuresAt(root, year), [PROVINCE], parentExisting(KINGDOM), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, year)),
  });
  if (r.status !== 'proposal') return { proposalRefused: r.message };
  let n = 0;
  return createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, Y(year)));
}

/** 断られたならその文、確定したなら null。 */
function refusalOf(result: ReturnType<typeof reparent>): string | null {
  if ('proposalRefused' in result) return result.proposalRefused;
  if (result.status === PROCESS_STATUS.Committed) return null;
  return 'message' in result ? String(result.message) : result.status;
}

/** 断ったのが提案の段か、確定の作り替え（束ねの守り）か。 */
function refusalStageOf(result: ReturnType<typeof reparent>): 'proposal' | 'commit' {
  return 'proposalRefused' in result ? 'proposal' : 'commit';
}

/**
 * 画面と同じ経路（その年の地物から結合の提案 → 本物のバインディング）で、`year` に東州と隣の州を結合し、結果地物を
 * 王国の下に置く。断られたなら（提案でも確定でも）その文、確定したなら null。
 */
function mergeUnderKingdom(root: DomainProject, year: number, targetIds: readonly string[]): string | null {
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
  const merge = mergeOnScreen(root, Y(year), {
    features: featuresAt(root, year),
    vertices: createVertexStore(verticesAt(root, year)),
    targetIds: targetIds.map((id) => asFeatureId(id)),
    parentDecision: parentExisting(KINGDOM),
    propertyDecision: { kind: PROPERTY_DECISION.Inherit, sourceId: asFeatureId(targetIds[0]!) },
    ids,
  });
  if (merge.status !== MERGE_STATUS.Proposal) return merge.message;
  const result = createLiveMergeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  }).startProcess(toMergeEditProposal(merge.proposal, Y(year)));
  if (result.status === PROCESS_STATUS.Committed) return null;
  return 'message' in result ? String(result.message) : result.status;
}

/** 斜めの辺に沿った 40 か所。 */
const POSITIONS = Array.from({ length: 40 }, (_, i) => (i + 1) / 43);

describe('頂点が相手の辺の上の点を目盛りへ丸めただけの所にあれば、所属変更で直轄領を作り、共有頂点にする（B641）', () => {
  it('斜めの辺に沿ったどの位置でも確定し、不整合も、辺の途中に乗ったままの頂点も残らない', () => {
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, false, '', NO_GAP);
      const result = reparent(project([history('K', [{ year: 1000, face: kingdom }]), history('C1', [{ year: 1000, face: province }])]), 1000);
      expect(refusalOf(result)).toBeNull();
      if ('proposalRefused' in result || result.status !== PROCESS_STATUS.Committed) continue;
      expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
      const features = featuresAt(result.state, 1000);
      const direct = features.find((f): f is LeafFeature => f.kind === 'leaf' && f.id !== PROVINCE)!;
      expect(findMidEdgeContact(direct, buildForest(features), [PROVINCE], createVertexStore(verticesAt(result.state, 1000)))).toBeUndefined();
    }
  });
});

describe('B198 — 頂点が相手の辺の途中に乗る形のまま所属変更すると、原因と直し方を言って断る', () => {
  it('確定の年にその形なら、断る文は「東州」の頂点が「王国」の頂点と頂点の間に乗っていると言う。共有頂点にすれば全部通る', () => {
    const refusals: string[] = [];
    const stages = new Set<string>();
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, false, '');
      const result = reparent(project([history('K', [{ year: 1000, face: kingdom }]), history('C1', [{ year: 1000, face: province }])]), 1000);
      const refusal = refusalOf(result);
      if (refusal === null) {
        // 直轄領を作れた位置は確定する。確定した状態に不整合が無いことを固定する。
        if (!('proposalRefused' in result) && result.status === PROCESS_STATUS.Committed) {
          expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
        }
        continue;
      }
      refusals.push(refusal);
      stages.add(refusalStageOf(result));
    }
    // 面積が合わない、だけを伝える文にはならない。提案の段階では作れ、確定の段階の作り替えで断る。
    // 確定の年は画面に出ている年なので、年を示さず「○年へ行って」とも表示しない（B198 の (2)）。
    expect(refusals.length).toBeGreaterThan(0);
    expect(stages).toEqual(new Set(['commit']));
    expect(new Set(refusals)).toEqual(new Set([msgAffiliationMidEdgeVertex('東州', '王国')]));
    expect(refusals).not.toContain(MSG_AFFILIATION_REMAINDER_MISMATCH);

    // 文の言う直し方: 王国のその位置に頂点を足し、東州の頂点と共有頂点にする。
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, true, '');
      const root = project([history('K', [{ year: 1000, face: kingdom }]), history('C1', [{ year: 1000, face: province }])]);
      expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
      const result = reparent(root, 1000);
      expect(refusalOf(result)).toBeNull();
      if ('proposalRefused' in result || result.status !== PROCESS_STATUS.Committed) continue;
      expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
    }
  });

  it('後の年（3600 年）にだけその形なら、3200 年の所属変更は年を入れて同じ原因と直し方を言う。3600 年で共有頂点にすれば全部通る', () => {
    const early = (): { kingdom: Face; province: Face } => ({
      kingdom: face('K', '王国', [['k0-0', q(0, 0)], ['k1-0', q(30, 0)], ['k2-0', q(30, 30)], ['k3-0', q(0, 30)]]),
      // 東州は王国の東の辺の両端 k1-0・k2-0 を共有する（0 年は T 字の無い、吸着で描いた形）。
      province: face('C1', '東州', [['k1-0', q(30, 0)], ['c1-0', q(40, 0)], ['c2-0', q(40, 30)], ['k2-0', q(30, 30)]]),
    });
    const rootWith = (later: { kingdom: Face; province: Face }): DomainProject => {
      const e = early();
      return project([
        history('K', [{ year: 0, face: e.kingdom }, { year: 3600, face: later.kingdom }]),
        history('C1', [{ year: 0, face: e.province }, { year: 3600, face: later.province }]),
      ]);
    };
    const refusals: string[] = [];
    for (const t of POSITIONS) {
      const refusal = refusalOf(reparent(rootWith(tShape(t, false, '-3600')), 3200));
      if (refusal !== null) refusals.push(refusal);
    }
    expect(refusals.length).toBeGreaterThan(0);
    expect(new Set(refusals)).toEqual(new Set([msgAffiliationMidEdgeVertex('東州', '王国', '3600年')]));

    for (const t of POSITIONS) {
      const result = reparent(rootWith(tShape(t, true, '-3600')), 3200);
      expect(refusalOf(result)).toBeNull();
      if ('proposalRefused' in result || result.status !== PROCESS_STATUS.Committed) continue;
      expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
    }
  });

  it('記録が 0 年に始まり、1000 年に所属変更する形でも、確定の年の断りは年を言わない（記録の始まりの年も言わない）', () => {
    const refusals: string[] = [];
    const stages = new Set<string>();
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, false, '');
      const result = reparent(project([history('K', [{ year: 0, face: kingdom }]), history('C1', [{ year: 0, face: province }])]), 1000);
      const refusal = refusalOf(result);
      if (refusal === null) continue;
      refusals.push(refusal);
      stages.add(refusalStageOf(result));
    }
    // 断るのは確定の段（上の見本と同じ）。
    expect(stages).toEqual(new Set(['commit']));
    expect(new Set(refusals)).toEqual(new Set([msgAffiliationMidEdgeVertex('東州', '王国')]));
  });

  it('結合の結果地物を王国の下に置く確定でも、確定の年の断りは年を言わない（T 字の文）', () => {
    // 東州（王国の辺の途中に角が乗る）と、その外隣の州を結合して王国の下に置く。
    const tRefusals: string[] = [];
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, false, '');
      const [c1, c2] = [province.vertices[1]!, province.vertices[2]!];
      const neighbour = face('C2', '隣州', [
        [String(c1.id), c1.coordinate],
        ['n1', q(c1.coordinate.lon + 3, c1.coordinate.lat + 3)],
        ['n2', q(c2.coordinate.lon + 3, c2.coordinate.lat + 3)],
        [String(c2.id), c2.coordinate],
      ]);
      const root = project([
        history('K', [{ year: 0, face: kingdom }]),
        history('C1', [{ year: 0, face: province }]),
        history('C2', [{ year: 0, face: neighbour }]),
      ]);
      const refusal = mergeUnderKingdom(root, 1000, ['C1', 'C2']);
      if (refusal !== null) tRefusals.push(refusal);
    }
    expect(tRefusals.length).toBeGreaterThan(0);
    expect(new Set(tRefusals)).toEqual(new Set([msgAffiliationMidEdgeVertex('東州', '王国', undefined, MSG_MERGE_OPERATION_NAME)]));
  });

  it('T 字でない断り（置き場の形から直轄領を作れない）は、確定の年なら所属変更と同じ文を提案の段で言う（B274）。後の年なら年を言う', () => {
    // 王国の記録が頂点を 1 つ失っている（壊れた記録。画面の操作からは見つかっていない）。
    const broken = face('K', '王国', [['k0', q(0, 0)], ['k1', q(30, 0)], ['k2', q(30, 30)], ['k3', q(0, 30)]]);
    const east = face('C1', '東州', [['e0', q(40, 0)], ['e1', q(50, 0)], ['e2', q(50, 10)], ['e3', q(40, 10)]]);
    const east2 = face('C2', '隣州', [['e1', q(50, 0)], ['f1', q(60, 0)], ['f2', q(60, 10)], ['e2', q(50, 10)]]);
    const root = project([
      history('K', [{ year: 0, face: { feature: broken.feature, vertices: broken.vertices.slice(0, 3) } }]),
      history('C1', [{ year: 0, face: east }]),
      history('C2', [{ year: 0, face: east2 }]),
    ]);
    const moved = reparent(root, 1000);
    expect(refusalStageOf(moved)).toBe('proposal');
    expect(refusalOf(moved)).toBe(MSG_AFFILIATION_INTERNAL);
    expect(mergeUnderKingdom(root, 1000, ['C1', 'C2'])).toBe(MSG_AFFILIATION_INTERNAL);

    // 同じ壊れた記録が 3600 年にだけあれば、1000 年の結合は 3600 年を言う。
    const sound = face('K', '王国', [['k0', q(0, 0)], ['k1', q(30, 0)], ['k2', q(30, 30)], ['k3', q(0, 30)]]);
    const later = project([
      history('K', [
        { year: 0, face: sound },
        { year: 3600, face: { feature: broken.feature, vertices: broken.vertices.slice(0, 3) } },
      ]),
      history('C1', [{ year: 0, face: east }]),
      history('C2', [{ year: 0, face: east2 }]),
    ]);
    expect(mergeUnderKingdom(later, 1000, ['C1', 'C2'])).toBe(msgAffiliationLaterDirectDomain('3600年', '王国', MSG_MERGE_OPERATION_NAME));
  });

  it('文は文言の表の 1 本から作る。後の年の文は、ほかの文と同じく「その年へ行って」と言う', () => {
    expect(msgAffiliationMidEdgeVertex('東州', '王国')).toBe(
      '「東州」の頂点が「王国」の辺上（頂点と頂点の間）にあるため、直轄領を作成できず、所属変更を確定しませんでした。「王国」のその位置に頂点を追加して「東州」の頂点に吸着させ、共有頂点にしてからもう一度所属変更してください。',
    );
    expect(msgAffiliationMidEdgeVertex('東州', '王国', '3600年')).toBe(
      '3600年の「東州」の頂点が「王国」の辺上（頂点と頂点の間）にあるため、直轄領を作成できず、所属変更を確定しませんでした。3600年に移動し、「王国」のその位置に頂点を追加して「東州」の頂点に吸着させ、共有頂点にしてからもう一度所属変更してください。',
    );
    expect(msgAffiliationLaterDirectDomain('3600年', '王国')).toContain('3600年に移動し、');
    // 確定の年の文は、後の年の文から年と「○年へ行って、」を抜いた形（回帰の固定なので直書き）。
    expect(msgAffiliationCommitYearDirectDomain('王国')).toBe(
      '「王国」から下位領域の分を除いた直轄領を作成できなかったため、所属変更を確定しませんでした。「王国」とその下位領域にする地物の形を修正するか、別の上位領域を選んでからやり直してください。',
    );
  });

  it('守りは、T 字を持たない後の年の断りには今までの文を使う', () => {
    const refusal = rejectionOfThrow(new AffiliationDirectDomainError(KINGDOM, '王国', Y(3600), 'add-up'));
    expect(refusal.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(refusal.message).toBe(msgAffiliationLaterDirectDomain('3600年', '王国'));
  });
});
