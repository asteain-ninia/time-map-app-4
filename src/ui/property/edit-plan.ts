// 保存がどの年にどう効くかを、押す前に決める。保存は、いつも見ている歴上点に効く。上書きのつもりで
// 歴史の錨を増やすことがあるので、どちらになるかを必ず文で見せる。
//
// 月日のある時点を見ていれば、その日の歴史の錨を作るか上書きする。「年ちょうど」は、書き方でなく
// 値で決める。1573年1月1日 は年の始まりなので、「1573年」と書く（{@link editTimeOf}）。

import { resolveAt, type AnchorSeries } from '../../domain/anchor-series';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import { isYearAligned, timePointYear, type TimePoint } from '../../domain/time/time-point';

import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import { APPROX_BYTES_STRINGS, EDIT_PLAN_STRINGS } from './edit-plan-strings';
import type { AbsenceKind } from './existence-status';

/** 保存がどう効くか。 */
export const EDIT_PLAN_KIND = {
  /** 現在時刻ちょうどに錨がある ⇒ その錨のスナップショットを差し替える。 */
  Overwrite: 'overwrite',
  /** 錨は無いが、その時刻に地物は存在する ⇒ 新しい錨が 1 本増える。 */
  NewAnchor: 'newAnchor',
  /** その時刻に地物が存在しない ⇒ 保存できない。 */
  FeatureAbsent: 'featureAbsent',
} as const;

export type EditPlanKind = (typeof EDIT_PLAN_KIND)[keyof typeof EDIT_PLAN_KIND];

/**
 * 歴史の錨を 1 本作ったときに増える量を見積もる材料。歴史の錨は、その時点の写しを丸ごと
 * 1 部持つ。
 */
export interface AnchorSnapshotSize {
  /** その履歴の実効スナップショットが持つ地物の数。 */
  readonly featureCount: number;
  /** 同じスナップショットが持つ頂点の数。 */
  readonly vertexCount: number;
}

/**
 * 1 頂点・1 地物あたりの、圧縮前のバイト数の目安。実データを
 * `scripts/measure-anchor-growth.ts` で測って決めた。正確な値は ZIP を作らないと出ないので、
 * 概算で済ませる。大きい歴史の錨ではほぼ一致し、小さいものでは多めに出る。
 */
export const BYTES_PER_SNAPSHOT_VERTEX = 75;
export const BYTES_PER_SNAPSHOT_FEATURE = 728;

/**
 * 圧縮前の大きさから、ファイルが増える量を見積もる比率（実データの測定値）。利用者が見るのは
 * ファイルの大きさなので、画面には圧縮後の量を出す。
 */
export const COMPRESSED_SHARE_OF_SNAPSHOT = 0.224;

/** 歴史の錨 1 本の、圧縮前のバイト数の概算。 */
export function estimateAnchorBytes(size: AnchorSnapshotSize): number {
  return (
    size.vertexCount * BYTES_PER_SNAPSHOT_VERTEX +
    size.featureCount * BYTES_PER_SNAPSHOT_FEATURE
  );
}

/** 歴史の錨 1 本で、ファイルが増えるバイト数の概算。 */
export function estimateAnchorFileBytes(size: AnchorSnapshotSize): number {
  return Math.round(estimateAnchorBytes(size) * COMPRESSED_SHARE_OF_SNAPSHOT);
}

/** 概算バイト数を「約 306 KB」の形にする。1 KB 未満は言い切る。 */
export function formatApproximateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return APPROX_BYTES_STRINGS.unknown;
  if (bytes < 1024) return APPROX_BYTES_STRINGS.underOneKb;
  if (bytes < 1024 * 1024) return APPROX_BYTES_STRINGS.kb(Math.round(bytes / 1024).toLocaleString('ja-JP'));
  return APPROX_BYTES_STRINGS.mb((bytes / (1024 * 1024)).toFixed(1));
}

export interface EditPlanInput {
  /** いま地図が描いている時刻（＝これから編集時刻になるもの）。 */
  readonly currentTime: TimePoint;
  /** その地物の系列。無ければ null。 */
  readonly series: AnchorSeries | null;
  /** 現在時刻にその地物が解決できるか（＝地図に出ているか）。 */
  readonly featurePresent: boolean;
  /**
   * 存在しない理由。`ended` なら「もうありません」、`unrecorded`（歴史の錨はあるのに
   * 存在しない）なら「存在しません」と言う。省略すると `not-yet`（「まだありません」）。
   */
  readonly featureAbsence?: AbsenceKind;
  readonly calendar: Calendar;
  /** 新しい錨を作るときに増える量の材料。無ければ概算を出さない（数字を捏造しない）。 */
  readonly snapshotSize?: AnchorSnapshotSize | null;
  /** 「閲覧のみ」か。真なら `badgeNote` は、保存する所ではなく、表示している歴史の錨を言う。 */
  readonly viewOnly?: boolean;
}

export interface EditPlan {
  readonly kind: EditPlanKind;
  /** 保存ボタンを押せるか。 */
  readonly savable: boolean;
  /** 保存する時点（{@link editTimeOf}）。保存できないときは null。 */
  readonly editTime: TimePoint | null;
  /** バッジの左（いまの時刻の見出し）。 */
  readonly badgeTime: string;
  /** バッジの右（何が起きるか）。 */
  readonly badgeNote: string;
  /** 保存ボタンの文。どの年にどう効くかを含む。 */
  readonly saveLabel: string;
  /** 保存できない理由。できるなら null。ボタンの脇にいつも出す。 */
  readonly reason: string | null;
  /** 歴史の錨を作るときに、ファイルが増える量の概算。圧縮前の量ではない。 */
  readonly estimatedBytes: number | null;
}

