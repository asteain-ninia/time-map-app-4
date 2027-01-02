import type { TimeInterval } from '../../domain/affiliation/series-intervals';
// 右サイドバーが、記録の読み取りと編集の確定に使う型。実装は呼び出し元が渡し、テストでは偽の実装を
// 渡す。

import type { AnchorSeries, RejectReason } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { PointAppearance } from '../../domain/point-appearance';
import type { ExistenceIndex } from '../../domain/hierarchy/existence';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

import type { DraftFollowUp } from './draft-status';
import type { CascadedImpact } from './end-here-impact';
import type { AnchorDeleteOutcome } from './existence-status';

/** id から地物を引く。もう無い id なら `null`。 */
export interface FeatureLookup {
  featureAt(featureId: FeatureId): Feature | null;
  /**
   * 別の時点の姿を引く。［元の場所に戻る］で戻る時点に地物が存在するかを、先に調べるのに使う。
   * 省略すると、同じ時点で存在しなくなった場合だけを調べる。
   */
  featureAtTime?(featureId: FeatureId, time: TimePoint): Feature | null;
}

/** 地物の歴史の錨の系列を取得する。無ければ `null`。右サイドバーは並べ直さずに表示する。 */
export interface AnchorSeriesLookup {
  anchorSeriesOf(featureId: FeatureId): AnchorSeries | null;
  /**
   * その地物の系列（{@link anchorSeriesOf} と同じもの）と、`at` に効いている歴史の錨の大きさ。
   * 大きさは、保存で増えるファイルの量を見積もるのに使う。省略すると、増える量を表示しない。
   */
  governingSeriesOf?(featureId: FeatureId, at: TimePoint): GoverningAnchorSeries | null;
  /**
   * 地物が存在する期間の索引（`domain/hierarchy/existence.ts`）。地図や一覧と同じ読み取りで、
   * 「○年で終わっています」などの文と存続期間の行に使う。歴史の錨の並びから決めてはいけない。
   * 下位領域が 1 つも無い年の集約地物は、歴史の錨があっても存在しない。
   */
  existenceIndex(): ExistenceIndex;
}

/** 歴史の錨を作成（入力の保存を含む）できたときだけ、右サイドバーへ 1 度渡す選択通知。 */
export interface CreatedAnchorSelection {
  readonly featureId: FeatureId;
  readonly anchorId: AnchorId;
  readonly at: TimePoint;
  readonly projectLoadNonce: number;
}

export interface GoverningAnchorSeries {
  /** 編集が書き込まれる系列（その地物の自分の系列）。 */
  readonly series: AnchorSeries;
  /** `at` に効いている写しの地物の数と頂点の数。歴史の錨を 1 本作ると、これが丸ごと増える。 */
  readonly effectiveSize: { readonly featureCount: number; readonly vertexCount: number } | null;
}

/**
 * 編集の確定へ渡す。拒否するときは `EditRefusedError`（`edit-refusal.ts`）を投げる。それ以外の
 * 例外は内部エラーのメッセージとして扱われる。
 */
export interface EditDispatch {
  dispatchEdit(intent: PropertyEditIntent): void;
}

/**
 * 存続期間の編集を確定へ渡す。{@link EditDispatch} は、ある時点の状態を書き換えるだけで、開始と
 * 終了は変えない。
 */
export interface AnchorIntervalEditDispatch {
  /** 1 回で確定する操作（確認の後の歴史の錨の削除・「この年で終了する」）。 */
  dispatchAnchorInterval(intent: ImmediateIntervalIntent, handlers: IntervalCommitHandlers): void;
  /** ［保存］。操作を順に適用し、1 回分の取り消しとしてまとめる。どれか 1 つでも拒否されれば全体を拒否する。 */
  dispatchPropertySave(steps: readonly PropertySaveStep[], handlers: IntervalCommitHandlers): void;
  /**
   * 歴史の錨を削除する前の確認の内容を、確定と同じ処理を試して求める。ボタンを押したときに 1 度だけ
   * 呼ぶ。`deletedStart` は削除する歴史の錨の開始年。
   */
  describeAnchorDelete?(intent: AnchorIntervalEditIntent, deletedStart: TimePoint): AnchorDeleteDescription;
  /**
   * ［保存］で、存在する期間がどう変わるか。確定と同じ組み立てを試して求める。断られるときと、
   * 変わらないときは null。
   */
  describeIntervalChange?(
    intents: readonly IntervalBoundaryIntent[],
  ): { readonly before: TimeInterval; readonly after: TimeInterval; readonly series: AnchorSeries } | null;
}

