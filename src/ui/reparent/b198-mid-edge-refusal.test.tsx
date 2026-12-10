// B198: 面情報の頂点が、別の面情報の辺の途中（相手の頂点の無い所）に乗っている形（T 字）のまま所属変更すると、
// 直轄領を作れずに断られることがある。乗っている頂点は目盛りへ丸めた座標なので相手の辺からわずかに外れ、上位領域
// から下位領域のぶんを引いた残りの面積が合わない。断りの文は、その原因（どの面情報の頂点が、どの面情報の頂点と
// 頂点の間に乗っているか）と直し方（相手のその位置に頂点を足して共有頂点にする）を言う。
//
// 形は直接作る（王国の三角形の斜めの辺の途中に、東州の角 2 つが外から乗る）。確定は画面と同じ道（所属変更の提案
// `buildAffiliationProposalForTargets` → 本物の束ね `createLiveAffiliationBinding`）を通す。
//
//   npx vitest run src/ui/reparent/b198-mid-edge-refusal.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { AffiliationDirectDomainError } from '../../domain/affiliation/direct-domain-refusal';
import {
  MSG_AFFILIATION_REMAINDER_MISMATCH,
  msgAffiliationLaterDirectDomain,
  msgAffiliationMidEdgeVertex,
} from '../../domain/affiliation/messages';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../../domain/consistency/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, rejectionOfThrow } from '../consistency-binding';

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

/**
 * 斜めの辺 (7,0)–(0,3) の上の 2 点（辺に沿った割合 t1・t2、目盛りへ丸める）。`shared` なら王国も同じ id の頂点を
 * 辺の途中に持つ（共有頂点。文の言う直し方をした形）。
 */
function tShape(t1: number, shared: boolean, tag: string): { kingdom: Face; province: Face } {
  const t2 = Math.min(0.97, t1 + 0.17);
  const p1 = q(7 - 7 * t1, 3 * t1);
  const p2 = q(7 - 7 * t2, 3 * t2);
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
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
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

/** 斜めの辺に沿った 40 か所。 */
const POSITIONS = Array.from({ length: 40 }, (_, i) => (i + 1) / 43);

describe('B198 — 頂点が相手の辺の途中に乗る形のまま所属変更すると、原因と直し方を言って断る', () => {
  it('確定の年にその形なら、断る文は「東州」の頂点が「王国」の頂点と頂点の間に乗っていると言う。共有頂点にすれば全部通る', () => {
    const refusals: string[] = [];
    for (const t of POSITIONS) {
      const { kingdom, province } = tShape(t, false, '');
      const refusal = refusalOf(reparent(project([history('K', [{ year: 1000, face: kingdom }]), history('C1', [{ year: 1000, face: province }])]), 1000));
      if (refusal !== null) refusals.push(refusal);
    }
    // 直す前の文（面積が合わない、だけを言う）にはならない。提案の検算は通っても、確定の作り替えがその年で止まる
    // 形がある。そのときは確定の年を入れた文になる。
    expect(refusals.length).toBeGreaterThan(0);
    const expected = new Set([msgAffiliationMidEdgeVertex('東州', '王国'), msgAffiliationMidEdgeVertex('東州', '王国', '1000年')]);
    expect(refusals.filter((r) => !expected.has(r))).toEqual([]);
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
      province: face('C1', '東州', [['c0-0', q(30, 0)], ['c1-0', q(40, 0)], ['c2-0', q(40, 30)], ['c3-0', q(30, 30)]]),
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

  it('文は文言の表の 1 本から作る。後の年の文は、ほかの文と同じく「その年へ行って」と言う', () => {
    expect(msgAffiliationMidEdgeVertex('東州', '王国')).toBe(
      '「東州」の頂点が「王国」の頂点と頂点の間に乗っているため、直轄領を作れず、所属変更を確定しませんでした。「王国」のその位置に頂点を足して「東州」の頂点に吸着させ、共有頂点にしてから、もう一度所属変更してください。',
    );
    expect(msgAffiliationMidEdgeVertex('東州', '王国', '3600年')).toBe(
      '3600年の「東州」の頂点が「王国」の頂点と頂点の間に乗っているため、直轄領を作れず、所属変更を確定しませんでした。3600年へ行って、「王国」のその位置に頂点を足して「東州」の頂点に吸着させ、共有頂点にしてから、もう一度所属変更してください。',
    );
    expect(msgAffiliationLaterDirectDomain('3600年', '王国')).toContain('3600年へ行って、');
  });

  it('守りは、T 字を持たない後の年の断りには今までの文を使う', () => {
    const refusal = rejectionOfThrow(new AffiliationDirectDomainError(KINGDOM, '王国', Y(3600), 'add-up'));
    expect(refusal.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(refusal.message).toBe(msgAffiliationLaterDirectDomain('3600年', '王国'));
  });
});
