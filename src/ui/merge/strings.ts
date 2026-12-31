// 結合のツールの文。

import { absenceGapText, REPARENT_STRINGS } from '../reparent/strings';

export const MERGE_STRINGS = {
  guideSelect: '結合する地物を 2 つ以上クリックして選択してください。',
  guideReady: '［結合を確定］を押すと、選択した地物を 1 つに結合します。',
  confirm: '結合を確定',
  /** 「クリア」は用語集に無いので使わない。 */
  clear: '選択を解除',
  cancel: 'キャンセル',
  /**
   * オプションバーの対象の欄の頭に出す手順。「1/2」だけだと「2 件のうち 1 件」と読まれるので、
   * 「手順」を必ず付ける。1 は地物を選ぶ、2 はまとめ方を選ぶ。
   */
  stage: (step: number): string => `手順 ${String(step)}/${String(MERGE_STEP_COUNT)}`,

  // --- 地図で押した地物が対象から外れたことの知らせ（ステータスバー） ---
  targetRemoved: (name: string): string => `「${name}」を対象から外しました。`,
  /**
   * 外した知らせが出ている間に同じ地物を選び直したとき、知らせと対象が食い違わないように
   * 差し替える文。
   */
  targetAdded: (name: string): string => `「${name}」を対象に追加しました。`,
  /** ツールを選ぶ前から選択していた地物（最初の対象）をクリックしたとき。対象から外さない。 */
  targetKept: (name: string): string => `「${name}」はすでに対象です。外す場合は［選択を解除］を押してください。`,
} as const;

/** 手順の数。1 は地物を選ぶ、2 はまとめ方を選ぶ。 */
export const MERGE_STEP_COUNT = 2;

