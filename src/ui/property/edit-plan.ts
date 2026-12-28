// UI layer (U32 / property panel): 「この保存はどの年に、どう効くのか」を押す前に決める
// 純粋ロジック（設計書 §D.3 の表 / 実装計画 増分 2 の中身 2）。
//
// **本増分の中核は「編集時刻は常に現在時刻である」**（設計書 §D.3、裁定 §N-2 の (A)）。
// これまで素性の保存は「選んでいる錨の開始時刻」に効いていたので、画面の真ん中に
// 「1200年」と出ていても保存すると 0 年の錨が黙って書き換わった。**「1500 年から国名が
// 変わった」を記録する手段が画面に 1 つも無かった**（現状分析 C2(a)）。
//
// 危険は裏返しにある: 上書きのつもりが新しい錨を増やしてしまう。だから**確定の前に、
// どちらになるかを必ず文字で見せる**（§N-2 の (A) が条件にしている）。この module は
// その 3 状態を決めるだけで、描画も dispatch もしない（純粋なので node のテストで固定できる）。
//
// 月日つきの時点を見ていれば、その日の歴史の錨を作る・上書きする（要件定義書 §4.7 の原則 12）。
// **「年ちょうど」は粒度ではなく値で見る**: 1573年1月1日 は、年の始まりを指しているので、新しい
// 歴史の錨は「1573年」と書く（{@link editTimeOf}）。

import { resolveAt, type AnchorSeries } from '../../domain/anchor-series';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import { isYearAligned, timePointYear, type TimePoint } from '../../domain/time/time-point';

import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import { APPROX_BYTES_STRINGS, EDIT_PLAN_STRINGS } from './edit-plan-strings';
import type { AbsenceKind } from './existence-status';

/** 保存の行き先 3 状態（設計書 §D.3 の表）。典型的な分岐識別子（教訓 5.19）。 */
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
 * 新しい錨を 1 本作ったときに保存ファイルが増える量の見積り材料（設計書 §A.3 / §D.3 の
 * 「ファイルが約 306 KB 増えます」）。**錨 1 本はその履歴のスナップショットを丸ごと 1 部
 * 持つ**ので、集約地物の下位領域を 1 つ直しただけでも、その親が抱える下位ぜんぶの形が複製される。
 * 費用を知らずに記録を作れるのはよくない、という理由で画面に出す（脅しではない）。
 */
export interface AnchorSnapshotSize {
  /** その履歴の実効スナップショットが持つ地物の数。 */
  readonly featureCount: number;
  /** 同じスナップショットが持つ頂点の数。 */
  readonly vertexCount: number;
}

/**
 * 1 頂点・1 地物あたりの **圧縮前（manifest = JSON）** のバイト数の目安。実データ
 * （derle-world-full-2026-08-16.gimoza）を scripts/measure-anchor-growth.ts で
 * 実測して決めた係数で、**桁を合わせるための概算**である（正確な値を出すには実際に
 * ZIP を作るしかなく、押す前に見せる用途には重すぎる）。
 *
 * **どちら向きに外れるか**（2026-09-04 の実測）: 錨 689 本の「概算 ÷ 実測」は中央値
 * 1.10・最小 0.98・最大 1.54 で、**97.8 % の錨で概算が実測を上回る**（＝小さい錨では
 * 多めに出る）。判断材料になる大きな錨ではほぼ一致し、デーレ共和国の錨 1 本で 0.99、
 * 50 回編集の実増分に当てても 0.99 だった。利用者を脅かす方向へ大きく外れることはない。
 */
export const BYTES_PER_SNAPSHOT_VERTEX = 75;
export const BYTES_PER_SNAPSHOT_FEATURE = 728;

/**
 * 圧縮前のサイズから **実ファイル（.gimoza = ZIP）の増分** を見積もる比率。実測で「デーレ共和国の錨
 * 1 本 = 中身 270.0 KiB / 実ファイル 約 60.4 KiB」（0.224）、50 本分の実増分でも 0.224 だった。
 * スナップショットは直前の錨とほとんど同じ内容なので ZIP 圧縮がよく効く。**画面に出すのはこちら**
 * である。利用者が気にするのは保存ファイルの大きさであって、その中の JSON の大きさではない（設計書
 * §N-13 の書き直し）。
 */
export const COMPRESSED_SHARE_OF_SNAPSHOT = 0.224;

/** 錨 1 本ぶんの保存量の概算（バイト、**圧縮前**）。 */
export function estimateAnchorBytes(size: AnchorSnapshotSize): number {
  return (
    size.vertexCount * BYTES_PER_SNAPSHOT_VERTEX +
    size.featureCount * BYTES_PER_SNAPSHOT_FEATURE
  );
}

