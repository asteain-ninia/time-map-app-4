// 所属変更を確定する前に、直轄領が 1 つ増えるかと、その名前を求める。確定は
// `buildAffiliationProposalForTargets` が行う。名前は、確定時と同じ {@link defaultDirectDomainName}
// で作る。ほかの年の直轄領を使い回すときは、その名前になる。文言は画面側で作る。

import { FEATURE_KIND, withChosenParentId, isAreaFeature, type Feature } from '../feature';
import { existingFeatures } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { defaultDirectDomainName } from '../promotion/direct-domain';
import { parentLookAt } from '../promotion/direct-domain-follow';
import { directDomainToReuse, reusedDirectDomainRecordAt } from '../promotion/materialize-over-time';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { PARENT_DECISION, type ParentDecision } from './decision';

/**
 * 新しく下位領域を得る、既にある地物の id。`existing` ならその地物、`create` なら
 * `above` をたどった先、`none` なら undefined。
 */
export function gainingParentId(decision: ParentDecision): FeatureId | undefined {
  switch (decision.kind) {
    case PARENT_DECISION.Existing:
      return decision.parentId;
    case PARENT_DECISION.Create:
      return gainingParentId(decision.above);
    case PARENT_DECISION.None:
      return undefined;
  }
}

/**
 * その年の地物 `features` のうち、`movedIds` を `gainingId`（{@link gainingParentId}。最上位なら
 * undefined）の下へ移すと、その年から存在しなくなる集約地物。下位領域を全て失う上位領域と、
 * それで下位領域の無くなるその上。`hierarchy/existence.ts` の `existingFeatures` で前後を
 * 比べるので、確定の後と同じになる。
 *
 * 並びは下から順。同じ段では `features` の順。確認の画面が、この順で名前を並べる。
 *
 * `features` には、確定の案と同じ地物を渡す。新しい上位領域は、移す地物がある間は存在するので、
 * `gainingId` のすぐ下に置いたものとして数えてよい。より新しい年の分は `planEmptiedParents`。
 */
export function aggregatesAbsentAfterMove(
  features: readonly Feature[],
  movedIds: readonly FeatureId[],
  gainingId: FeatureId | undefined,
): readonly FeatureId[] {
  const moved = new Set<FeatureId>(movedIds);
  const standing = (list: readonly Feature[]): ReadonlySet<FeatureId> =>
    new Set(existingFeatures(list, () => false).map((f) => f.id));
  const before = standing(features);
  const after = standing(features.map((f) => (isAreaFeature(f) && moved.has(f.id) ? withChosenParentId(f, gainingId) : f)));
  const gone = features.filter((f) => f.kind === FEATURE_KIND.Aggregate && before.has(f.id) && !after.has(f.id));
  if (gone.length <= 1) return gone.map((f) => f.id);
  // 下から順に並べる。編集前の下位領域が、移す地物か、すでに並べた上位領域だけになったものから
  // 並べる。
  const out: FeatureId[] = [];
  const settled = new Set<FeatureId>(moved);
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of gone) {
      if (settled.has(f.id)) continue;
      const waiting = features.some((c) => c.parentId === f.id && c.id !== f.id && before.has(c.id) && !settled.has(c.id));
      if (waiting) continue;
      settled.add(f.id);
      out.push(f.id);
      changed = true;
    }
  }
  // 所属が循環した記録で並べ残したものは、`features` の順で後ろに置く。
  for (const f of gone) if (!settled.has(f.id)) out.push(f.id);
  return out;
}

/** 直轄領が 1 つ増える見込みと、その既定の名前。 */
export interface DirectDomainPreview {
  /** 直轄領を持つことになる地物（下位領域を得る、形を持つ末端地物）。 */
  readonly ownerId: FeatureId;
  /** その地物の名前（画面の予告文に出す）。 */
  readonly ownerName: string;
  /**
   * 空欄のときの名前。新しく作るなら「<元の名前> 直轄領」、使い回すならその直轄領の
   * 名前（{@link reusedDirectDomainName}）。
   */
  readonly defaultName: string;
  /** ほかの年の直轄領を使い回すか。付けた名前は、この年からの改名になる。 */
  readonly reused: boolean;
}

/**
 * 確定時に使い回す、`ownerId` のほかの年の直轄領の、`at` からの名前。無ければ undefined で、
 * 確定時に新しく作る。確定時と同じ処理を、編集前の記録 `histories` に適用する。
 */
export function reusedDirectDomainName(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): string | undefined {
  const history = directDomainToReuse(histories, ownerId, new Set(targetIds));
  if (history === undefined) return undefined;
  const record = reusedDirectDomainRecordAt(history, ownerId, at, calendar);
  if (record === undefined) return undefined;
  // 利用者が名前を付けていない直轄領は、上位領域のその年の名前に合わせる。確定の最後に行う
  // `syncDirectDomainLooks` と同じ決まり。
  if (record.directDomainNamedByUser === true) return record.attributes.name;
  const ownerName = parentLookAt(histories, ownerId, at, calendar)?.name;
  return ownerName === undefined ? record.attributes.name : defaultDirectDomainName(ownerName);
}

/**
 * この選択で直轄領ができるかを、確定の前に調べる。できるのは、自分の形を持つ末端地物が、
 * 下位領域を得たときだけ。
 *
 * 下位領域が上位領域を全部覆うと、実際には作られないが、形を計算しないと分からない。予告が外れて
 * 増えないほうは害が無いので、名前を先に聞く。
 */
export function previewDirectDomain(
  features: readonly Feature[],
  decision: ParentDecision,
  reusedNameOf?: (ownerId: FeatureId) => string | undefined,
): DirectDomainPreview | null {
  const ownerId = gainingParentId(decision);
  if (ownerId === undefined) return null;
  const owner = features.find((f) => f.id === ownerId);
  if (owner === undefined) return null;
  if (owner.kind === FEATURE_KIND.Aggregate) return null; // 集約は形を持たない。
  if (owner.kind !== FEATURE_KIND.Leaf) return null; // 点・線は親になれない（ParentKind で拒否）。
  const ownerName = owner.attributes.name;
  const reusedName = reusedNameOf?.(ownerId);
  return reusedName === undefined
    ? { ownerId, ownerName, defaultName: defaultDirectDomainName(ownerName), reused: false }
    : { ownerId, ownerName, defaultName: reusedName, reused: true };
}