/**
 * 存続期間の編集の結果を受け取る。確認・長い計算・重なりの解決で待つことがあるので、戻り値や
 * 例外では返さない。取りやめたときと、待つ間に記録や年が変わったときは、どれも呼ばない。呼び出し
 * 元は入力を残す。
 */
export type IntervalCommitHandlers = DraftFollowUp & {
  /** 断った。何も記録していない。`message` は理由の文。 */
  readonly onRefused: (message: string) => void;
};

export interface AnchorDeleteDescription {
  /** 元に戻す・やり直すで影響が古くなったとき、理由を知らせて偽を返す。 */
  readonly approvalStillCurrent?: () => boolean;
  readonly cascaded: readonly CascadedImpact[];
  readonly outcome: AnchorDeleteOutcome | null;
  /** 消す歴史の錨に、利用者が書いた変化の文（`removed-anchor-changes.ts`）。無ければ省く。 */
  readonly removedAnchorChanges?: string;
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前や色の文。 */
  readonly directDomainLines?: readonly string[];
  /** 削除で最上位になる下位領域の文。 */
  readonly promotedLines?: readonly string[];
  /**
   * 確定で必ず断られるなら、その理由の文（`anchorDeleteRefusalMessage`）。確認を開かずに、この文を
   * 表示する。ほかの理由は確定のときに表示する。
   */
  readonly refusal?: string;
}

export const ANCHOR_INTERVAL_OP = {
  ChangeStart: 'changeStart',
  SetEnd: 'setEnd',
  Delete: 'delete',
  /**
   * 「この年で終了する」。その年に効いている歴史の錨の終了年を、その年にする。記録は`SetEnd` と
   * 同じで、違うのは、その歴史の錨の開始年ちょうどの年だけ（`endHereAt`）。確認と確定後の文が
   * 違うので、別の操作にする。
   */
  EndHere: 'endHere',
} as const;

/**
 * 終わりを外すか延ばすとき、延ばした期間の所属をどちらにするか。`original` は元の所属のまま、
 * `later` はより新しい記録の所属にする。
 */
export const RESTORE_PARENT_CHOICE = {
  Original: 'original',
  Later: 'later',
} as const;
export type RestoreParentChoice =
  (typeof RESTORE_PARENT_CHOICE)[keyof typeof RESTORE_PARENT_CHOICE];

/** 存続期間の編集 1 つ分（地物・歴史の錨・操作）。 */
export type AnchorIntervalEditIntent =
  | {
      readonly featureId: FeatureId;
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.ChangeStart;
      readonly newStart: TimePoint;
    }
  | {
      readonly featureId: FeatureId;
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.SetEnd;
      readonly newEnd: TimePoint | null;
      /**
       * 下位領域も同じ年に終わらせるか。省略すると、現在の終わりと同じ。`newEnd` が `null` なら
       * 使わない。
       */
      readonly endsWithChildren?: boolean;
      /**
       * 終わりを外すか延ばす前の確認に、もう答えたか。無ければ、確認することがあるときに確認を
       * 出して止まる。確認するのは、戻らない上位領域・下位領域、戻る直轄領、より新しい記録との
       * 所属の違い。
       */
      readonly approvedUnend?: boolean;
      /** 延ばした期間の所属の選び方。省略すると元の所属のまま。 */
      readonly restoreParentChoice?: RestoreParentChoice;
    }
  | {
      readonly featureId: FeatureId;
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.Delete;
    }
  | {
      readonly featureId: FeatureId;
      /** その年に効いている錨。 */
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.EndHere;
      /** 終わる年。 */
      readonly at: TimePoint;
      /** 下位領域も同じ年に終わらせるか。省くと今の終わりと同じ。 */
      readonly endsWithChildren?: boolean;
    };

/** ［保存］で確定する、開始・終了の変更。 */
export type IntervalBoundaryIntent = Extract<
  AnchorIntervalEditIntent,
  { readonly op: typeof ANCHOR_INTERVAL_OP.ChangeStart | typeof ANCHOR_INTERVAL_OP.SetEnd }
