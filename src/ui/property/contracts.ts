import type { TimeInterval } from '../../domain/affiliation/series-intervals';
// UI layer (U32 / property panel): the layer-crossing contracts this unit
// CONSUMES from its dependencies (教訓 5.33 / 5.34: fix cross-layer contracts
// in the type system, both sides test against them).
//
// This unit is a CONSUMER (spec §目的「参照する側」). It does NOT own any of the
// truth below — it owns only the React UI that displays/edits through these
// contracts:
//   - the feature truth + a feature's anchor series (錨ユニット U03/U09),
//   - the ZIP-internal asset relative-reference → display-source resolution
//     (永続化ユニット — spec §やらないこと),
//   - the object-reference link target → selection update (U22),
//   - the edit-command dispatch (U16 → command base).
//
// Each contract is a narrow port: the property unit calls it, the host wires the
// real implementation. Tests inject fakes so the UI is exercised against the
// fixed contract, not the real dependency (教訓 5.41).

import type { AnchorSeries, RejectReason } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { ExistenceIndex } from '../../domain/hierarchy/existence';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

import type { DraftFollowUp } from './draft-status';
import type { CascadedImpact } from './end-here-impact';
import type { AnchorDeleteOutcome } from './existence-status';

/**
 * Looks a feature up by id from the domain truth (錨ユニット / domain). Returns
 * `null` when the id no longer resolves (a stale reference). The property panel
 * NEVER reaches into the domain root itself — it asks through this port so the
 * domain-truth shape stays owned by its unit (単一の真実源).
 */
export interface FeatureLookup {
  featureAt(featureId: FeatureId): Feature | null;
  /**
   * 別の時点の姿を取得する（任意）。入力途中の確認ダイアログの［元の場所に戻る］が、戻り先の時点に
   * 地物が存在するかを先に確かめるために使う（B156）。渡さなければ、同じ時点で存在しなくなった
   * 場合だけ判定する。
   */
  featureAtTime?(featureId: FeatureId, time: TimePoint): Feature | null;
}

/**
 * Looks up the per-feature history-anchor series (U09). The property panel
 * DISPLAYS the series (FR-84); it never re-sorts / re-validates it — ordering,
 * non-overlap and state-continuation are U09's single implementation (spec
 * §やらないこと). `null` when the feature has no series resolvable.
 */
export interface AnchorSeriesLookup {
  anchorSeriesOf(featureId: FeatureId): AnchorSeries | null;
  /**
   * その地物の歴史の錨（自分の系列）と、その時刻に効いている錨の規模を返す（設計書 §C.6 / 裁定 §N-15）。
   * 記録の置き場は自分の系列だけ（技術方針 §6.15）なので、系列は {@link anchorSeriesOf} と同じもので、
   * 足しているのは規模（保存の行き先の文が言う、増える量の概算）だけである。
   *
   * 未実装のホスト（テストの偽物など）では省略できる。省略時、素性欄は {@link anchorSeriesOf} の系列を見て、
   * 規模は言わない（honest stub — 無い機能を有るように見せない）。
   */
  governingSeriesOf?(featureId: FeatureId, at: TimePoint): GoverningAnchorSeries | null;
  /**
   * 記録 1 式について存在する区間をまとめた索引（`domain/hierarchy/existence.ts`。ホストは `liveExistenceIndex` を
   * 渡す）。見出しの「○年で終わっています」「○年から始まります」と「続く」の行は、歴史の錨の並びではなく、
   * ここから取得した存在する区間で決める（地図・一覧と同じ読み取り。下位領域が 1 つも存在しない年の集約地物は、
   * 歴史の錨があっても存在しない。問 2 の段 Q2-2）。省略できない（省略時に歴史の錨の並びを使うようにすると、古い
   * 読み方が残る）。
   */
  existenceIndex(): ExistenceIndex;
}

/** 錨作成（素性の保存を含む）が確定したときだけ、右欄へ渡す一度限りの選択の合図。 */
export interface CreatedAnchorSelection {
  readonly featureId: FeatureId;
  readonly anchorId: AnchorId;
  readonly at: TimePoint;
  readonly projectLoadNonce: number;
}

