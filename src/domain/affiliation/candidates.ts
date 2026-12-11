// U28 — 親候補の絞り込み検証述語 (FR-48, 教訓 5.27 / 5.25 / 5.26 / 5.28).
//
// 所属変更「固有」の事前条件をここに分離実装する (結合フローの事前条件と混同しない
// ＝教訓 5.27)。許可候補一覧の算出 (UI ピッカー用) と、確定前の合法性再検証は、
// 同一の検証述語 {@link isLegalNewParent} を共有する (教訓 5.26 / 単一の真実源)。
//
// 述語の構成 (FR-48):
//   1. 共通の事前条件 (同一地物でない・対象時刻に存在する・有効である)。
//      結合フローと別実装として持ち、安易に共有しない (教訓 5.27 / 5.30)。
//   2. 循環参照防止: 候補は「対象地物自身」または「対象の下位領域すべて (U08 で
//      列挙、循環に耐える走査＝教訓 5.28)」に含まれてはならない。ただし対象の
//      上位領域は直轄化のため候補に含む (FR-48 の例外を実装で削らない＝教訓 5.25)。
//   3. 存在期間整合 (FR-48「存在期間において親領域＝下位領域の和を将来満たせる位置に
//      あること」) は、`forest` が対象時刻の切り口 (錨を引いてその時刻に存在する地物
//      だけを集めたもの) から組まれていることで満たす: 切り口に居る 2 件はその時刻に
//      両方とも存在する。地物の飾りの開始年／終了年 (`attributes.startYear / endYear`)
//      は読まない ―― 表示専用で、追加や分割が「いま見ている年」を書くだけの値なので、
//      別の年に分けた片どうしを所属変更できなかった (`docs/現状.md` の B135 と同じ
//      誤り。結合の precondition.ts と同じ直し)。
//
// 下位領域列挙・循環判定は U08 (forest) の循環安全走査を経由し再実装しない。

import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, withAggregateChildIds, type Feature } from '../feature';
import { buildForest, descendantIds, directChildIds, type Forest } from '../hierarchy/forest';
import { absentAggregates } from '../hierarchy/existence';
import type { FeatureId } from '../ids';

