// 「ほかの錨から項目を写す」の確認画面・ボタン・通知の文言（文言の表、開発ガイド §2.12・§5.99）。
// 点情報の文言は素性欄と共通の表から引く。

import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';

export const ANCHOR_EDIT_STRINGS = {
  /** 右サイドバーのボタン。時間軸の右クリックのメニューも同じ文（`RAIL_STRINGS.menuEditAnchorItems`）。 */
  openButton: 'ほかの錨から項目を写す',
  /** 見出し。`name` は「」で囲んだ地物の名前。 */
  title: (name: string, start: string): string => `${name}の${start}の歴史の錨に項目を写します`,
  description: '写す項目を選んでください。写すのは 1 回だけです。後から写し元を変更しても、この錨は変わりません。',
  itemHeading: '項目',
  targetHeading: (start: string): string => `この錨（${start}）`,
  olderHeading: (start: string | null): string => (start === null ? '1 つ古い錨' : `1 つ古い錨（${start}）`),
  newerHeading: (start: string | null): string => (start === null ? '1 つ新しい錨' : `1 つ新しい錨（${start}）`),
  keep: 'そのまま',
  copy: '写す',
  same: 'この錨と同じ',
  noAnchor: '錨がありません',
  notHeld: '写せる値がありません',
  items: {
    name: '名前',
    kindLabel: '種別',
    shape: '形',
    parent: '上位領域',
    color: '色',
    pointIcon: POINT_APPEARANCE_STRINGS.pointIconLabel,
    pointSize: POINT_APPEARANCE_STRINGS.pointSizeLabel,
    referenceName: '参照名',
    detailDocument: '作業メモ',
  },
  confirm: '選んだ項目を写す',
  /** 確定を押せない理由。 */
  nothingChosen: '写す項目が選ばれていません。',
  nothingToCopy: 'どの項目もこの錨と同じため、写せる項目がありません。',
  // --- 値の言い方 ---
  none: 'なし',
  topLevel: 'なし（最上位）',
  autoColor: '自動配色',
  manualColor: '手動で指定',
  opacity: (value: string): string => `不透明度 ${value}`,
  vertexCount: (count: number): string => `頂点 ${String(count)} 個`,
  enclaveCount: (count: number): string => `飛び地 ${String(count)} 個`,
  holeCount: (count: number): string => `穴 ${String(count)} 個`,
  coordinate: (lon: string, lat: string): string => `経度 ${lon}、緯度 ${lat}`,
  valueSeparator: '・',
  ellipsis: '…',
  // --- 知らせ ---
  /** 確定の結果。`items` は写した項目の名前を並べたもの。 */
  done: (start: string, items: string): string => `${start}の歴史の錨に${items}を写しました`,
  /** 重なりの解決を通って確定したとき、解決の文の前に置く形（{@link done} に句点を足す）。 */
  doneSentence: (start: string, items: string): string => `${start}の歴史の錨に${items}を写しました。`,
  // --- 開けない理由 ---
  refusedNoTarget: '地物を選択すると、その歴史の錨に項目を写せます。',
  refusedNoAnchor: (thisTime: string): string =>
    `${thisTime}には選択中の地物の歴史の錨がないため、項目を写せません。歴史の錨がある年へ移動してください。`,
  refusedSoleAnchor: 'ほかに歴史の錨がないため、写せる項目がありません。',
  /** 写す先の歴史の錨の年 `at` に、その地物が存在しないとき。`aggregate` は、下位領域が無いために存在しない集約地物か。 */
  refusedAbsentAtAnchor: (at: string, aggregate: boolean): string =>
    `${at}にはその地物が存在しないため編集できません。${aggregate ? 'その年に下位領域を追加するか、' : ''}別の歴史の錨を選んでください。`,
  refusedViewOnly: '閲覧のみのときは編集できません。編集ロックを解除してください。',
} as const;