// 結合のダイアログの文。
export const MERGE_OPTIONS_STRINGS = {
  title: '結合結果の上位領域とプロパティを選択',
  hint: '結合後の地物の上位領域と、引き継ぐプロパティを選択してください。',

  parentHeading: '上位領域',
  parentNone: '最上位（上位領域を持たない）',
  parentExisting: '既存の上位領域から選択',
  parentCreate: '新規上位領域を作成',
  parentExistingPickLabel: '上位領域にする面情報',
  parentExistingEmpty: '選択できる既存の上位領域がありません',
  /** その年に存在しない集約地物の選択肢。名前の後ろに、所属変更の候補と同じ添え書きを付ける。 */
  parentExistingAbsentOption: (name: string, thisTime: string): string =>
    `${name}（${REPARENT_STRINGS.absentDestinationNote(thisTime)}）`,
  parentCreateNameLabel: '新規上位領域の名称',

  /** 途中で存在しなくなって再び存在する結合対象の、再び存在する年からの扱いの選択。 */
  absenceCrossingHeading: '存在しない期間の後の扱い',
  absenceCrossingLine: (name: string, absentFrom: string, reappearsAt: string, thatTime: string): string =>
    `${absenceGapText(name, absentFrom, reappearsAt)}${thatTime}からの扱いを選択してください。`,
  /** 初めの選択。 */
  absenceCrossingStop: '再び存在する年からは、元の地物として存在する',
  absenceCrossingCarry: '再び存在する年からも、結合後の地物に含める',

  /**
   * 下位領域ごと終わる予定の地物の知らせ。見出しと選択肢は、終了の確認と同じ
   * （`PROPERTY_STRINGS.endChildren…`）。
   */
  endChildrenLine: (name: string, count: number, names: string, year: string, thatTime: string): string =>
    `「${name}」は、下位領域 ${String(count)} 件（${names}）と一緒に${year}で終了する予定です。${thatTime}からの下位領域の扱いを選択してください。`,
  /** 上の行の続き: 結果地物の終わりでは表せず、下位領域のそれぞれに終了年を書くとき。 */
  endChildrenWritten: (year: string): string =>
    `終わらせる場合は、下位領域それぞれの終了年が${year}になります。後で結合後の地物の終了年を変更しても、下位領域の終了年は変わりません。`,
  /** 同じく、結果地物が続くとき、その直轄領から外れる土地。 */
  endChildrenLandLeaves: (name: string, year: string): string =>
    `直轄領「${name}」だった土地は、${year}に結合後の地物の直轄領から外れます。`,

  propertyHeading: 'プロパティ',
  propertyInherit: '結合対象のプロパティを引き継ぐ',
  propertyNew: '新規にプロパティを入力する',
  propertyInheritPickLabel: '引き継ぎ元の地物',
  propertyNewNameLabel: '新規地物の名称',

  /**
   * 結果地物が引き継ぐ変化の欄。形が変わる年、主体が終わる年、結果地物が終わる年、
   * また現れる地物の行。同じ時点の変化は 1 行にまとめる。
   */
  inheritedHeading: '結合後の地物が引き継ぐ変化',
  inheritedAt: (time: string, changes: readonly string[]): string => `${time}: ${changes.join('')}`,
  inheritedShapeChange: (name: string): string => `「${name}」の形の変化を引き継ぎます。`,
  /** 集約地物を含む結合で、主体の直轄領の形が変わる年。 */
  inheritedDirectDomainChange: (name: string): string => `「${name}」の直轄領の形の変化を引き継ぎます。`,
  /** 集約地物を含む結合で、1 枚の面になっている主体の土地を、結果地物の直轄領に合わせる年。 */
  inheritedLeafIntoDirectDomain: (name: string): string => `結合後の地物の直轄領が「${name}」の形を引き継ぎます。`,
  inheritedPartEnds: (name: string): string => `「${name}」が終了し、結合後の地物から「${name}」の部分が外れます。`,
  inheritedChildrenMoved: (names: string, parent: string): string =>
    `${names}が「${parent}」の下へ移り、結合後の地物の下位領域から外れます。`,
  inheritedChildrenTopLevel: (names: string): string =>
    `${names}が最上位の地物になり、結合後の地物の下位領域から外れます。`,
  inheritedChildrenEnded: (names: string): string => `下位領域${names}が終了します。`,
  inheritedChildrenAdded: (names: string): string => `${names}が結合後の地物の下位領域に加わります。`,
  inheritedResultEnds: '結合後の地物が終了します。',
  inheritedTargetReturns: (name: string, time: string): string =>
    `「${name}」は${time}の記録から再び存在します（結合後の地物には含まれません）。`,

  /**
   * 消える地物に、より新しい歴史の錨があるときだけ出す欄。地物ごとに 1 行で、年は古い順に
   * {@link MERGE_OPTIONS_TEXT.yearSeparator} でつなぐ。
   */
  laterAnchorsHeading: '結合で終了する地物の、より新しい年の歴史の錨',
  laterAnchorsLine: (name: string, years: string): string => `「${name}」には、${years}からの歴史の錨があります。`,
  /** 形の変化は引き継ぐが、名前や作業メモなども変わる年の行。 */
  laterAnchorsShapeOnlyLine: (name: string, years: string): string =>
    `「${name}」の${years}からの歴史の錨のうち、引き継がれるのは形の変化だけです。`,
  /**
   * 一覧の歴史の錨が、消える地物と一緒に無くなることを言う文。`monthDay` は、
   * 年の途中で合体するときの、月日のある時点。
   */
  laterAnchorsEnding: (monthDay: string | null): string =>
    `一覧の地物は、${monthDay ?? '結合した年'}で終了します。その下位領域は、この結合で一覧の地物が存在しなくなる期間だけ、結合後の地物を上位領域にします。より新しい年に加わる下位領域も同じです。`,

  confirm: '結合を実行',
  /** 選んだ地物を残して選び直す所へ戻るボタンなので、作業をやめる［キャンセル］とは別の語にする。 */
  cancel: '選び直す',
} as const;

/** 結合のダイアログの文を組むときのつなぎ。 */
export const MERGE_OPTIONS_TEXT = {
  /** 後の年の錨の年をつなぐ記号。 */
  yearSeparator: '・',
} as const;
