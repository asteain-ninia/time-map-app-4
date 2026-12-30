// 所属変更で、新しい上位領域にできる地物の判定。候補の一覧と、確定の前の検査の両方が
// {@link isLegalNewParent} を使う。結合の条件とは別のものなので、まとめない。
//
// 1. 同じ地物でなく、その年に存在し、面情報か集約地物である。
// 2. 移す地物の下位領域（さらにその下も含む）ではない。移す地物の今の上位領域は、候補に残す。
// 3. 直轄領ではない。
//
// その年に存在するかは、`forest` に入っているかで決める。記録に付いている表示専用の開始年と
// 終了年（`attributes.startYear / endYear`）は見ない。いま見ている年が書かれるだけなので、使うと、
// 別の年に分けた地物どうしで所属変更できなくなる。

import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, type Feature } from '../feature';
import { descendantIds, type Forest } from '../hierarchy/forest';
import { absentAggregates } from '../hierarchy/existence';
import type { FeatureId } from '../ids';

/** 断りの種類。 */
export const AFFILIATION_REJECT = {
  /** 候補が対象自身。 */
  SameFeature: 'same-feature',
  /** 候補が対象の下位領域 (孫含む) — 循環参照になる。 */
  Cycle: 'cycle',
  /** 候補が、その年に存在しない。 */
  ParentMissing: 'parent-missing',
  /** 対象が対象時刻に存在しない / 解決できない。 */
  TargetMissing: 'target-missing',
  /** 直接所属変更の対象種別が不正 (集約を直接張り替えようとした等)。 */
  TargetKind: 'target-kind',
  /** 点情報か線情報。面積を持たないので、下位領域の和にも、直轄領の元の形にもなれない。 */
  ParentKind: 'parent-kind',
  /**
   * 直轄領。下位領域を足すと、直轄領からさらに直轄領ができ、「○○ 直轄領
   * 直轄領」と続いてしまう。
   */
  DirectDomainParent: 'direct-domain-parent',
} as const;

export type AffiliationRejectKind =
  (typeof AFFILIATION_REJECT)[keyof typeof AFFILIATION_REJECT];

/** 検証述語の判定結果: 合法、または拒否種別を伴う非合法。 */
export type LegalityVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: AffiliationRejectKind };

const LEGAL: LegalityVerdict = { ok: true };

function illegal(reason: AffiliationRejectKind): LegalityVerdict {
  return { ok: false, reason };
}

/**
 * `candidateId` が、`targetId` の新しい上位領域になれるか。`forest` は、その年に存在する
 * 地物だけから作ったもの。
 *
 * `targetDescendants` は、移す地物の下位領域（さらにその下も含む）の id。候補ごとに求め直すと
 * 遅いので、一覧を作る側は 1 度だけ求めて渡す。省略するとここで求める。
 */
export function isLegalNewParent(
  forest: Forest,
  targetId: FeatureId,
  candidateId: FeatureId,
  targetDescendants?: ReadonlySet<FeatureId>,
): LegalityVerdict {
  if (candidateId === targetId) return illegal(AFFILIATION_REJECT.SameFeature);

  const target = forest.byId.get(targetId);
  const candidate = forest.byId.get(candidateId);
  if (target === undefined) return illegal(AFFILIATION_REJECT.TargetMissing);
  if (candidate === undefined) return illegal(AFFILIATION_REJECT.ParentMissing);

  // 面積を持たない点情報と線情報は、直轄領を作れないので断る。
  if (candidate.kind === FEATURE_KIND.Point || candidate.kind === FEATURE_KIND.Line) {
    return illegal(AFFILIATION_REJECT.ParentKind);
  }

  // 候補が移す地物の下にあれば、循環する。`descendantIds` は、循環したデータでも止まる。
  const descendants =
    targetDescendants ?? new Set(descendantIds(forest, targetId));
  if (descendants.has(candidateId)) return illegal(AFFILIATION_REJECT.Cycle);

  // 直轄領は、名前ではなくデータの印（{@link isDirectDomainLeaf}）で見分ける。利用者が「○○
  // 直轄領」と名付けたふつうの末端地物は、上位領域になれる。
  //
  // 循環より後に調べる。先に調べると、循環する移し方を「直轄領だから」という理由で断ってしまう。
  if (isDirectDomainLeaf(candidate)) {
    return illegal(AFFILIATION_REJECT.DirectDomainParent);
  }

  return LEGAL;
}