/** {@link AnchorSeriesLookup.governingSeriesOf} の結果。 */
export interface GoverningAnchorSeries {
  /** 編集が書き込まれる系列（その地物の自分の系列）。 */
  readonly series: AnchorSeries;
  /**
   * その時刻に実効なスナップショットの規模（地物数・頂点数）。新しい錨を 1 本作ると
   * これが丸ごと 1 部複製されるので、増える保存量の概算に使う（設計書 §A.3 / §D.3）。
   */
  readonly effectiveSize: { readonly featureCount: number; readonly vertexCount: number } | null;
}

/**
 * The edit-command dispatch port (U16 → command base). The property unit builds
 * the EDIT INTENT (which feature, which anchor's start time as the edit time,
 * which new values) and hands it off; command application + undo/redo history is
 * the command unit's responsibility (spec §やらないこと). The host wires the
 * real bridge; tests assert the intent that was dispatched.
 * 断るときは `EditRefusedError`（`edit-refusal.ts`）を投げる。ほかの例外は内部の誤りの文になる。
 */
export interface EditDispatch {
  dispatchEdit(intent: PropertyEditIntent): void;
}

/**
 * The存続期間編集 dispatch port (HB3-12, 教訓 5.7 配線漏れ修正). DISTINCT from
 * {@link EditDispatch}: a property/style edit ({@link PropertyEditIntent}) rewrites the
 * anchor's full-state SNAPSHOT at a time (U44 applyEditProposal → applyPastEdit) and
 * NEVER touches an anchor's start/end interval. A feature's existence on the time axis
 * is governed by {@link AnchorSeries} entry start/end, which only U09 `changeStart` /
 * `setEnd` / `deleteAnchor` move. The property panel hands the existence-edit INTENT
 * (which feature, which anchor, the operation) to the command base; the host wires the
 * real bridge to those U09 ops (a whole-state-swap command recorded as ONE undo unit,
 * mirroring 全錨 delete) and tests assert the intent that was dispatched.
 */
export interface AnchorIntervalEditDispatch {
  /** 1 回で確定する操作（確認の後の歴史の錨の削除・「この年で終了する」）。 */
  dispatchAnchorInterval(intent: ImmediateIntervalIntent, handlers: IntervalCommitHandlers): void;
  /**
   * 右サイドバーの［保存］（B29）。並んだ操作を順に適用して **1 つの取り消し単位** にする。どれか 1 つでも
   * 拒否されれば全体を拒否する。
   */
  dispatchPropertySave(steps: readonly PropertySaveStep[], handlers: IntervalCommitHandlers): void;
  /**
   * 歴史の錨を削除する前の確認ダイアログの内容を、確定時と同じ処理のドライラン（実際には適用しない
   * 実行）で算出する（ボタンを押したときに 1 度だけ呼ぶ）。内容は、一緒に終わる集約地物（B78）と、
   * 削除した後に削除対象の歴史の錨の年でこの地物がどうなるか（バグ狩り 2026-11-08 の 4 回目 1-3。最初の
   * 歴史の錨を消すと次の歴史の錨の年まで存在しなくなる）。`deletedStart` は削除する歴史の錨の開始年。
   */
  describeAnchorDelete?(intent: AnchorIntervalEditIntent, deletedStart: TimePoint): AnchorDeleteDescription;
  /**
   * ［保存］で、選択中の歴史の錨の有効な期間がどう変わるか。確定時と同じ構築処理のドライランから取得する。
   * 拒否されるとき、または有効な期間が変わらないときは null。
   */
  describeIntervalChange?(
    intents: readonly IntervalBoundaryIntent[],
  ): { readonly before: TimeInterval; readonly after: TimeInterval } | null;
}

