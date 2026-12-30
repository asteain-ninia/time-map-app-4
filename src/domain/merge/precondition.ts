// 合体（結合）できる条件。確定のボタンを押せるかと、確定の前の検査の両方が、
// {@link validateMergePreconditions} を使う。所属変更の条件とは別のものなので、まとめない。
//
// その年に存在するかは、`features` に入っているかで決める。記録に付いている表示専用の開始年と
// 終了年（`attributes.startYear / endYear`）は見ない。

import { FEATURE_KIND, type Feature } from '../feature';
import { buildForest, descendantIds, type Forest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

/** 断りの種類。 */
export const MERGE_REJECT = {
  /** 結合対象が 2 件未満。 */
  TooFew: 'too-few',
  /** その年に存在しない。年を動かして存在しなくなったときも当たる。 */
  NotPresentAtTime: 'not-present-at-time',
  /** 対象に点情報・線情報が含まれている。 */
  NotArea: 'not-area',
  /** 対象同士が縦方向 (上位下位) 関係にある。 */
  VerticalRelation: 'vertical-relation',
} as const;

export type MergeRejectKind = (typeof MERGE_REJECT)[keyof typeof MERGE_REJECT];

/** 検証述語の判定結果: 合法、または拒否種別 + 関与 ID。 */
export type MergeVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: MergeRejectKind;
      /** 関与する対象 ID (診断 / UI 用)。違反に関係する 1〜2 件。 */
      readonly featureIds: readonly FeatureId[];
    };

const LEGAL: MergeVerdict = { ok: true };

function illegal(reason: MergeRejectKind, featureIds: readonly FeatureId[]): MergeVerdict {
  return { ok: false, reason, featureIds };
}

/** `a` と `b` の一方が、もう一方の下（直接の下位領域か、さらにその下）にあるか。 */
export function isVerticallyRelated(forest: Forest, a: FeatureId, b: FeatureId): boolean {
  if (a === b) return true;
  if (descendantIds(forest, a).includes(b)) return true;
  if (descendantIds(forest, b).includes(a)) return true;
  return false;
}

/**
 * 合体できるかを、次の順に調べる。
 *
 * 1. 2 件未満なら TooFew。同じ id は 1 件と数える。
 * 2. `features` に無い地物があれば NotPresentAtTime。
 * 3. 点情報か線情報があれば NotArea。
 * 4. どれか 2 件が上位・下位の関係にあれば VerticalRelation。
 *
 * `features` には、その年に存在する地物だけを渡す。
 */
export function validateMergePreconditions(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
): MergeVerdict {
  const unique = [...new Set(targetIds)];
  if (unique.length < 2) {
    return illegal(MERGE_REJECT.TooFew, unique);
  }

  const forest = buildForest(features);

  // 2. 全部がその年に存在するか。
  for (const id of unique) {
    if (!forest.byId.has(id)) return illegal(MERGE_REJECT.NotPresentAtTime, [id]);
  }

  // 3. 全部が面情報か集約地物か。一覧の印からは、点情報・線情報も入る。
  for (const id of unique) {
    const kind = forest.byId.get(id)?.kind;
    if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) {
      return illegal(MERGE_REJECT.NotArea, [id]);
    }
  }

  // 4. どの 2 件も、上位・下位の関係に無いか。
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const a = unique[i];
      const b = unique[j];
      if (a === undefined || b === undefined) continue;
      if (isVerticallyRelated(forest, a, b)) {
        return illegal(MERGE_REJECT.VerticalRelation, [a, b]);
      }
    }
  }

  return LEGAL;
}
