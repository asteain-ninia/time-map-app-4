// バグ狩り hunt8 の新 1: 合体（結合）で居なくなった上位領域 P の終わりを外すと、P は後の年に再び現れる（P を指したまま
// 残る後の年の記録で下位領域が入る。B191 の段階 2 から、合体（結合）の確定は所属を外す歴史の錨を書かない）。確定は
// 正しいが、確定の後の材料と画面の一番下の行が「P はその年で終わる」とだけ言い、再び現れる年を言わなかった。
//
// 出る入力と出ない入力の比べ: 手順 2（後の年に A・B を合体して P の下に置く）を省くと、延ばした期間の全部に
// 下位領域が居ないので断る（noChildrenToRestore）。手順 2 があると、延ばした期間の途中（3001 年）から下位領域が
// 入るので確定する。その確定で、編集した上位領域自身の「居なくなる区間」を、切った手順ごとに「再び現れる年なし」で
// 数えていたのが根（`interval-edit.ts` の `editFeatureInterval`）。いまは最後の記録との差で数え、ほかの集約地物と
// 同じ 1 本（`cascadedEndsOf`）で再び現れる年を求める。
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
import { checkConsistency, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';

import { createAnchorIntervalCommandForRoot, createLiveAffiliationBinding, createLiveMergeBinding } from './consistency-binding';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { buildSetEndIntent, intervalSelfEndsStatus } from './property/index';

const calendar = getCalendar('gregorian');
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

const summary = (cascaded: readonly { featureId: FeatureId; at: { year: number }; whole: boolean; returnsAt: { year: number } | null }[]) =>
  cascaded.map((c) => `${String(c.featureId)}@${String(c.at.year)}${c.returnsAt === null ? '' : `→${String(c.returnsAt.year)}`}${c.whole ? '(whole)' : ''}`);

describe('hunt8 の新 1: 終わりを外した上位領域が後の年に再び現れるなら、材料と画面の一番下の行がその年を言う', () => {
  it('出ない入力: 後の年に P の下へ入る記録が無ければ、延ばした期間に戻せる下位領域が無いので断る', () => {
    const { root, P } = endedByMerge(false);
    const built = unend(root, P);
    expect(built.ok ? 'ok' : built.reason.code).toBe('noChildrenToRestore');
  });

  it('出る入力: 確定し、P は 2500 年で終わって 3001 年から再び現れる。材料も一番下の行もそう言う', () => {
    const { root, P, N1 } = endedByMerge(true);
    expect(featureByIdAt(root, Y(3001), P)).toBeUndefined();
    const built = unend(root, P);
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const after = built.command.execute(root).state;
    // 記録の動き（B191 の段階 2 の結果。変えない）: P は 1000〜2500 年と 3001 年から居て、3001 年から N1 が P の下に入る。
    expect(featureByIdAt(after, Y(2500), P)).toBeUndefined();
    expect(featureByIdAt(after, Y(3001), P)?.kind).toBe('aggregate');
    expect(featureByIdAt(after, Y(3001), N1!)?.parentId).toBe(P);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    // 材料と文が事実を言う。
    expect(summary(built.cascaded)).toEqual([`${String(P)}@2500→3001`]);
    expect(built.restored).toEqual([]);
    expect(intervalSelfEndsStatus(built.cascaded, P, calendar)).toBe(
      '2500年からは下位領域が 1 件も残らないので、この上位領域は2500年で終わり、3001年から再び現れます。',
    );
  });

  it('空の区間が 2 つあれば区間ごとに 1 文で言い、前の区間は再び現れる年も言う（「○年で終わります」を 2 回言わない）', () => {
    const { root: base, P, N1 } = endedByMerge(true);
    // 3500 年に N1 を最上位へ移す: 延ばした期間のうち、P の下に下位領域が居るのは 3001〜3500 年だけになる。
    const root = reparent(base, 3500, [String(N1)], parentNone);
    const built = unend(root, P);
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const after = built.command.execute(root).state;
    expect(featureByIdAt(after, Y(3001), P)?.kind).toBe('aggregate');
    expect(featureByIdAt(after, Y(3500), P)).toBeUndefined();
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(summary(built.cascaded)).toEqual([`${String(P)}@2500→3001`, `${String(P)}@3500`]);
    expect(intervalSelfEndsStatus(built.cascaded, P, calendar)).toBe(
      '2500年からは下位領域が 1 件も残らないので、この上位領域は2500年で終わり、3001年から再び現れます。' +
        '3500年からは下位領域が 1 件も残らないので、この上位領域は3500年で終わります。',
    );
  });
});
