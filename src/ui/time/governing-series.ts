// UI layer (U21/U32 共有): 「その地物の歴史はどの系列に書かれているか」を 1 か所で解く
// （設計書 §C.6「集約地物の下位領域の錨」/ 裁定 §N-15）。
//
// **2 つの画面が同じ問いを持つ**ので 1 本に出した（教訓 5.44: 共通ロジックの写しを残さない）。
//   - 素性欄の錨表（増分 2。`SidebarContent` が `AnchorSeriesLookup` として配線する）。
//   - 時刻レールの錨レーン（増分 6。選択中の 1 地物の錨だけを描く）。
// 写しを 2 枚持つと、集約地物の下位領域（実データで 86 件）の扱いが画面ごとに割れる ―― 錨表には
// 出るのにレーンには出ない、という食い違いが**同じ画面の中で**起きる。
//
// 判定は **ドメインと同じ関数** を呼ぶ（`findHistoryContaining`）。属性の編集
// （`applyEditProposal`）はその時刻に自分を含む履歴＝親の系列へ書くので、画面がそこを
// 見なければ「上書きなのか新設なのか」を正しく言えない（教訓 5.46）。

import { resolveAt, type AnchorSeries } from '../../domain/anchor-series';
import { findHistoryContaining } from '../../domain/editing/apply-proposal';
import { featureDisplayName } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import type { GoverningAnchorSeries } from '../property/contracts';

/**
 * その地物の編集が実際に書き込まれる系列を引く。自分の履歴があればそれ、無ければ
 * **その時刻に自分を含む親（集約地物）の系列**。
 *
 * **その時刻にどの系列にも載っていないとき**（B26: 年を動かして、選んだまま存在しない年を
 * 見ている）は、自分を載せている錨を持つ系列のうち **その時刻より前でいちばん近い錨**の系列を
 * 返す（前に無ければ、後でいちばん近い錨の系列）。自分の系列を持たない集約地物の下位領域でも、
 * 素性欄と時刻レールが「何年から始まる／何年で終わった」を言えるようにするため。旧版は null を
 * 返し、素性欄が「選択された地物が見つかりません。」と言っていた。どの錨にも載っていなければ null。
 *
 * `unknownOwnerName` は「持ち主の名前が実効スナップショットから引けなかったとき」に
 * 出す文字である。**文言は呼び出し側が持つ**（画面の言葉の置き場は `strings.ts` 側の
 * 1 か所で、ここはロジックだけを持つ）。
 */
export function resolveGoverningSeries(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  unknownOwnerName: string,
): GoverningAnchorSeries | null {
  const found = findHistoryContaining(root, featureId, at, calendar);
  if (found === undefined) return nearestCarryingSeries(root, featureId, at, calendar, unknownOwnerName);
  const owner = found.history;
  const resolved = resolveAt(owner.series, at, calendar);
  const effectiveSize =
    resolved.kind === 'present'
      ? {
          featureCount: resolved.entry.anchor.snapshot.features.length,
          vertexCount: resolved.entry.anchor.snapshot.vertices.byId.size,
        }
      : null;
  if (owner.featureId === featureId) {
    return {
      series: owner.series,
      ownerFeatureId: featureId,
      ownerName: null,
      effectiveSize,
    };
  }
  // 借り物（親の系列）。持ち主の名前はその時刻の実効スナップショットから引く。
  const ownerFeature =
    resolved.kind === 'present'
      ? resolved.entry.anchor.snapshot.features.find((f) => f.id === owner.featureId)
      : undefined;
  return {
    series: owner.series,
    ownerFeatureId: owner.featureId,
    ownerName:
      ownerFeature === undefined ? unknownOwnerName : featureDisplayName(ownerFeature),
    effectiveSize,
  };
}

/**
 * その時刻に効いていないが、どこかの錨に `featureId` を載せている系列（{@link resolveGoverningSeries}
 * の注記）。持ち主の名前は、選んだ錨のスナップショットから引く（その時刻には持ち主も居ない
 * ことがある）。
 */
function nearestCarryingSeries(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  unknownOwnerName: string,
): GoverningAnchorSeries | null {
  interface Candidate {
    readonly series: AnchorSeries;
    readonly ownerFeatureId: FeatureId;
    readonly start: TimePoint;
    readonly ownerName: string | null;
  }
  let before: Candidate | null = null;
  let after: Candidate | null = null;
  for (const history of root.histories) {
    for (const entry of history.series.entries) {
      const features = entry.anchor.snapshot.features;
      if (!features.some((f) => f.id === featureId)) continue;
      const own = history.featureId === featureId;
      const ownerFeature = own ? undefined : features.find((f) => f.id === history.featureId);
      const candidate: Candidate = {
        series: history.series,
        ownerFeatureId: history.featureId,
        start: entry.start,
        ownerName: own
          ? null
          : ownerFeature === undefined
            ? unknownOwnerName
            : featureDisplayName(ownerFeature),
      };
      if (compare(entry.start, at, calendar) <= 0) {
        if (before === null || compare(before.start, entry.start, calendar) < 0) before = candidate;
      } else if (after === null || compare(entry.start, after.start, calendar) < 0) {
        after = candidate;
      }
    }
  }
  const chosen = before ?? after;
  if (chosen === null) return null;
  return {
    series: chosen.series,
    ownerFeatureId: chosen.ownerFeatureId,
    ownerName: chosen.ownerName,
    // その時刻には載っていないので、新しい錨の規模は言えない。
    effectiveSize: null,
  };
}
