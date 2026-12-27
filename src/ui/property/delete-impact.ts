// UI layer (U31 / 素性欄): **削除の影響を文にする**（設計書 §A.3 / 増分 7 の中身 6・7）。
//
// ドメインの {@link describeDeletionImpact} は件数と ID しか返さない（数を恒久文書へ
// 書き写さないのと同じ理由で、文はドメインに置かない）。この module がその数を
// **画面に出す文**へ写す 1 か所である。純粋なので検査で固定できる。
//
// 対象のほかに居なくなる集約地物は、確定と同じ命令の結果から数えたもの（{@link DeletionCascade}。
// `ui/delete-forecast.ts`）を受け取る。命令の構築が断った記録では数えられないので、その群を出さない。
//
// **数え上げと文を分ける理由**: 方針が「参照があれば断る」へ転んでも、変わるのは
// {@link DeleteImpactView.blockedReason} と実行ボタンの文言だけで、影響の一覧そのものは
// 同じである（設計書 §A.3 の「方針中立の UI 契約」）。
//
// **いまの裁定は (あ)（掃除して消す）** なので、`judgeDeletion` の判定は **実行を止めず**
// 「気をつけること」の行として出す。文も止めない側の言い方（`deleteCautionMessage`）を
// 使う ―― 押せるボタンの隣に「削除できません」が並ぶのは読めない（司令塔の決定 (7)）。

import type { DeletionCascade, DeletionImpact, RemainingSide } from '../../domain/deletion/index';
import { DELETE_VERDICT, REMAINING_SIDE, deleteCautionMessage } from '../../domain/deletion/index';
import type { FeatureId } from '../../domain/ids';
import type { ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatTimePoint } from '../timeline/time-display';

import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

/**
 * 影響ダイアログへ渡す一式（見出し・群・断りの理由・ボタンの文言）。
 *
 * **群は 5 つ**: 一緒に消えるもの／他から参照されているところ／自動で消える地物／
 * 気をつけること。行が 0 本の群は器が出さないので、当てはまらない見出しは画面に出ない。
 */
export interface DeleteImpactView {
  readonly title: string;
  readonly groups: readonly ImpactGroup[];
  /** 実行できない理由（できるなら null）。 */
  readonly blockedReason: string | null;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly note: string;
}

/** 名前の一覧を「A・B ほか n 件」に畳む（一覧が長すぎて読めなくならないように）。 */
export function summarizeNames(
  names: readonly string[],
  head = 2,
  total = names.length,
): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, head);
  const rest = total - shown.length;
  return rest === 0
    ? shown.join(PROPERTY_TEXT.nameSeparator)
    : PROPERTY_STRINGS.impactNamesWithRest(shown.join(PROPERTY_TEXT.nameSeparator), rest);
}

/** 一部の年だけ居なくなる集約地物の行を、居続ける年の側ごとに分けて出す順と、その文（B484）。 */
const PARTLY_REMOVED_SENTENCES: readonly (readonly [RemainingSide, (count: number, names: string) => string])[] = [
  [REMAINING_SIDE.Older, PROPERTY_STRINGS.impactPartlyRemovedOlderRemains],
  [REMAINING_SIDE.Newer, PROPERTY_STRINGS.impactPartlyRemovedNewerRemains],
  [REMAINING_SIDE.Both, PROPERTY_STRINGS.impactPartlyRemovedBothRemain],
];

/**
 * 「自動で消える地物」グループの行（どの年にも存在しなくなるもの、一部の年だけ存在しなくなるものの順）。一部の
 * 年だけ存在しなくなるものは、存在し続ける年が同じものを 1 行にまとめる。
 */
function cascadeLines(
  cascade: DeletionCascade,
  namesOf: (ids: readonly FeatureId[]) => readonly string[],
): readonly string[] {
  const { autoRemovedIds, partlyRemoved } = cascade;
  const lines: string[] = [];
  if (autoRemovedIds.length > 0) {
    lines.push(
      PROPERTY_STRINGS.impactAutoRemoved(
        autoRemovedIds.length,
        summarizeNames(namesOf(autoRemovedIds), 2, autoRemovedIds.length),
      ),
    );
  }
  for (const [side, sentence] of PARTLY_REMOVED_SENTENCES) {
    const ids = partlyRemoved.filter((p) => p.remains === side).map((p) => p.featureId);
    if (ids.length > 0) lines.push(sentence(ids.length, summarizeNames(namesOf(ids), 2, ids.length)));
  }
  return lines.length === 0 ? [PROPERTY_STRINGS.impactAutoRemovedNone] : lines;
}