>;
/** 1 回で確定する操作。 */
export type ImmediateIntervalIntent = Exclude<AnchorIntervalEditIntent, IntervalBoundaryIntent>;

/** ［保存］の 1 回で当てる操作の 1 つ（存続期間か、名前・見た目などか）。 */
export type PropertySaveStep = IntervalBoundaryIntent | PropertyEditIntent;

/**
 * 存続期間の編集を断る理由。ドメインの理由に、値が変わっていないことなどを加える。ドメインの
 * `setEnd` と `changeStart` は、同じ値を置き直しても成功を返す。
 */
export type IntervalRejectReason =
  | RejectReason
  | { readonly code: 'noChange' | 'endHereNoSurvivingPeriod' }
  /**
   * 歴史の錨を削除しても、記録が元と同じになる。末端地物が下位領域を得た年の歴史の錨は、
   * 削除しても、集約地物として同じ年に再び作られる。空の取り消しを作らないように断る。`at` は
   * 削除しようとした歴史の錨の開始年。
   */
  | { readonly code: 'deleteChangesNothing'; readonly at: TimePoint }
  /** 開始の入力は変わったが、後始末をすると記録が元と同じになる。 */
  | { readonly code: 'startLeavesRecordsUnchanged' }
  /**
   * 終了年の入力は変わったが、`nextStart` に始まる次の歴史の錨まで続くままなので、存在する期間は
   * 変わらない。
   */
  | { readonly code: 'endLeavesPeriodUnchanged'; readonly nextStart: TimePoint }
  /** 新しい存続期間では、名前などを一緒に保存する年に地物が存在しない。 */
  | { readonly code: 'absentAtSaveTime'; readonly at: TimePoint }
  /** 名前などを書く歴史の錨と、存続期間を直す歴史の錨（`anchorStart` に始まる）が別。 */
  | { readonly code: 'intervalOfOtherAnchor'; readonly savedAt: TimePoint; readonly anchorStart: TimePoint }
  /** 開始年を、名前などを書く年より新しい年へ移動する。その年には 1 つ古い歴史の錨が効くようになる。 */
  | { readonly code: 'startPassesSaveTime'; readonly at: TimePoint };

/**
 * 右サイドバーの保存 1 回分（地物・時点・新しい値）。時点は、常に表示中の歴上点。同じ時点に
 * 歴史の錨があれば上書きし、無ければ、その時点に始まる歴史の錨を作る。どちらになるかは`EditPlan` が
 * 決め、押す前に表示する。
 */
export interface PropertyEditIntent {
  readonly featureId: FeatureId;
  /** 見ている歴上点。年ちょうどなら年だけ、月日があればその時点のまま（`editTimeOf`）。 */
  readonly editTime: TimePoint;
  readonly attributes: PropertyEditValues;
}

/**
 * 右サイドバーで編集できる値で、［保存］の対象（名前・種別・参照名・見た目・作業メモ）。
 *
 * - 上位領域は含めない。所属変更は、元と新しい上位領域の両方に歴史の錨を作るので、
 *   別の処理で確定する。
 * - 記録に付いている表示専用の開始年と終了年も含めない。含めると、その欄に触っただけで歴史の
 *   錨ができる。
 *
 * ドメインの `CarriedAttributes` に代入できる形にし、より新しい歴史の錨へどこまで値が
 * 入るかの予告を、確定と同じ計算で求める。
 */
export interface PropertyEditValues extends PointAppearance {
  readonly name: string;
  /**
   * 種別（「州」「都市」など、利用者が付ける文字列）。点・線・面の区別とは別で、形にも階層にも
   * 影響しない。空文字は、付いていないという意味。
   */
  readonly kindLabel: string;
  /** 参照名（アプリの外の資料を指す名前）。空文字は、付いていないという意味。 */
  readonly referenceName: string;
  /** 面情報だけが持つ。 */
  readonly autoColorEnabled?: boolean;
  readonly fillColor: string;
  /** 通常の色の不透明度（0〜1）。 */
  readonly fillOpacity: number;
  readonly selectedColor: string;
  /** 選択時の色の不透明度（0〜1）。 */
  readonly selectedOpacity: number;
  /** 境界色。面情報だけが持つ。 */
  readonly borderColor?: string;
  /** 作業メモ。書式の無い文字。空文字は、メモが無いという意味。 */
  readonly detailDocument: string;
}