/**
 * 存続期間の編集結果を受け取るハンドラ。確認・長い計算（B490）・重なりの解決で待つことがあるため、結果は戻り値や
 * 例外ではなくここへ渡す。取りやめたときや、計算の間に記録や年が変わったときは、どれも呼ばない（呼び出し側は入力を
 * 残す）。
 */
export type IntervalCommitHandlers = DraftFollowUp & {
  /** 断った。何も記録していない。`message` は理由の文。 */
  readonly onRefused: (message: string) => void;
};

/** {@link AnchorIntervalEditDispatch.describeAnchorDelete} の結果。 */
export interface AnchorDeleteDescription {
  readonly cascaded: readonly CascadedImpact[];
  readonly outcome: AnchorDeleteOutcome | null;
  /** 削除する歴史の錨に利用者が書いた変化の文（`removed-anchor-changes.ts`）。無ければ省く。 */
  readonly removedAnchorChanges?: string;
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前・色などの文（B380。`direct-domain-inputs-impact.ts`）。 */
  readonly directDomainLines?: readonly string[];
  /** 削除で最上位になる下位領域の文（B761。`promoted-children-impact.ts`）。 */
  readonly promotedLines?: readonly string[];
  /**
   * 確定処理が必ず拒否するケース（`interval-edit.ts` の `anchorDeleteRefusalMessage` が挙げる理由）なら、その
   * 拒否理由の文。押す前のダイアログは開かず、この文を表示する（予告と確定処理で同じ結果を返す。教訓 5.26）。ほかの
   * 拒否理由はこれまでどおり確定処理が出す。
   */
  readonly refusal?: string;
}

/** The three存続期間 operations (FR-54〜FR-59, §5.6). A typed constant (教訓 5.19). */
export const ANCHOR_INTERVAL_OP = {
  /** Move when the feature appears (U09 changeStart). */
  ChangeStart: 'changeStart',
  /** Set / change / clear (`null`) when the feature disappears (U09 setEnd). */
  SetEnd: 'setEnd',
  /** Remove this anchor entirely (U09 deleteAnchor; refused for the sole anchor). */
  Delete: 'delete',
  /**
   * 「この年で終了する」: その年に効いている錨の終わりをその年にする。記録は `SetEnd` で同じ年を打つのと同じ
   * （`domain/affiliation/dissolved-direct-domain.ts` の `endHereAt`。その錨の始まる年ちょうどだけが違う）。確認の画面と
   * 確定した後の文が違うので、別の操作として持つ。
   */
  EndHere: 'endHere',
} as const;

/**
 * 終了年を外す・延ばすときに、延長した期間の所属がより新しい年の記録の所属と異なる場合、どちらの
 * 所属にするか（復活裁定 4）。`original` は元の所属のまま、`later` はより新しい年の記録の所属へ
 * 早める。
 */
export const RESTORE_PARENT_CHOICE = {
  Original: 'original',
  Later: 'later',
} as const;
export type RestoreParentChoice =
  (typeof RESTORE_PARENT_CHOICE)[keyof typeof RESTORE_PARENT_CHOICE];

/**
 * The存続期間編集 intent (HB3-12). Names the target feature, the specific anchor
 * (by id — the routing key for every U09 by-id edit), and the operation. The command
 * base resolves the feature's {@link AnchorSeries}, runs the matching U09 op, and
 * records the result as one undo unit; a rejected op surfaces honestly (never silent).
 */
