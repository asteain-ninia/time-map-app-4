// 右サイドバーの「輪郭」の行（FR-07。世界を一周する輪郭の状態・［反対側にする］・［一周の輪郭に変換］）の文言。
// 時間軸の表（`timeline/rail-strings.ts`）と同じく、何も読み込まない独立の表にする。

export const OUTLINE_STRINGS = {
  label: '輪郭',
  /** 地図の端まで下ろした形。 */
  mapFrame: 'ふつうの輪郭',
  /** 外側の輪郭が無く、世界の全部が土地の面。 */
  wholeWorld: 'なし（世界の全部が土地）',
  wholeWorldWithHoles: (count: number): string => `外側はなし・穴 ${String(count)} つ`,
  convert: '一周の輪郭に変換',
  /** 北極側と南極側に 1 つずつ領土を持つ面。 */
  circlingBothSides: '一周（北極側と南極側が土地）',
  circlingWithHoles: (count: number): string => `一周・穴 ${String(count)} つ`,
  converted: (at: string): string => `${at}の形を一周の輪郭に変換しました`,
  /** `side` は「北極側」か「南極側」。 */
  flipped: (at: string, side: string): string => `${at}の土地を${side}にしました`,
  /** 北極から南極まで届く面で、2 つの側が同じ広さのとき。 */
  poleSpanEven: '北極から南極まで（両側が同じ広さ）',
  /** 北極から南極まで届く面の土地を入れ替えた。 */
  flippedSpan: (at: string): string => `${at}の土地を反対側にしました`,
  /** より新しい年の歴史の錨は変わらないこと。`button` は、その年でも使うボタンの文。 */
  notInNewer: (first: string, count: number, button: string): string =>
    `${first}以降の記録 ${String(count)} 件の輪郭は変わっていません。変えるには、その年に移動して［${button}］を押してください`,
  sentenceEnd: '。',
} as const;
