// バグ狩り hunt8 の新 1 の形: 合体（結合）で居なくなった上位領域 P の終わりを延ばす・消す。P の下位領域 A・B は、合体（結合）で
// できた集約地物の下へ移っている（P を指したまま残る後の年の記録で下位領域が入ることもある。B191 の段階 2 から、合体
// （結合）の確定は所属を外す歴史の錨を書かない）。
//
// B321 の直しのときは、延ばした期間の下位領域の居ない区間を切り、「P は 2500 年で終わり、3001 年から再び現れる」と
// 言っていた（進め役の仮決定 17）。B74（所有者の答え 2026-12-10）で、延ばした期間の下位領域の居ない区間は、直前の
// 年の下位領域を合わせた形の末端地物として続くようになった（終わって再び現れる形にはしない）。この形では、写す形の
// 元の A・B が、その期間に合体（結合）でできた集約地物の下にまだ居て、写すとそっくり重なるので、終わりを延ばさずに
// 理由を言う（`interval-edit.ts` の `editFeatureInterval` と `aggregate-leaf-period.ts`。README の B-2 の仮決定 4 を
// 終わりの側にも当てた進め役の決定 2026-12-11）。後の年に P の下へ入る記録があっても無くても同じ。
// 終わりを消したときは、末端地物の期間を作らないので断らない（B259）。
//
// 操作は画面と同じ確定の束ね（所属変更・結合・存続期間の編集）を通す。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { PROPERTY_DECISION } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { timePointYear } from '../domain/time/time-point';

import { createLiveAffiliationBinding, createLiveMergeBinding } from './consistency-binding';
import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { buildSetEndIntent, intervalRejectionMessage } from './property/index';
import { mergeOnScreen } from '../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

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
    uiSettings: DEFAULT_UI_SETTINGS,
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
  const r = buildAffiliationProposalForTargets(features, targets.map(fid), decision, {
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

/** `year` 年に `targetIds` を合体（結合）する（新しい素性）。結果地物の id も返す。 */
function merge(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  decision: ParentDecision,
): { readonly state: DomainProject; readonly resultId: FeatureId } {
  const t = Y(year);
  const m = mint('m');
  const r = mergeOnScreen(root, t, {
    features: featuresAt(root, t),
    vertices: verticesAt(root, t),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: { kind: PROPERTY_DECISION.New, properties: { attributes: createBasicAttributes(`結合${String(year)}`, year, year), color: COLOR } },
    ids: { nextFeatureId: m.feature, nextVertexId: m.vertex, nextRingId: m.ring },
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

/** 存続期間の欄で、P の最初の歴史の錨の終わりを `year` 年へ延ばす（null なら消す。画面と同じ確定の組み立て）。 */
function moveEnd(root: DomainProject, P: FeatureId, year: number | null) {
  const own = root.histories.find((h) => h.featureId === P)!;
  return previewAnchorIntervalForRoot(root, buildSetEndIntent(P, own.series.entries[0]!.anchor.id, year === null ? null : Y(year)));
}

/** 断った理由の、画面の一番下の行の文。 */
const refusalOf = (built: ReturnType<typeof moveEnd>): string => (built.ok ? 'ok' : intervalRejectionMessage(built.reason));

const REFUSAL =
  '存続期間を変更できません: 延長した期間には下位領域が無いため、直前の年の下位領域を合わせた形の末端地物として扱いますが、' +
  'その期間には元の下位領域が別の上位領域の下や最上位に存在し、形が重なります。' +
  '延長した期間もこの上位領域の下位領域とする場合は、所属変更で、その地物をこの上位領域の配下に戻してください。';

describe('hunt8 の新 1 の形（B74 の後）: 合体（結合）で居なくなった上位領域の終わりを延ばすと、形の元の下位領域と重なるので断る', () => {
  it('後の年に P の下へ入る記録が無い形: 延ばした期間（2500 年から）に、A・B が合体（結合）でできた集約地物の下に居る', () => {
    const { root, P } = endedByMerge(false);
    const built = moveEnd(root, P, 3800);
    expect(built.ok ? [] : built.reason.code === 'leafPeriodFormerChildrenPresent' ? built.reason.featureIds.map(String).sort() : built.reason.code).toEqual(['A', 'B']);
    expect(refusalOf(built)).toBe(REFUSAL);
  });

  it('後の年（3001 年）に P の下へ入る記録がある形も同じく断る。延ばした期間の途中の空を、終わって再び現れる形にはしない', () => {
    const { root, P } = endedByMerge(true);
    expect(featureByIdAt(root, Y(3001), P)).toBeUndefined();
    const built = moveEnd(root, P, 3800);
    expect(built.ok ? 'ok' : built.reason.code).toBe('leafPeriodFormerChildrenPresent');
    expect(refusalOf(built)).toBe(REFUSAL);
  });

  it('空の区間が 2 つになる形（3500 年に N1 を最上位へ移す）も同じく断る', () => {
    const { root: base, P, N1 } = endedByMerge(true);
    const root = reparent(base, 3500, [String(N1)], parentNone);
    const built = moveEnd(root, P, 3800);
    expect(built.ok ? 'ok' : built.reason.code).toBe('leafPeriodFormerChildrenPresent');
  });

  it('終わりを消すだけなら断らない。下位領域の居ない 2500 年からの P は、存在しないまま変わらない（B259・B435）', () => {
    for (const withLater of [false, true]) {
      const { root, P } = endedByMerge(withLater);
      const built = moveEnd(root, P, null);
      if (!built.ok) throw new Error(refusalOf(built));
      expect([2499, 2500, 3000, 3001].map((year) => featureByIdAt(built.finalState, Y(year), P) !== undefined)).toEqual([true, false, false, false]);
    }
  });
});
