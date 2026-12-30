// U30 — merge-tool (合体 / 結合) UI strings (FR-50 / FR-52 / FR-92).
//
// All user-facing strings for the merge controller live here so the UI layer never
// embeds bare literals in JSX (教訓 5.19) and the copy is a single source.

import { absenceGapText, REPARENT_STRINGS } from '../reparent/strings';

export const MERGE_STRINGS = {
  /** Guide while collecting targets (fewer than 2 chosen). */
  guideSelect: '結合する地物を 2 つ以上クリックして選択してください。',
  /** Guide once 2+ targets are chosen (confirm is enabled). */
  guideReady: '［結合を確定］を押すと、選択した地物を 1 つに結合します。',
  /** Confirm button label (opens the options dialog, FR-52). */
  confirm: '結合を確定',
  /** Clear-selection button label。「クリア」は §H.1 に無い語（増分 5 の手直し E2）。 */
  clear: '選択を解除',
  /**
   * Cancel button label。確定欄（176px）の語は **5 道具とも「キャンセル」**に揃える
   * （増分 5 の手直し E2。`ui/add/strings.ts` の `ADD_STRINGS.cancel` が先例）。
   */
  cancel: 'キャンセル',
  /**
   * 対象欄（240px）の頭に出す段階表示（設計書 §C.4 / バグ狩り #9）。**「手順」の 2 文字を
   * 必ず前に付ける** ―― 「1/2」だけだと「2 件中 1 件」と読み違えられる（§O の B-23）。
   * 結ぶ道具は対象が **複数**なので、この誤読はとくに起こりやすい（対象欄の名前のほうも
   * 「ほか n 件」と件数を出している）。
   *
   * 段は {@link MERGE_STEP_COUNT} 個（1 = 結ぶ地物を 2 つ以上選ぶ / 2 = まとめ方を選ぶ）。
   */
  stage: (step: number): string => `手順 ${String(step)}/${String(MERGE_STEP_COUNT)}`,

  // --- 地図で押した地物が対象から外れたことの知らせ（ステータスバー） ---
  targetRemoved: (name: string): string => `「${name}」を対象から外しました。`,
  /** 外した知らせが出ている間に同じ地物を加え直したとき、知らせと対象が食い違わないように差し替える文。 */
  targetAdded: (name: string): string => `「${name}」を対象に追加しました。`,
  /** ツールを選ぶ前から選択していた地物（最初の対象）をクリックしたとき。対象から外さない（B590）。 */
  targetKept: (name: string): string => `「${name}」はすでに対象です。外す場合は［選択を解除］を押してください。`,
} as const;

/** 結ぶ道具の段数（設計書 §C.4 の「手順 n/m」の m）。1 = 地物を選ぶ / 2 = まとめ方を選ぶ。 */
export const MERGE_STEP_COUNT = 2;