export type AnchorIntervalEditIntent =
  | {
      readonly featureId: FeatureId;
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.ChangeStart;
      /** The new start time the anchor should appear at (U09 changeStart). */
      readonly newStart: TimePoint;
    }
  | {
      readonly featureId: FeatureId;
      readonly anchorId: AnchorId;
      readonly op: typeof ANCHOR_INTERVAL_OP.SetEnd;
      /** The new end time, or `null` to clear it (open-ended). */
      readonly newEnd: TimePoint | null;
      /** 下位領域も同じ年に終わらせるか。省くと今の終わりと同じ。`newEnd` が `null` なら使わない。 */
      readonly endsWithChildren?: boolean;
      /**
       * 終了年を外す・延ばす前の確認（戻らない上位領域・下位領域、戻る直轄領、より新しい年の記録の
       * 所属との違い）に回答済みかどうかを示すフラグ。無いときは、確認すべき項目があれば確認
       * ダイアログを表示して処理を止める。
       */
      readonly approvedUnend?: boolean;
      /** 延ばした期間の所属の選び方（復活裁定 4）。未指定は元の所属のまま。 */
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
 * 存続期間の編集を断る理由。中核（U09）の理由に、確定の手続きが足す「値が変わっていない」
 * （バグ狩り 2026-11-08-5 の 1-2。もう継続中の錨で［継続中にする］を押しても、何も変わらない手を
 * 取り消しの 1 手として積まない＝教訓 5.24）を加えたもの。中核の `setEnd` / `changeStart` は同じ値を
 * 置き直しても ok を返す（往復の性質検査がそれに乗っている）ので、断るのは確定の手続きの側。
 */
export type IntervalRejectReason =
  | RejectReason
  | { readonly code: 'noChange' | 'endHereNoSurvivingPeriod' }
  /**
   * 歴史の錨を削除しても、記録が削除前と同じになる。末端地物が下位領域を得た年の歴史の錨は、削除しても、下位領域が
   * 存在する年を集約地物として作り直すため、同じ年に同じ記録が再びできる。何も変わらない操作を取り消し履歴の 1
   * 件として積まない（教訓 5.24）。`at` はその歴史の錨の開始時点。終了の編集で記録が同じになる場合は `noChange` で
   * 表す。
   */
  | { readonly code: 'deleteChangesNothing'; readonly at: TimePoint }
  /** 開始の入力は変わったが、後始末をすると記録が元と同じになる（B370）。 */
  | { readonly code: 'startLeavesRecordsUnchanged' }
  /**
   * 終了年の入力は変わったが、`nextStart` から始まる次の歴史の錨まで途切れずに続くままなので、存在する期間は元と同じ
   * （B571）。
   */
  | { readonly code: 'endLeavesPeriodUnchanged'; readonly nextStart: TimePoint }
  /** 新しい存続期間では、一緒に保存する名前などを書く年に地物が存在しない（B29）。 */
  | { readonly code: 'absentAtSaveTime'; readonly at: TimePoint }
  /** 名前などを書く年に効いている歴史の錨と、存続期間を直す歴史の錨（`anchorStart` に始まる）が別（B29）。 */
  | { readonly code: 'intervalOfOtherAnchor'; readonly savedAt: TimePoint; readonly anchorStart: TimePoint }
  /** 開始年を、名前などを書く年より新しい年へ動かす（B29）。その年には 1 つ古い歴史の錨が有効になる。 */
  | { readonly code: 'startPassesSaveTime'; readonly at: TimePoint };

/*
 * 作業メモは {@link PropertyEditValues.detailDocument} として、名前・種別ラベル・参照名・
 * 見た目と同じ 1 本の保存経路を通る（N-46 / 設計書 §C.6 の「保存の対象」）。名前とメモを
 * 続けて直しても、取り消しは 1 手で済む。
 */

/**
 * The edit intent the property panel hands to the command base. It names the
 * target feature, the edit TIME (**always the CURRENT time** — context上の時刻,
 * never system time, 教訓 5.15), and the new values. The command unit decides how
 * to apply it (FR-55 past-edit semantics).
 *
 * **編集時刻は現在時刻である**（増分 2 / 設計書 §D.3 / 裁定 §N-2 の (A)）。以前は
 * 「選択中の錨の開始時刻」だったので、画面に「1200年」と出ていても保存すると 0 年の
 * 錨が黙って書き換わり、**「1500 年から国名が変わった」を記録する手段が画面に 1 つも
 * 無かった**。同じ時刻に錨があれば上書き、無ければその時刻を開始とする錨が 1 本増える
 * （FR-57 must）。どちらになるかは {@link EditPlan} が押す前に文字で見せる。
 * 渡す時刻は、年ちょうどなら年だけ、月日があればその時点のまま（`edit-plan.ts` の `editTimeOf`）。
 */
export interface PropertyEditIntent {
  readonly featureId: FeatureId;
  /** The edit time = the CURRENT time, rounded to the year (教訓 5.15 / §D.3). */
  readonly editTime: TimePoint;
  /** The new basic attributes + color values (FR-97). */
  readonly attributes: PropertyEditValues;
}

/** The editable基本情報 values (FR-97 / FR-100 / FR-98): basic attributes + 種別ラベル +
 * 参照名 + color info + 使用パレット + 作業メモ. paletteTheme is part of the single anchor
 * edit so a palette change is one undo unit alongside the other style attributes
 * (U33 AC1 / FR-59).
 *
 * **保存の対象**（設計書 §C.6 の「保存の対象」）: 名前・種別ラベル・参照名・見た目
 * （色・不透明度・パレット）・作業メモ。**親（所属）は含まない** — 親の変更は
 * `applyAffiliationProposal` という別の経路で、古い親と新しい親の両方に錨を立てる
 * ので、1 つの保存ボタンでは表せない（増分 7）。
 *
 * 種別ラベルと詳細文書（いまの作業メモ）がここに載ったのは増分 2、参照名は FR-98 の
 * 改定（2026-11-03）である。前者は入力欄がどこにも無く
 * （現状.md R5）、後者は**別の保存ボタン**を持っていて「押さないと保存されない」場所が
 * 画面に 2 つあった（N-46）。1 回の押下＝1 つの取り消し単位に揃えた。
 *
 * **飾りの開始年／終了年はここに載せない**（増分 2 の手直し A7 / GPT#8）。載っていた
 * ときは「表示専用の飾り」と説明した欄を触っただけで現在年に新しい錨が立ち、保存量と
 * 取り消し履歴が増えていた。契約どおり保存の対象だけを載せ、飾りの 2 欄は
 * 読み取り専用の表示にした（値は地物が持っているものをそのまま出す）。
 *
 * この型は**ドメインの {@link CarriedAttributes} と同じ形**である（構造的に代入できる）。
 * 保存した属性を後ろの錨へ引き継ぐ範囲の予告（A1）を、画面とドメインで同じ計算に
 * 通すためである（教訓 5.29 単一の真実源）。 */
export interface PropertyEditValues {
  readonly name: string;
  /**
   * 種別ラベル（FR-40。「州」「都市」など利用者が自由に付ける表示用の文字列）。
   * 地物種別（点/線/末端/集約）とは別物で、形にも階層にも影響しない。空文字は
   * 「付いていない」を意味する（ドメイン側で absent へ正規化される）。
   */
  readonly kindLabel: string;
  /**
   * 参照名（FR-98）。本アプリの外にある資料を指す名前 1 件。本アプリは名前を持つだけで、
   * 資料を開きも辿りもしない。空文字は「付いていない」（ドメインが absent へ正規化する）。
   */
  readonly referenceName: string;
  readonly autoColorEnabled: boolean;
  readonly fillColor: string;
  /** 通常表示色の透過度（アルファ, 0..1）— a persisted style attribute (U33 AC1・AC5). */
  readonly fillOpacity: number;
  readonly selectedColor: string;
  /** 選択表示色の透過度（アルファ, 0..1）— a persisted style attribute (U33 AC1・AC5). */
  readonly selectedOpacity: number;
  readonly borderColor: string;
  /** 使用パレット（テーマ名）— the style attribute (FR-100 / U33 AC1). */
  readonly paletteTheme: string;
  /**
   * 作業メモ（FR-98。プレーンテキストで、書式・画像・文書内リンクを解釈しない）。
   * 空文字は「メモなし」（ドメインが absent へ正規化する — 唯一の空の形）。
   * **同じ保存で一緒に確定する**ので、名前とメモを続けて直しても取り消しは 1 手で
   * 済む（N-46）。保存形式の欄の名前は `detailDocument` のまま。
   */
  readonly detailDocument: string;
}