// ここから下は、その年に存在しない集約地物（記録はあるが下位領域が無い）を、新しい上位領域に
// 選ぶためのもの。地図と一覧には出ないが、候補には出す。選んで確定すると下位領域を得るので、
// その年から存在する。所属変更と結合が同じように使う。
//
// - 候補の一覧と {@link isLegalNewParent}: 存在しない集約地物を全部足す
//   （{@link destinationCandidateFeatures}）。
// - 確定と予告: 選んだ上位領域と、その上の存在しない集約地物だけを足す
//   （{@link featuresWithDestination}）。関係の無いものまで足すと、案が並び順の違いだけで書き直す。
//   選んだものだけを足すと、その上とのつながりが途切れ、循環も見逃す。
//
// どちらの森でも、選んだ上位領域から上へたどる道は同じなので、判定の結果は一致する。

/** 候補にする地物。その年に存在する `existing` の後ろに、存在しない集約地物 `absent` を並べる。 */
export function destinationCandidateFeatures(
  existing: readonly Feature[],
  absent: readonly Feature[],
): readonly Feature[] {
  return absent.length === 0 ? existing : [...existing, ...absent];
}

/**
 * 確定と予告が読む、その年の地物。記録上の地物 `recorded` のうち、存在する `existing` と、
 * 選んだ上位領域 `destinationId`（新しく作るなら、その上に置くもの）と、そこから上へたどって
 * 当たる存在しない集約地物。
 *
 * - 選んだ上位領域が存在するか、最上位（undefined）なら、`existing` をそのまま返す。
 * - 存在する地物は、`existing` のものを返す。上位領域が終わった後の直轄領のように、
 *   読み替えた写しが入っていることがある。
 * - 並びは `recorded` の順。下位領域の並びが、これで決まる。
 */
export function featuresWithDestination(
  existing: readonly Feature[],
  recorded: readonly Feature[],
  destinationId: FeatureId | undefined,
): readonly Feature[] {
  if (destinationId === undefined) return existing;
  const absentById = new Map<FeatureId, Feature>(absentAggregates(recorded).map((f) => [f.id, f] as const));
  // 所属が輪になった壊れた記録でも止まるように、たどった地物を覚える。
  const chain = new Set<Feature>();
  for (let id: FeatureId | undefined = destinationId; id !== undefined; ) {
    const feature = absentById.get(id);
    if (feature === undefined || chain.has(feature)) break;
    chain.add(feature);
    id = feature.parentId;
  }
  if (chain.size === 0) return existing;
  const existingById = new Map<FeatureId, Feature>(existing.map((f) => [f.id, f] as const));
  return recorded.flatMap((f) => existingById.get(f.id) ?? (chain.has(f) ? f : []));
}

/** 許可候補一覧の 1 件: 候補 ID とその表示名 (UI ピッカー用)。 */
export interface ParentCandidate {
  readonly featureId: FeatureId;
  /** UI 表示名 (面情報の名称属性)。 */
  readonly displayName: string;
}

/**
 * 地物 1 つの、新しい上位領域の候補（id と名前）。候補は {@link isLegalNewParent} で絞る。
 * 確定の前にも同じ関数で調べ直す。
 */
export function allowedParentCandidates(
  forest: Forest,
  targetId: FeatureId,
): ParentCandidate[] {
  const out: ParentCandidate[] = [];
  const targetDescendants = new Set(descendantIds(forest, targetId));
  for (const id of forest.orderedIds) {
    if (isLegalNewParent(forest, targetId, id, targetDescendants).ok) {
      const f = forest.byId.get(id);
      if (f === undefined) continue;
      out.push({ featureId: id, displayName: featureDisplayName(f) });
    }
  }
  return out;
}