// --- FR-52 結合オプションダイアログ (上位領域・プロパティ選択) の文言 -----------
//
// All dialog copy lives here so the options modal never embeds bare literals
// (教訓 5.19) and the wording is testable from one source.
export const MERGE_OPTIONS_STRINGS = {
  /** Dialog title (FR-52 共通フロー). */
  title: '結合結果の上位領域とプロパティを選択',
  /** Dialog hint under the title. */
  hint: '結合後の地物の上位領域と、引き継ぐプロパティを選択してください。',

  /** 上位領域 (parent) section heading. */
  parentHeading: '上位領域',
  /** Parent = 最上位 (上位領域を持たない) radio label (the seeded default). */
  parentNone: '最上位（上位領域を持たない）',
  /** Parent = 既存の面情報から選ぶ radio label. */
  parentExisting: '既存の上位領域から選択',
  /** Parent = 新規上位領域を作成する radio label. */
  parentCreate: '新規上位領域を作成',
  /** aria-label / placeholder for the existing-parent picker. */
  parentExistingPickLabel: '上位領域にする面情報',
  /** Placeholder shown when there are no eligible existing parents. */
  parentExistingEmpty: '選択できる既存の上位領域がありません',
  /**
   * その年に存在しない集約地物（記録はあるが下位領域が居ない）の選択肢。名前の後ろに、所属変更の候補の木と同じ添え書きを
   * 付ける（所有者の答え 2026-12-11「地図に居ないことが分かる添え書きを付ける」）。
   */
  parentExistingAbsentOption: (name: string, thisTime: string): string =>
    `${name}（${REPARENT_STRINGS.absentDestinationNote(thisTime)}）`,
  /** Label for the new-parent name input. */
  parentCreateNameLabel: '新規上位領域の名称',

  /** 途中で存在しなくなって再び存在する結合対象の、再び存在する年からの扱いの選択（B389・B558）。 */
  absenceCrossingHeading: '存在しない期間の後の扱い',
  absenceCrossingLine: (name: string, absentFrom: string, reappearsAt: string, thatTime: string): string =>
    `${absenceGapText(name, absentFrom, reappearsAt)}${thatTime}からの扱いを選択してください。`,
  /** 初めの選択。 */
  absenceCrossingStop: '再び存在する年からは、元の地物として存在する',
  absenceCrossingCarry: '再び存在する年からも、結合後の地物に含める',

  /** 下位領域ごと終わる予定の結合対象の知らせ（B730）。見出しと選択肢は、国を終了するときの確認と同じ（`PROPERTY_STRINGS.endChildren…`）。 */
  endChildrenLine: (name: string, count: number, names: string, year: string, thatTime: string): string =>
    `「${name}」は、下位領域 ${String(count)} 件（${names}）と一緒に${year}で終了する予定です。${thatTime}からの下位領域の扱いを選択してください。`,
  /** 上の行の続き: 結果地物の終わりでは表せず、下位領域のそれぞれに終了年を書くとき。 */
  endChildrenWritten: (year: string): string =>
    `終わらせる場合は、下位領域それぞれの終了年が${year}になります。後で結合後の地物の終了年を変更しても、下位領域の終了年は変わりません。`,
  /** 同じく、結果地物が続くとき、その直轄領から外れる土地。 */
  endChildrenLandLeaves: (name: string, year: string): string =>
    `直轄領「${name}」だった土地は、${year}に結合後の地物の直轄領から外れます。`,

  /** プロパティ (property) section heading. */
  propertyHeading: 'プロパティ',
  /** Property = 結合対象から引き継ぐ radio label (the seeded default). */
  propertyInherit: '結合対象のプロパティを引き継ぐ',
  /** Property = 新規入力する radio label. */
  propertyNew: '新規にプロパティを入力する',
  /** aria-label for the inherit-source picker. */
  propertyInheritPickLabel: '引き継ぎ元の地物',
  /** Label for the new-property name input. */
  propertyNewNameLabel: '新規地物の名称',

  /**
   * 結果地物が引き継ぐ変化の欄。結果地物（集約地物なら、その直轄領）の形が変わる年・主体が終わる年・結果地物が終わる年と、
   * 終わった後にまた現れる地物の行。同じ時点の変化は 1 行にまとめる。
   */
  inheritedHeading: '結合後の地物が引き継ぐ変化',
  inheritedAt: (time: string, changes: readonly string[]): string => `${time}: ${changes.join('')}`,
  inheritedShapeChange: (name: string): string => `「${name}」の形の変化を引き継ぎます。`,
  /** 集約地物を含む結合で、主体の直轄領の形が変わる年。 */
  inheritedDirectDomainChange: (name: string): string => `「${name}」の直轄領の形の変化を引き継ぎます。`,
  /** 集約地物を含む結合で、1 枚の面になっている主体の土地を、結果地物の直轄領に合わせる年。 */
  inheritedLeafIntoDirectDomain: (name: string): string => `結合後の地物の直轄領が「${name}」の形を引き継ぎます。`,
  inheritedPartEnds: (name: string): string => `「${name}」が終了し、結合後の地物から「${name}」の部分が外れます。`,
  inheritedResultEnds: '結合後の地物が終了します。',
  inheritedTargetReturns: (name: string, time: string): string =>
    `「${name}」は${time}の記録から再び存在します（結合後の地物には含まれません）。`,

  /**
   * 結合で消える地物の後の年の錨の欄（B218）。消える地物自身に後の年の錨があるときだけ
   * 出す。見出しと、地物ごとの 1 行（年は古い順に {@link MERGE_OPTIONS_TEXT.yearSeparator} でつなぐ）。
   */
  laterAnchorsHeading: '結合で終了する地物の、後の年の歴史の錨',
  laterAnchorsLine: (name: string, years: string): string => `「${name}」には、${years}からの歴史の錨があります。`,
  /** 結果地物が形の変化を引き継ぐ年のうち、同じ錨で名前・作業メモ・所属なども変わる年の 1 行。 */
  laterAnchorsShapeOnlyLine: (name: string, years: string): string =>
    `「${name}」の${years}からの歴史の錨のうち、引き継がれるのは形の変化だけです。`,
  /** 一覧の下の 1 文。一覧の錨が消える地物と一緒に無くなることを、確定の前に言う。`monthDay` は、年の途中で結合するときの月日つきの時点。 */
  laterAnchorsEnding: (monthDay: string | null): string =>
    `一覧の地物は、${monthDay ?? '結合した年'}で終了します。その下位領域の上位領域は、この結合で一覧の地物が存在しなくなる期間だけ、結合後の地物に変更します。より新しい年に加わる下位領域も同じです。`,

  /** Confirm (apply the chosen decisions + run the merge) button label. */
  confirm: '結合を実行',
  /** Cancel (back to selecting) button label. */
  /**
   * まとめ方の板の取消（増分 5 の手直し E1）。**「キャンセル」ではない** ―― この板の取消は
   * 結合をやめることではなく **選んだ地物を保ったまま選び直しへ戻る**ことなので、
   * 確定欄の［キャンセル］（作業ごとやめる）と同じ語にすると意味が食い違う。
   */
  cancel: '選び直す',
} as const;

/** 結合のダイアログの文を組むときのつなぎ。 */
export const MERGE_OPTIONS_TEXT = {
  /** 後の年の錨の年をつなぐ記号。 */
  yearSeparator: '・',
} as const;
