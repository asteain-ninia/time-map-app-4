// バグ狩り hunt8 の新 1 の形: 合体（結合）で居なくなった上位領域 P の終わりを外す。P の下位領域 A・B は、合体（結合）で
// できた集約地物の下へ移っている（P を指したまま残る後の年の記録で下位領域が入ることもある。B191 の段階 2 から、合体
// （結合）の確定は所属を外す歴史の錨を書かない）。
//
// B321 の直しのときは、延ばした期間の下位領域の居ない区間を切り、「P は 2500 年で終わり、3001 年から再び現れる」と
// 言っていた（進め役の仮決定 17）。B74（所有者の答え 2026-12-10）で、延ばした期間の下位領域の居ない区間は、直前の
// 年の下位領域を合わせた形の末端地物として続くようになった（終わって再び現れる形にはしない。
// `interval-edit.ts` の `editFeatureInterval` と `aggregate-leaf-period.ts`）。この形では、写した形が、合体（結合）で
// できた集約地物の下にまだ居る A・B と重なるので、確定の束ねは競合解決のダイアログで止まる（質問 b の (ア) の扱いを
// 終わりの側に当てた進め役の仮決定）。
//
// 操作は画面と同じ確定の束ね（所属変更・結合・存続期間の編集）を通す。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { planAffiliationTargets } from '../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { PROPERTY_DECISION } from '../domain/merge/decision';
import { buildMergeProposal, MERGE_LATER_ANCHORS, MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { timePointYear } from '../domain/time/time-point';

import { createAnchorIntervalCommandForRoot, createLiveAffiliationBinding, createLiveIntervalBinding, createLiveMergeBinding } from './consistency-binding';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { buildSetEndIntent } from './property/index';

const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 最上位の面 A〜F（10 度角、3 × 2。隣どうしは頂点を共有する）。 */
function flat(): DomainProject {
  const histories: FeatureHistory[] = [];
  const placed: ReturnType<typeof leafTile>[] = [];
  ['A', 'B', 'C', 'D', 'E', 'F'].forEach((id, i) => {
    const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10, undefined, placed);
    placed.push(t);
    histories.push({
      featureId: fid(id),
      series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-0`, [t.feature], t.vertices), Y(0), null)] },
    });
  });
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

let seq = 0;
function mint(prefix: string): { readonly feature: () => FeatureId; readonly vertex: () => ReturnType<typeof asVertexId>; readonly ring: () => ReturnType<typeof asRingId> } {
  const p = `${prefix}${String((seq += 1))}`;
  let n = 0;
  return {
    feature: () => asFeatureId(`${p}N${String((n += 1))}`),
    vertex: () => asVertexId(`${p}v${String((n += 1))}`),
    ring: () => asRingId(`${p}r${String((n += 1))}`),
  };
}

function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const plan = planAffiliationTargets(features, targets.map(fid));
  const r = buildAffiliationProposalForTargets(features, plan.leafIds, decision, {
    idState: createIdGeneratorState(),
    now: () => 0,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
  });
  if (r.status !== 'proposal') throw new Error(`proposal:${r.status}`);
  const m = mint('r');
  const res = createLiveAffiliationBinding({ getRoot: () => root, nextVertexId: m.vertex, nextRingId: m.ring }).startProcess(
    toAffiliationEditProposal(r.proposal, t),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return res.state;
}

/** `year` 年に `targetIds` を合体（結合）する（新しい素性。結ぶ地物の後の年の錨は「再び現れる」）。結果地物の id も返す。 */
function merge(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  decision: ParentDecision,
): { readonly state: DomainProject; readonly resultId: FeatureId } {
  const t = Y(year);
  const m = mint('m');
  const r = buildMergeProposal({
    features: featuresAt(root, t),
    vertices: verticesAt(root, t),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: { kind: PROPERTY_DECISION.New, properties: { attributes: createBasicAttributes(`結合${String(year)}`, year, year), color: COLOR } },
    ids: { nextFeatureId: m.feature, nextVertexId: m.vertex, nextRingId: m.ring },
    laterAnchors: MERGE_LATER_ANCHORS.Reappear,
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`proposal:${r.status}`);
  const res = createLiveMergeBinding({ getRoot: () => root, nextVertexId: m.vertex, nextRingId: m.ring }).startProcess(
    toMergeEditProposal(r.proposal, t),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return { state: res.state, resultId: r.proposal.resultFeatureId };
}

/** 手順 1〜3: 1000 年に A・B を新しい上位領域 P の下へ。`withLater` なら 3001 年に A・B を合体して P の下へ。2500 年に P と C を合体して最上位へ。 */
function endedByMerge(withLater: boolean): { readonly root: DomainProject; readonly P: FeatureId; readonly N1: FeatureId | null } {
  let root = reparent(flat(), 1000, ['A', 'B'], parentCreate({ name: 'P' }, parentNone));
  const P = featuresAt(root, Y(1000)).find((f) => f.attributes.name === 'P')!.id;
  let N1: FeatureId | null = null;
  if (withLater) {
    const m = merge(root, 3001, ['A', 'B'], parentExisting(P));
    root = m.state;
    N1 = m.resultId;
  }
  root = merge(root, 2500, [String(P), 'C'], parentNone).state;
  return { root, P, N1 };
}

/** 存続期間の欄で、P の最初の歴史の錨の終わりを外す（画面と同じ確定の組み立て）。 */
function unend(root: DomainProject, P: FeatureId) {
  const own = root.histories.find((h) => h.featureId === P)!;
  return createAnchorIntervalCommandForRoot(root, buildSetEndIntent(P, own.series.entries[0]!.anchor.id, null));
}

/** 確定の束ね（画面と同じ入口）で P の終わりを外したときの、競合解決のダイアログに並ぶ組（P と相手）。止まらなければ状態の名前。 */
function liveConflicts(root: DomainProject, P: FeatureId): readonly string[] | string {
  const own = root.histories.find((h) => h.featureId === P)!;
  let n = 0;
  const begun = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
    nextRingId: () => asRingId(`ir${String((n += 1))}`),
  }).start(buildSetEndIntent(P, own.series.entries[0]!.anchor.id, null));
  if (!begun.ok) return begun.reason.code;
  if (begun.result.status !== PROCESS_STATUS.ConflictsPending) return begun.result.status;
  return [
    ...new Set(
      begun.result.conflicts.map((c) => {
        const other = c.a.featureId === P ? c.b.featureId : c.a.featureId;
        return c.a.featureId === P || c.b.featureId === P ? String(other) : `${String(c.a.featureId)}/${String(c.b.featureId)}`;
      }),
    ),
  ].sort();
}

describe('hunt8 の新 1 の形（B74 の後）: 合体（結合）で居なくなった上位領域の終わりを外すと、延ばした期間は末端地物として続く', () => {
  it('後の年に P の下へ入る記録が無い形: 2500 年からは A・B を合わせた形の末端地物になり、A・B と重なるので確定の束ねは競合解決で止まる', () => {
    const { root, P } = endedByMerge(false);
    const built = unend(root, P);
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const after = built.command.execute(root).state;
    expect(featureByIdAt(after, Y(2600), P)?.kind).toBe('leaf');
    expect(featureByIdAt(after, Y(5000), P)?.kind).toBe('leaf');
    expect(built.cascaded).toEqual([]);
    expect(built.restored).toEqual([]);
    expect(liveConflicts(root, P)).toEqual(['A', 'B']);
  });

  it('後の年（3001 年）に P の下へ入る記録がある形: 途中の空（2500〜3001 年）は末端地物になり、終わって再び現れる形にはしない', () => {
    const { root, P, N1 } = endedByMerge(true);
    expect(featureByIdAt(root, Y(3001), P)).toBeUndefined();
    const built = unend(root, P);
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const after = built.command.execute(root).state;
    expect(featureByIdAt(after, Y(2600), P)?.kind).toBe('leaf');
    expect(featureByIdAt(after, Y(3001), P)?.kind).toBe('aggregate');
    expect(featureByIdAt(after, Y(3001), N1!)?.parentId).toBe(P);
    expect(built.cascaded).toEqual([]);
    expect(liveConflicts(root, P)).toEqual(['A', 'B']);
  });

  it('空の区間が 2 つになる形（3500 年に N1 を最上位へ移す）: 2 つとも末端地物になる', () => {
    const { root: base, P, N1 } = endedByMerge(true);
    const root = reparent(base, 3500, [String(N1)], parentNone);
    const built = unend(root, P);
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const after = built.command.execute(root).state;
    expect([2600, 3001, 3600].map((year) => featureByIdAt(after, Y(year), P)?.kind)).toEqual(['leaf', 'aggregate', 'leaf']);
    expect(built.cascaded).toEqual([]);
    expect(liveConflicts(root, P)).toEqual(['A', 'B', String(N1)].sort());
  });
});