/** 錨 1 本ぶんで **保存ファイルが実際に増える量** の概算（バイト）。 */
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
  /**
   * その地物の編集が効く錨の系列（その地物の自分の系列。記録の置き場は下位領域も自分の系列だけ＝
   * 技術方針 §6.15）。解決できないときは null。
   */
  readonly series: AnchorSeries | null;
  /** 現在時刻にその地物が解決できるか（＝地図に出ているか）。 */
  readonly featurePresent: boolean;
  /**
   * 存在しない理由の大分類（`existence-status.ts` の `absenceKindOf`）。`ended` なら「この
   * 年にはまだありません」ではなく「この年にはもうありません」と表示する（終了させた直後に「まだ」と
   * 表示されていたため。設計適合 指摘 5 / バグ狩り 2-3）。`unrecorded`（歴史の錨はあるのに存在しない）なら、
   * 終了年が記録されていないため「終わっています」とせず「この年には存在しません」と表示する。省略時は
   * `not-yet`。
   */
  readonly featureAbsence?: AbsenceKind;
  readonly calendar: Calendar;
  /** 新しい錨を作るときに増える量の材料。無ければ概算を出さない（数字を捏造しない）。 */
  readonly snapshotSize?: AnchorSnapshotSize | null;
  /** 「閲覧のみ」か。真なら `badgeNote` は、編集の行き先ではなく、表示している歴史の錨を言う（B776）。 */
  readonly viewOnly?: boolean;
}

export interface EditPlan {
  readonly kind: EditPlanKind;
  /** 保存ボタンを押せるか。 */
  readonly savable: boolean;
  /**
   * 保存に渡す編集時刻（{@link editTimeOf}）。押せないときは null なので、呼び出し側は
   * 「時刻が無いなら dispatch しない」を型で守れる（教訓 5.18）。
   */
  readonly editTime: TimePoint | null;
  /** バッジの左（いまの時刻の見出し）。 */
  readonly badgeTime: string;
  /** バッジの右（何が起きるか）。 */
  readonly badgeNote: string;
  /** 保存ボタンの文言。**押す前に行き先が読める**（§N-2 の (A) の条件）。 */
  readonly saveLabel: string;
  /** 押せない理由（押せるときは null）。状態行ではなく**脇に常時**出す。 */
  readonly reason: string | null;
  /**
   * 新しい錨で **保存ファイルが増える量** の概算（新設のときだけ・材料があるときだけ）。
   * 圧縮前の JSON の量ではない（設計書 §N-13）。
   */
  readonly estimatedBytes: number | null;
}

/**
 * いま見ている時点の編集を記録する時刻。年ちょうどなら年だけで書き、月日があればその時点のまま渡す。
 * 記録を作る入口（右の欄の保存・一覧のその場編集・Ctrl+K・種別の一括設定）は全部これを通す。
 */
export function editTimeOf(current: TimePoint): TimePoint {
  return isYearAligned(current) ? timePointYear(current.year) : current;
}

/** その系列に「開始がちょうど at」の錨があるか。比較は U02 の単一経路を使う。 */
export function hasAnchorStartingAt(
  series: AnchorSeries | null,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  if (series === null) return false;
  // **二分探索で探す**（2026-09-07、増分 6 の実測）。系列の開始時刻は厳密に増加する
  // （U09 の不変条件 INV-1）ので、端から舐める必要はない。
  //
  // ここは **時刻が動くたびに** 走る（編集時刻バッジの行き先を決める）。5 万錨の
  // 地物を選んだまま 1 年送ると、`compare` が 5 万回 ―― しかも 1 回ごとに U02 の
  // 正規化を 2 度通る ―― 走り、1 コマが 3ms → 30ms になっていた。増分 6 でレールの
  // 読み取り行にも同じバッジを出したので、**同じ走査が 2 か所**になっている。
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

/** 画面に出す言葉（1 か所に集める、NFR 5.7 / 教訓 5.29）。表は `edit-plan-strings.ts`。 */
export { EDIT_PLAN_STRINGS };

/** 保存の「効く範囲」の表示（A1）。純粋なので単体で固定できる。 */
export interface SaveEffect {
  /** 保存ボタンの文言（引き継ぎがあるときは行き先を添える）。 */
  readonly saveLabel: string;
  /**
   * ボタンの上に出す 1 行。**「この姿がいつまで続くか」が具体的な年で示せるときだけ**表示する。
   * 押せないときや、この先ずっと続くときは null（何も表示しない）。
   */
  readonly effectRange: string | null;
}

/**
 * 保存の行き先に「引き継ぎの範囲」を重ねる（A1。設計書 §D.3 の「危険と打ち消し方」）。
 *
 * `carriedYears` は **この保存が書き換える後ろの錨の年**、`nextDivergingYear` は
 * **引き継ぎが済んだあと、その姿でなくなる最初の年**（無ければ null）。どちらも
 * ドメインの `carryForwardTargets` / `nextDivergingEntry` から来る（画面が独自に
 * 数え直さない、教訓 5.29）。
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

/** 保存の行き先を決める（設計書 §D.3 の表そのもの）。 */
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

  // (2) 現在時刻ちょうどに錨がある ⇒ 上書き。applyPastEdit は開始の一致で錨を引き当てるので、
  // 「1200年7月」と「1200年7月1日」のように書き方だけが違っても、同じ錨に当たる。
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

  // (3) 錨が無い ⇒ その時点に 1 本作る。増える量の概算を添える（§A.3 の「費用」）。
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
