// 確定の関門: 1 つの輪が同じ頂点を 2 回参照する形（FR-32）を、新しく作らない（B665）。
// 東の端と西の端が同じ位置で重なる面を上位領域にして下位領域を追加すると、直轄領の組み立てが両端の頂点を同じ頂点に
// まとめる。別の面情報をこの面の下位領域にする所属変更も同じ。分割・穴あけ・結合は、形を組む所
// （`domain/vertex-weld.ts` の `ringRevisitsCoordinate`）で断る。

import { describe, expect, it } from 'vitest';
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
import { F, Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';

type Corner = readonly [id: string, lon: number, lat: number];

/** 追加ツールで両端を経度 -180 度と +180 度に配置した面の、保存される形（+180 度は -180 度として記録される）。 */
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
function addChildUnder(root: DomainRoot): ProcessResult<DomainRoot> {
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  });
  const snapshot: AddSnapshot = {
    feature: leafOf('B', CHILD.map((c) => c[0]), { parent: 'A' }),
    vertices: verts(CHILD),
    sharedCandidateIds: new Map(),
  };
  return binding.startProcess(createEditProposal(F('B'), Y(100), snapshot));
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

describe('1 つの輪が同じ頂点を 2 回参照する形を、新しく作らない（B665）', () => {
  it('東の端と西の端が同じ位置で重なる面を上位領域にする下位領域の追加は、確定しない', () => {
    const result = addChildUnder(project([faceA(SEAM_TO_SEAM)]));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain('輪郭が同じ頂点を 2 回通る');
    expect(result.message).toContain('この形を確定しませんでした');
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

  it('東の端と西の端が同じ位置で重なる面を上位領域にする所属変更は、確定しない', () => {
    const result = moveUnder(project([faceA(SEAM_TO_SEAM), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain('輪郭が同じ頂点を 2 回通る');
    expect(result.message).toContain('所属を変更しませんでした');
  });

  it('東の端を経度 179.99999 度で止めた面を上位領域にする所属変更は、確定する', () => {
    const result = moveUnder(project([faceA(SHORT_OF_SEAM), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(anyRingRevisits(result.state)).toBe(false);
  });

  it('もとから同じ頂点を 2 回参照している面を上位領域にする所属変更は、確定する（新しく増やしていない）', () => {
    const result = moveUnder(project([faceA(SEAM_TO_SEAM, ALREADY_REVISITING), faceC]));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });
});