/**
 * 「この地物を全部の年から消します」の影響ダイアログの中身を組み立てる。
 *
 * 群は設計書 §A.3 の文面どおり 3 つ ＋ 判定の 1 つ:
 *   1. 一緒に消えるもの（この地物の錨・頂点）
 *   2. 他から参照されているところ（下位領域が、対象の下位領域である年だけ最上位へ移る）
 *   3. 自動で消える地物（下位領域を全部失った集約。FR-41）
 *   4. 気をつけること（`judgeDeletion` が「再編不能」と言ったとき。**止めはしない**）
 */
export function buildDeleteImpactView(input: {
  readonly impact: DeletionImpact;
  /** 対象のほかに居なくなる集約地物。削除の命令を構築できなかった記録では null。 */
  readonly cascade: DeletionCascade | null;
  readonly targetName: string;
  readonly nameOf: (featureId: FeatureId) => string | null;
}): DeleteImpactView {
  const { impact, cascade, targetName, nameOf } = input;

  const anchorLine =
    impact.ownAnchorStarts.length === 0
      ? PROPERTY_STRINGS.impactNoOwnAnchors
      : PROPERTY_STRINGS.impactAnchors(
          impact.ownAnchorStarts.length,
          impact.ownAnchorStarts.map(formatTimePoint).join(' / '),
        );

  // 頂点は別のグループで表示する（司令塔の決定 (5)）。この地物だけが使っていた頂点は表からも消える
  // （B40）。共有している頂点は数えない（他の地物が使い続けるため消えない）。
  const vertexLines: readonly string[] = !impact.ownsShape
    ? [PROPERTY_STRINGS.impactVerticesAggregate]
    : impact.soleVertexCount === 0
      ? [PROPERTY_STRINGS.impactVerticesAllShared]
      : [PROPERTY_STRINGS.impactVerticesGone(impact.soleVertexCount)];

  // 画面に表示する名前は先頭 2 件だけなので、名前も先頭 2 件だけ取得する。すべて取得すると、その
  // 年に存在しない地物が多いときに確認ダイアログを開くのが遅くなる。「ほか n 件」は ID の数から
  // 計算する（summarizeNames の total）。
  const namesOf = (ids: readonly FeatureId[]): readonly string[] =>
    ids.slice(0, 2).map((id) => nameOf(id) || PROPERTY_STRINGS.unnamedFeature);
  const promotedNames = namesOf(impact.promotedChildIds);
  const promoted: readonly string[] =
    impact.promotedChildIds.length === 0
      ? []
      : [
          PROPERTY_STRINGS.impactPromoted(
            impact.promotedChildIds.length,
            summarizeNames(promotedNames, 2, impact.promotedChildIds.length),
          ),
        ];

  // 命令を構築できなかった記録では、何が一緒に存在しなくなるか分からないため、このグループは
  // 表示しない（「なし」とも表示しない）。実行は止めない。確定すると、従来どおり状態行に拒否の旨が
  // 表示される（B295）。
  const auto: readonly string[] = cascade === null ? [] : cascadeLines(cascade, namesOf);

  // **判定は「注意」として出す。実行は止めない**（裁定一覧 A の 2026-09-03 ＝ 方針 (あ)。
  // 設計書 §A.3）。`judgeDeletion` が言う「再編不能」は、掃除したあとの階層が U08 の
  // 不変条件に触れる、という **警告**である ―― (あ) は「掃除して消す」と決めており、
  // 消せなくする側は方針 (い) の振る舞いである。
  //
  // **器は止められる形のまま残してある**（`blockedReason`）。裁定が (い) へ転んだら、
  // ここで断りの文を返すだけで実行ボタンが灰色になって理由が
  // 脇に出る ―― 画面は作り直さない（§A.3 の「方針中立の UI 契約」）。
  const caution: readonly string[] =
    impact.verdict.kind === DELETE_VERDICT.Rejected
      ? [deleteCautionMessage(impact.verdict.reason)]
      : [];

  const groups: readonly ImpactGroup[] = [
    {
      testId: 'gone',
      heading: PROPERTY_STRINGS.impactHeadingGone,
      lines: [anchorLine],
    },
    {
      testId: 'vertices',
      heading: PROPERTY_STRINGS.impactHeadingVertices,
      lines: vertexLines,
    },
    {
      testId: 'referenced',
      heading: PROPERTY_STRINGS.impactHeadingReferenced,
      lines: promoted,
    },
    {
      testId: 'auto',
      heading: PROPERTY_STRINGS.impactHeadingAuto,
      lines: auto,
    },
    {
      testId: 'caution',
      heading: PROPERTY_STRINGS.impactHeadingCaution,
      lines: caution,
    },
  ];

  return {
    title: PROPERTY_STRINGS.impactTitle(targetName),
    groups,
    blockedReason: null,
    confirmLabel: PROPERTY_STRINGS.impactConfirm,
    cancelLabel: PROPERTY_STRINGS.impactCancel,
    note: PROPERTY_STRINGS.impactUndoNote,
  };
}