/** 機械可読な拒否種別 (受け入れ基準 3: テスト可能なフィールド)。 */
export const AFFILIATION_REJECT = {
  /** 候補が対象自身、または存在しない / 同一地物。 */
  SameFeature: 'same-feature',
  /** 候補が対象の下位領域 (孫含む) — 循環参照になる。 */
  Cycle: 'cycle',
  /** 対象が対象時刻に存在しない / 解決できない。 */
  TargetMissing: 'target-missing',
  /** 直接所属変更の対象種別が不正 (集約を直接張り替えようとした等)。 */
  TargetKind: 'target-kind',
  /**
   * 候補の種別が新上位領域になれない (点情報・線情報)。集約地物の面積は下位領域の和
   * (FR-35)、直轄領は「元形状 − 子の和」(FR-37) であり、面積 (元形状) を持たない点・線が
   * 子を持つと両方を原理的に満たせないため、親候補から種別で除外する。
   */
  ParentKind: 'parent-kind',
  /**
   * 候補が **分け残し（直轄領）**である（司令塔の決定 (8)。見分けるのは名前でなく
   * データの印 —— 所有者の裁定 2026-09-07）。直轄領は「元の形 − 子の和」
   * として生まれた末端なので、そこへさらに子を入れると FR-37 がもう 1 枚の直轄領を
   * 作り、「○○ 直轄領 直轄領」の鎖が伸びる（バグ狩り #11 で実測）。3 択の板から
   * その鎖を作れないよう、候補の段で外す。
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
 * 候補 `candidateId` が対象 `targetId` の合法な新上位領域か、を判定する単一述語
 * (教訓 5.26: 候補算出と確定前検証で共有)。`forest` は対象時刻の切り口 (その時刻に
 * 存在する地物だけ) から構築されたもの。そこに居る 2 件はその時刻に両方とも存在する
 * ので、存在期間の両立は別に判定しない (飾りの開始年／終了年は読まない)。
 *
 * 判定順 (FR-48):
 *   1. 同一地物 / 候補不在 → SameFeature。
 *   2. 候補が対象の下位領域 (循環安全に列挙) → Cycle。対象の上位領域は除外しない
 *      (直轄化のため候補に含む＝教訓 5.25)。
 *
 * 性能: 候補ごとに対象の子孫集合を再走査すると O(n) の DFS が候補数ぶん走り、
 * 一覧算出が O(n²) に退化する (受け入れ基準 6)。対象の子孫は候補に依らず不変なので、
 * 呼び出し側が一度だけ算出した子孫集合 (Set) を `targetDescendants` で渡せる。
 * 省略時は本関数が単発呼び出し用に内部で 1 回だけ算出する (単一述語＝教訓 5.26)。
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
  if (candidate === undefined) return illegal(AFFILIATION_REJECT.SameFeature);

  // 種別制限: 新上位領域は面積を持てる種別 (末端面=leaf / 集約=aggregate) に限る。
  // 点情報・線情報は面積 (元形状) を持たないため、子を持つと「親領域=下位領域の和」
  // (FR-35) を原理的に満たせず、FR-37 直轄領 (元形状−子の和) も生成できない。従来は
  // ここを素通りして FR-37 の形状解決 (resolveLeafShape) で throw に到達していた
  // (Codex fix 1)。候補算出と確定前検証の同一述語で拒否する (教訓 5.26)。
  if (candidate.kind === FEATURE_KIND.Point || candidate.kind === FEATURE_KIND.Line) {
    return illegal(AFFILIATION_REJECT.ParentKind);
  }

  // 循環参照防止: 候補が対象の子孫 (孫含む) に入っていれば循環になる。
  // descendantIds は visited 集合で再入を遮断するため、壊れた (循環) データでも
  // 有限に終わる (教訓 5.28)。対象の上位領域は子孫ではないので自然に候補に残る
  // (直轄化の例外を削らない＝教訓 5.25)。一覧算出からは事前計算済み集合を受け取り
  // O(1) 判定にする (上記性能注記); 渡されなければ単発算出する。
  const descendants =
    targetDescendants ?? new Set(descendantIds(forest, targetId));
  if (descendants.has(candidateId)) return illegal(AFFILIATION_REJECT.Cycle);

  // 分け残し（直轄領）は親にしない（司令塔の決定 (8)）。見分けるのは **データの印**
  // （{@link isDirectDomainLeaf}）で、**名前は見ない**（所有者の裁定 2026-09-07）。
  // 利用者が「○○ 直轄領」と名付けた普通の末端は親にでき、印のある分け残しは名前を
  // 変えても親にできない。印を立てるのは FR-37 で直轄領を生む 1 か所
  // （promotion/promote.ts の buildDirectDomainForLeaf）だけである。
  //
  // **順番は最後**である ―― 循環の違反は「構造として成り立たない」ので、
  // 分け残しによる除外より先に理由として出さないと、循環を試したのに「直轄領だから」と
  // 断られる（性質検査 seed=35003 が実際にそれを捕まえた）。
  if (isDirectDomainLeaf(candidate)) {
    return illegal(AFFILIATION_REJECT.DirectDomainParent);
  }

  return LEGAL;
}

// --- その年に存在しない集約地物を行き先にする（問 2 の段 Q2-11a） -------------------
//
// 記録はあるが下位領域が居なくて存在しない集約地物（`hierarchy/existence.ts` の `absentAggregates`）は、地図・一覧に
// 出ないが、行き先の候補には出す（所有者の答え 2026-12-11）。選んで確定すると下位領域を得るので、その年から存在する。
// 所属変更と合体（結合）が、下の 2 本を同じように使う。
//   - 候補の母集団（{@link destinationCandidateFeatures}）: 存在しない集約地物を全部足す。候補の木・一覧と、候補として
//     選べるかの判定（{@link isLegalNewParent}）の森に使う。
//   - 確定と押す前の予告が読む地物（{@link featuresWithDestination}）: 選んだ行き先と、その上の存在しない集約地物だけを
//     足す。提案（`proposal.ts`・`merge/proposal.ts`）は、渡した地物のうち下位領域の無い集約地物を「自動で消える」と数えて
//     記録を切る（`emptied-parents.ts` の `aggregatesEmptiedByMove`）。全部足すと、選んでいない存在しない集約地物の記録まで
//     切り、予告もそう言う。行き先だけを足すと、行き先の上の存在しない集約地物が森に居ないので、その上の存在する上位領域が
//     「下位領域を全て失う」と数えられ、対象の下に居る行き先（輪になる）も見逃す。
// どちらの森でも、行き先から上へたどる道は同じ（存在する地物の上位領域が、存在しない集約地物であることは無い。下位領域が
// 存在すれば、その集約地物も存在する）ので、{@link isLegalNewParent} の答えは一致する。

/**
 * 行き先の候補の母集団: その年に存在する地物 `existing` の後ろに、存在しない集約地物 `absent` を並べる（候補の一覧で、
 * 存在する地物が先に来る）。
 */
export function destinationCandidateFeatures(
  existing: readonly Feature[],
  absent: readonly Feature[],
): readonly Feature[] {
  return absent.length === 0 ? existing : [...existing, ...absent];
}

/**
 * 確定と押す前の予告が読む、その年の地物: 記録の断面 `recorded`（その年に効いている歴史の錨に載っている地物の全部。
 * `existing` はその一部）のうち、存在する地物 `existing` と、行き先 `destinationId`（下位領域を得る既にある地物。新しく
 * 作る上位領域なら、その置き場）と、そこから記録の所属を上へたどって当たる存在しない集約地物。行き先が存在する地物・
 * 最上位（undefined）なら、`existing` をそのまま返す（今までと同じ地物を渡す）。
 *
 * 提案は、渡した地物の森と子の並びの写し（`childIds`）が違う集約地物を全部書き直す（`proposal.ts` の
 * `syncAggregateChildIds`。並びの順まで比べる）。この確定で下位領域が変わらない集約地物を書き直させないために、
 * 2 つのことをする。
 *   - **並びは記録の断面の順のまま返す。** 足す集約地物を後ろへ回すと、その上の存在する上位領域の森の下位領域の順が
 *     記録の写しと変わり、形の変わらない歴史の錨がその上位領域に 1 本増える。
 *   - **行き先より上の存在しない集約地物は、写しを、返す地物の中に居る下位領域だけにして足す。** 選んでいない存在しない
 *     集約地物を写しに持ったまま渡すと、提案がそれを写しから落として記録へ書き、子の並びの食い違いになる。写しを先に森へ
 *     合わせておけば、提案は書き直さず、記録の写しは元のまま残る。
 * 行き先そのものは下位領域を得て書き直され、確定が全部の年の子の並びを実際の所属から揃え直すので、記録の写しのまま足す。
 */
export function featuresWithDestination(
  existing: readonly Feature[],
  recorded: readonly Feature[],
  destinationId: FeatureId | undefined,
): readonly Feature[] {
  if (destinationId === undefined) return existing;
  const absentById = new Map<FeatureId, Feature>(absentAggregates(recorded).map((f) => [f.id, f] as const));
  // 所属が輪になった壊れた記録でも止まるように、たどった地物を覚える（教訓 5.28）。
  const chain = new Set<Feature>();
  for (let id: FeatureId | undefined = destinationId; id !== undefined; ) {
    const feature = absentById.get(id);
    if (feature === undefined || chain.has(feature)) break;
    chain.add(feature);
    id = feature.parentId;
  }
  if (chain.size === 0) return existing;
  const kept = new Set<Feature>(existing);
  const features = recorded.filter((f) => kept.has(f) || chain.has(f));
  const forest = buildForest(features);
  return features.map((f) => {
    if (f.kind !== FEATURE_KIND.Aggregate || f.id === destinationId || !chain.has(f)) return f;
    const inForest = directChildIds(forest, f.id);
    const same = inForest.length === f.childIds.length && inForest.every((id, i) => id === f.childIds[i]);
    return same ? f : withAggregateChildIds(f, inForest);
  });
}

/** 許可候補一覧の 1 件: 候補 ID とその表示名 (UI ピッカー用)。 */
export interface ParentCandidate {
  readonly featureId: FeatureId;
  /** UI 表示名 (面情報の名称属性)。 */
  readonly displayName: string;
}

/**
 * 許可候補一覧の算出 (公開する主関数の一つ): `(現在状態, 対象, 対象時刻) → 合法な
 * 既存上位領域候補の ID と表示名のリスト`。循環防止で絞り込む。
 * UI が候補を隠していても確定前検証 ({@link isLegalNewParent}) が同一述語で再判定
 * するため、ショートカット・直接呼び出し経路から不正候補が入っても拒否される
 * (教訓 5.26)。
 *
 * 対象が集約地物の場合でも、本関数は「対象自身」を起点に候補を絞る。複数対象への
 * 一括適用 (集約の全下位領域展開) は proposal 側が担当するため、ここでは対象 1 件の
 * 候補集合を返す契約で固定する。
 */
export function allowedParentCandidates(
  forest: Forest,
  targetId: FeatureId,
): ParentCandidate[] {
  const out: ParentCandidate[] = [];
  // 対象の子孫集合は候補ループ中で不変なので一度だけ算出して O(1) 判定に使う。
  // これにより一覧算出が候補ごとの DFS 再走査による O(n²) に退化しない (受け入れ基準 6)。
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