/**
 * 見ている歴上点を、記録に書く時点にする。年ちょうどなら年だけ、月日があればそのまま。
 * 記録を作る操作（右サイドバーの保存・一覧での編集・Ctrl+K・種別の一括設定）は、全部これを通す。
 */
export function editTimeOf(current: TimePoint): TimePoint {
  return isYearAligned(current) ? timePointYear(current.year) : current;
}

/** `at` ちょうどに始まる歴史の錨があるか。 */
export function hasAnchorStartingAt(
  series: AnchorSeries | null,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  if (series === null) return false;
  // 開始は必ず昇順なので、二分探索で探す。年が動くたびに呼ばれ、5 万本あると線形の探索は重い。
  const entries = series.entries;
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = entries[mid];
    if (entry === undefined) return false;
    const order = compare(entry.start, at, calendar);
    if (order === 0) return true;
    if (order < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

export { EDIT_PLAN_STRINGS };

/** 保存の効く範囲の表示。 */
export interface SaveEffect {
  /** 保存ボタンの文言（引き継ぎがあるときは行き先を添える）。 */
  readonly saveLabel: string;
  /** 保存した姿がいつまで続くか。年で言えないときは null。 */
  readonly effectRange: string | null;
}

/**
 * 保存の文に、より新しい歴史の錨へどこまで値が入るかを加える。`carriedYears` は書き換わる歴史の
 * 錨の年、`nextDivergingYear` はその姿でなくなる最初の年（無ければ null）。どちらもドメインの
 * `carryForwardTargets` と `nextDivergingEntry` で求める。
 */
export function saveEffectOf(
  plan: EditPlan,
  carriedYears: readonly string[],
  nextDivergingYear: string | null,
): SaveEffect {
  if (!plan.savable) return { saveLabel: plan.saveLabel, effectRange: null };
  return {
    saveLabel: `${plan.saveLabel}${EDIT_PLAN_STRINGS.carryForwardSuffix(carriedYears)}`,
    effectRange:
      nextDivergingYear === null
        ? null
        : EDIT_PLAN_STRINGS.effectRangeUntil(nextDivergingYear),
  };
}

/** 「閲覧のみ」のときのバッジの右。その時点に効いている歴史の錨の開始年を言う。 */
function viewingNote(series: AnchorSeries | null, at: TimePoint, calendar: Calendar): string {
  const shown = series === null ? null : resolveAt(series, at, calendar);
  return EDIT_PLAN_STRINGS.noteViewing(
    shown?.kind === 'present' ? formatTimePoint(editTimeOf(shown.entry.start)) : null,
  );
}

/** 保存がどう効くかを決める。 */
export function decideEditPlan(input: EditPlanInput): EditPlan {
  const { currentTime, series, featurePresent, calendar } = input;
  const absence: AbsenceKind = input.featureAbsence ?? 'not-yet';
  const editTime = editTimeOf(currentTime);
  const timeLabel = formatTimePoint(editTime);

  // (1) その時刻に地物がいない。
  if (!featurePresent) {
    const thisTime = formatThisTime(currentTime);
    return {
      kind: EDIT_PLAN_KIND.FeatureAbsent,
      savable: false,
      editTime: null,
      badgeTime: timeLabel,
      badgeNote:
        absence === 'ended'
          ? EDIT_PLAN_STRINGS.noteFeatureEnded(thisTime)
          : absence === 'unrecorded'
            ? EDIT_PLAN_STRINGS.noteFeatureNotExisting(thisTime)
            : EDIT_PLAN_STRINGS.noteFeatureAbsent(thisTime),
      saveLabel: EDIT_PLAN_STRINGS.saveLabelPlain,
      reason:
        absence === 'ended'
          ? EDIT_PLAN_STRINGS.reasonFeatureEnded(timeLabel)
          : absence === 'unrecorded'
            ? EDIT_PLAN_STRINGS.reasonFeatureNotExisting(timeLabel)
            : EDIT_PLAN_STRINGS.reasonFeatureAbsent(timeLabel),
      estimatedBytes: null,
    };
  }

  const viewing = input.viewOnly === true ? viewingNote(series, currentTime, calendar) : null;

  // 見ている時点に歴史の錨があれば、上書きする。「1200年7月」と「1200年7月1日」のように書き方が
  // 違っても、同じ時点とみなす。
  if (hasAnchorStartingAt(series, currentTime, calendar)) {
    return {
      kind: EDIT_PLAN_KIND.Overwrite,
      savable: true,
      editTime,
      badgeTime: timeLabel,
      badgeNote: viewing ?? EDIT_PLAN_STRINGS.noteOverwrite(timeLabel),
      saveLabel: EDIT_PLAN_STRINGS.saveLabelOverwrite(timeLabel),
      reason: null,
      estimatedBytes: null,
    };
  }

  // 無ければ、その時点に 1 本作る。増える量の概算を添える。
  const size = input.snapshotSize ?? null;
  const estimatedBytes = size === null ? null : estimateAnchorFileBytes(size);
  return {
    kind: EDIT_PLAN_KIND.NewAnchor,
    savable: true,
    editTime,
    badgeTime: timeLabel,
    badgeNote:
      viewing ??
      (estimatedBytes === null
        ? EDIT_PLAN_STRINGS.noteNewAnchor
        : EDIT_PLAN_STRINGS.noteNewAnchorWithCost(formatApproximateBytes(estimatedBytes))),
    saveLabel: EDIT_PLAN_STRINGS.saveLabelNewAnchor(timeLabel),
    reason: null,
    estimatedBytes,
  };
}
