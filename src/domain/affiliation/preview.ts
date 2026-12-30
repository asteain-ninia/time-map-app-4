// U28 — 所属変更を **確定する前に** 何が起きるかを数える説明器（増分 7 の中身 4）。
//
// 確定そのものは {@link buildAffiliationProposalForTargets} が持つ。この module は、直轄領（分け残し）が 1 件増えるか
// どうかと、その既定名称を先に出す（行き先がほかの年に持つ直轄領を確定が使い回すときは、その直轄領の名前。B219）。
// 移す地物の洗い直しは `moved-targets.ts`。
//
// **確定と別の規則を書かない**（教訓 5.26 / 5.29）。直轄領の名前は {@link defaultDirectDomainName} を通す。ここに 2 つ目の
// 判定を置くと、画面の予告と実際の結果が食い違う。
//
// 文言は持たない（UI 側で組む）。返すのは機械可読な ID と件数だけである。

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
 * 決定を辿って「**外から子を 1 つ得ることになる既存の地物**」の ID を返す。
 *
 * - `existing(X)` → X（対象がそのまま X の子になる）。
 * - `create(spec, above)` → `above` を再帰的に辿る（新しい集約が `above` の子になる）。
 * - `none` → undefined（誰も子を得ない）。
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
 * その年の地物 `features` のうち、`movedIds` を `gainingId`（下位領域を得る既にある地物。{@link gainingParentId}。
 * 最上位へ移すなら undefined）の下へ移すと、**その年から存在しなくなる集約地物**（下位領域を全て失う上位領域と、それで
 * 下位領域が居なくなるその上）。その年の存在の前後の差で、読む側と同じ決まり（`hierarchy/existence.ts` の
 * `existingFeatures`）で数える。確定は記録を切らないので、確定の後に画面が読む存在と同じ。
 *
 * 並びは下から順（下位領域を失った上位領域が先、それで下位領域が居なくなるその上が後。同じ段は `features` の並びの順）。
 * 確認の画面が、この順で名前を並べる。
 *
 * `features` は確定の提案に渡すのと同じ地物（その年に存在する地物に、行き先がその年に存在しない集約地物ならそれと上の
 * 存在しない集約地物を足したもの）。新しく作る上位領域は `gainingId` の下に入り、移す地物が居る間は存在するので、
 * 移す地物を `gainingId` の下へ直に置いて数えても、既にある集約地物の答えは同じ。後の年の分は
 * `emptied-parents.ts` の `planEmptiedParents`。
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
  // 下から順に並べる: 編集前に存在した下位領域が、移す地物か、すでに並べた上位領域だけになったものから並べる。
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
  // 所属が輪になった壊れた記録で並べ残したものは、`features` の並びの順で後ろに置く。
  for (const f of gone) if (!settled.has(f.id)) out.push(f.id);
  return out;
}

/** 直轄領が 1 件増える見込みと、その既定名称（G-4 / FR-37 must）。 */
export interface DirectDomainPreview {
  /** 分け残しの持ち主になる地物（＝子を得る形状持ち末端）。 */
  readonly ownerId: FeatureId;
  /** その地物の名前（画面の予告文に出す）。 */
  readonly ownerName: string;
  /**
   * 空欄のときの名前。新しく作るなら既定名称「<元名> 直轄領」、ほかの年の直轄領を使い回すならその直轄領の、
   * この年の直前の名前（{@link reusedDirectDomainName}）。利用者はこれを上書きできる。
   */
  readonly defaultName: string;
  /** 確定が行き先のほかの年の直轄領を使い回すか（B219。上書きした名前は、この年からの改名になる）。 */
  readonly reused: boolean;
}

/**
 * 所属変更の確定が使い回す、行き先 `ownerId` のほかの年の直轄領の、`at` から入る名前（B219）。確定と同じ処理
 * （`directDomainToReuse` で選び、`reusedDirectDomainRecordAt` で型を引く）を、確定と同じく編集前の記録
 * `histories` に適用する。使い回す直轄領が無ければ undefined（確定は新しく作る）。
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
  // 利用者が名前を付けていない直轄領は、行き先のその年の名前に追従する（B303。確定の最後の `syncDirectDomainLooks`
  // と同じ規則。上位領域の名前も同じ処理で取得する）。
  if (record.directDomainNamedByUser === true) return record.attributes.name;
  const ownerName = parentLookAt(histories, ownerId, at, calendar)?.name;
  return ownerName === undefined ? record.attributes.name : defaultDirectDomainName(ownerName);
}

/**
 * この決定で **直轄領（分け残し）が生まれるか**を先に見る（FR-37）。
 *
 * 生まれるのは「**自分の形を持つ末端が、外から子を得たとき**」だけである（集約は形を
 * 持たないので分け残しが無い）。確定側の {@link generateDirectDomains} と同じ条件を、
 * 決定から先読みしている。
 *
 * **形の差が空（子が親を完全に覆う）なら実際には作られない**が、それは頂点の実体を
 * 解かないと分からない。画面は「1 件増えます」と予告し、名前を先に聞く —— 予告が
 * 外れる側（増えない）は害が無く、逆に「聞かないまま作る」ほうが取り返しがつかない。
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
  if (owner.kind === FEATURE_KIND.Aggregate) return null; // 集約は形を持たない（FR-35）。
  if (owner.kind !== FEATURE_KIND.Leaf) return null; // 点・線は親になれない（ParentKind で拒否）。
  const ownerName = owner.attributes.name;
  const reusedName = reusedNameOf?.(ownerId);
  return reusedName === undefined
    ? { ownerId, ownerName, defaultName: defaultDirectDomainName(ownerName), reused: false }
    : { ownerId, ownerName, defaultName: reusedName, reused: true };
}
