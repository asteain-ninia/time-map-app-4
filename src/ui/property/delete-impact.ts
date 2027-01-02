// 地物を削除したときの影響を、確認に出す文にする。件数は `describeDeletionImpact` が、
// 一緒に存在しなくなる集約地物は確定と同じ処理が求める（{@link DeletionCascade}）。
//
// `judgeDeletion` が「再編できない」と答えても削除は止めず、注意として出す。

import type { DeletionCascade, DeletionImpact, RemainingSide } from '../../domain/deletion/index';
import { DELETE_VERDICT, REMAINING_SIDE, deleteCautionMessage } from '../../domain/deletion/index';
import type { FeatureId } from '../../domain/ids';
import type { ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatTimePoint } from '../timeline/time-display';

import { rangesText } from './direct-domain-inputs-impact';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

/** 確認の内容（見出し・グループ・拒否の理由・ボタンの文言）。行のないグループは画面に表示しない。 */
export interface DeleteImpactView {
  readonly title: string;
  readonly groups: readonly ImpactGroup[];
  /** 実行できない理由（できるなら null）。 */
  readonly blockedReason: string | null;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly note: string;
}

/** 一覧が長くなりすぎて読めなくなるのを防ぐため、名前の一覧を「A・B ほか n 件」の形式にまとめる。 */
export function summarizeNames(
  names: readonly string[],
  head = 2,
  total = names.length,
  separator: string = PROPERTY_TEXT.nameSeparator,
): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, head);
  const rest = total - shown.length;
  return rest === 0
    ? shown.join(separator)
    : PROPERTY_STRINGS.impactNamesWithRest(shown.join(separator), rest);
}

/** 一部の年だけ存在しなくなる集約地物の行について、存在し続ける側ごとの並び順とその文言。 */
const PARTLY_REMOVED_SENTENCES: readonly (readonly [RemainingSide, (count: number, names: string) => string])[] = [
  [REMAINING_SIDE.Older, PROPERTY_STRINGS.impactPartlyRemovedOlderRemains],
  [REMAINING_SIDE.Newer, PROPERTY_STRINGS.impactPartlyRemovedNewerRemains],
  [REMAINING_SIDE.Both, PROPERTY_STRINGS.impactPartlyRemovedBothRemain],
];

/**
 * 「自動で消える地物」の行。どの年にも存在しなくなるものを先に、一部の年だけ存在しなくなるものを
 * 後に並べる。後のほうは、存在し続ける年が同じものを 1 行にまとめる。
 */
function cascadeLines(
  cascade: DeletionCascade,
  namesOf: (ids: readonly FeatureId[]) => readonly string[],
): readonly string[] {
  const { autoRemovedIds, droppedDirectDomains, partlyRemoved } = cascade;
  const lines: string[] = [];
  if (autoRemovedIds.length > 0) {
    lines.push(
      PROPERTY_STRINGS.impactAutoRemoved(
        autoRemovedIds.length,
        summarizeNames(namesOf(autoRemovedIds), 2, autoRemovedIds.length),
      ),
    );
  }
  for (const { featureId, years } of droppedDirectDomains) {
    lines.push(PROPERTY_STRINGS.impactAutoRemovedDomainRecords(namesOf([featureId])[0]!, rangesText(years)));
  }
  for (const [side, sentence] of PARTLY_REMOVED_SENTENCES) {
    const ids = partlyRemoved.filter((p) => p.remains === side).map((p) => p.featureId);
    if (ids.length > 0) lines.push(sentence(ids.length, summarizeNames(namesOf(ids), 2, ids.length)));
  }
  return lines.length === 0 ? [PROPERTY_STRINGS.impactAutoRemovedNone] : lines;
}

/**
 * 全部の年から削除する前の確認の中身を作る。
 *
 * - 一緒に消えるもの: この地物の歴史の錨と頂点。
 * - 参照されているところ: 下位領域。この地物の下にある年だけ、最上位へ移る。
 * - 自動で消える地物: 下位領域を全て失う集約地物。
 * - 気をつけること: `judgeDeletion` が「再編できない」と答えたとき。削除は止めない。
 */
export function buildDeleteImpactView(input: {
  readonly impact: DeletionImpact;
  /** 対象のほかに存在しなくなる集約地物。削除を構成できなかった記録では null。 */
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

  // この地物だけが使う頂点は、一緒に消える。共有している頂点は消えないので数えない。
  const vertexLines: readonly string[] = !impact.ownsShape
    ? [PROPERTY_STRINGS.impactVerticesAggregate]
    : impact.soleVertexCount === 0
      ? [PROPERTY_STRINGS.impactVerticesAllShared]
      : [PROPERTY_STRINGS.impactVerticesGone(impact.soleVertexCount)];

  // 画面に表示する名前は先頭の 2 件だけなので、その分だけ引く。全部引くと、その年に存在しない地物が
  // 多いときに、確認を開くのが遅くなる。「ほか n 件」は id の数から求める。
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

  // 確定の処理が組み立てられない記録では、何が一緒に消えるか分からないので、このグループを
  // 表示しない。削除は止めず、断りは確定のときに表示する。
  const auto: readonly string[] = cascade === null ? [] : cascadeLines(cascade, namesOf);

  // 注意として表示し、削除は止めない。止める場合は、`blockedReason` に理由を入れれば、ボタンが
  // 押せなくなり理由が表示される。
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
