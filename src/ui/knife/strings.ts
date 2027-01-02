// 分割のツールの文。段ごとの案内は domain（`knifeGuideText`）にある。

import { ISLAND_PLACE, PIECE_DIRECTION, type IslandPlace, type PieceDirection } from '../../domain/knife/index';

export const KNIFE_STRINGS = {
  inheritorTitle: '引き継ぎ先を選択',
  /** 引き継ぐ面を決め、名前を入れる段へ進む。 */
  confirmInheritor: '引き継ぎ先を確定',
  /** 全部やめる。 */
  cancel: 'キャンセル',
  /**
   * 引き継ぎ先を選ぶ画面の［キャンセル］で中止したとき（状態行の「直前の結果」）。画面だけを
   * 閉じたつもりでも分断線ごと消えるため、消えたことも表示する。
   */
  cancelledAtInheritor: '分割を中止し、分断線を破棄しました。',
  /** 点を 1 つ戻す。 */
  undoVertex: '1 つ戻す',
  /** 選んだ地物を外し、選び直す。 */
  clear: '選択を解除',
  /** 分断線を確定する。 */
  confirmCut: '分断線を確定',
  /** 確定に時間がかかるあいだ出す文。 */
  committing: '分割しています…',
  /** 名前を入れている間の案内。domain の文には入れる場所が無いので、こちらを使う。 */
  nextStepEnterProperties: '右サイドバーで名前を入力し、［保存］を押してください',
  conflictPaused: '重なりの解決待ちです。',
  /** 対象の欄の頭に出す段階。「2/4」だけだと「4 件中 2 件」と読めるので、「手順」を付ける。 */
  stage: (step: number): string => `手順 ${String(step)}/${String(KNIFE_STEP_COUNT)}`,
  /**
   * 分けた面の呼び名。番号・方角・面積で表す。番号は地図と図のラベルと同じ。面積は、測れなければ
   * 省く。
   */
  pieceLabel: (
    number: number,
    direction: string,
    area: string | null,
  ): string =>
    area === null
      ? `${String(number)}（${direction}）`
      : `${String(number)}（${direction}・${area}）`,
  /** 選んだ面が何を引き継ぐか。引き継ぐ面は、同じ id のまま形だけが変わる。 */
  inheritSentence: (label: string, name: string, others: number): string =>
    `${label} が「${name}」として残り、名前・色・歴史の錨を引き継ぎます。残りの ${String(others)} つは${others === 1 ? '' : 'まとまって 1 つの'}新しい地物になります。`,
  /** 選び方の案内。 */
  chooseHint:
    '元の地物として残す部分を選択してください。小さい方を赤い枠で囲んでいます。',
  /** 飛び地ごとの行き先の一覧。 */
  islandsTitle: '飛び地の行き先',
  islandsHint:
    '分断線が通らない飛び地は分割されず、元の地物に残ります。飛び地ごとに、どちらの地物に入れるかを変更できます。選択中の飛び地は、図と地図に赤い太線で表示されます。',
  geometricIslandsHint: '分断線が通らない飛び地は、初めは分断線で分けた側に入ります。飛び地ごとに、どちらの地物に入れるかを変更できます。選択中の飛び地は、図と地図に赤い太線で表示されます。',
  emptyIslandSide: '片方の地物に土地がありません。飛び地の行き先を変更してください。',
  thinIslandSide: '片方の地物に幅が 1 目盛り以上ある土地がありません。飛び地の行き先を変更してください。',
  /** 飛び地の切り口を理由に拒否したとき、その文の後に添える、次にできることの案内。 */
  islandsRefusalHint: '「分断線で分割する」を選んだ飛び地の行き先を変えるか、分断線を描き直してください。',
  /** 飛び地の呼び名。番号は一覧の並び（大きい順）で、方角と面積は分けた面の呼び名と同じ決まり。 */
  islandLabel: (number: number, direction: string, area: string): string =>
    `飛び地 ${String(number)}（${direction}・${area}）`,
  /** 2 つにしか分かれない面。確定の前に言う。 */
  twoPiecesNote: (reason: string): string =>
    `この面には${reason}があるため、分断線が境界を何度横切っても 2 つにしか分割されません（同じ側の部分は 1 つの地物にまとまります）。`,
  /** 同じことの短い文。案内は 1 行で末尾が切れるので、先頭に置く。 */
  twoPiecesShort: (reason: string): string =>
    `${reason}があるため、2 つにしか分割されません。`,
  /** 外周が自分に接している面の呼び名。正確には穴ではない。 */
  twoPiecesReasonHole: '穴',
  twoPiecesReasonExclave: '飛び地',
  /** 線を延ばした先でも面が切れたとき。引いていない所も変わるので、保存の前に表示する。 */
  beyondLineNote:
    '分断線を延ばした先でも分割されています（線を描いていない箇所も、別の領域として分かれます）。地図のプレビューで確認してください。',
  /** 同じことの短い形（素性を入れる段の「次の一手」の先頭に置く）。 */
  beyondLineShort: '分断線を延ばした先でも分割されています。',
  /** 残りの片が 2 つ以上のとき、1 つの地物になることを案内する。 */
  groupedPiecesNote: (newPieces: number): string =>
    `分かれた ${String(newPieces)} つが 1 つの新しい地物になります。`,
  /**
   * 名前の欄の先頭に出す、どの面の名前か。1 つなら {@link KNIFE_STRINGS.pieceLabel} の
   * 「2（北）」、2 つ以上なら番号だけ。
   */
  namedPiecesNote: (labels: readonly string[]): string =>
    labels.length === 1
      ? `地図の番号 ${labels[0]}の面に付ける名前と種別です。`
      : `地図の番号 ${labels.join('・')} を合わせた 1 つの新しい地物の名前と種別です。`,
  /** 分断線を閉じたとき。 */
  nextStepClosed:
    '分断線を閉じました。［分断線を確定］か Enter キーで内側と外側に分割します。',
  /** 分断線が世界を一周したとき。窓の幅が 1280px でも 1 行に収まる長さにする。 */
  nextStepCircled: '一周しました。Enter キーで北側と南側に分割します',
  /** 点が足りず、確定を押せない理由。案内の先頭に出す。 */
  cutNeedsPoints: (placed: number): string =>
    placed === 0
      ? 'まだ点がありません（2 点目から確定できます）。'
      : 'あと 1 点で確定できます。',
  /** 名前を入れている間に、地図を押したとき。 */
  mapLockedWhileNaming:
    '分割を確定するまで地図の地物は操作できません。右サイドバーで名前を入力し、［保存］を押してください。',
} as const;

/** 飛び地の行き先の語。 */
export const ISLAND_PLACE_LABEL: Readonly<Record<IslandPlace, string>> = {
  [ISLAND_PLACE.Cut]: '分断線で分割する',
  [ISLAND_PLACE.Keep]: '元の地物に残す',
  [ISLAND_PLACE.New]: '新しい地物に入れる',
};

/** 方角の語。 */
export const KNIFE_DIRECTION_LABEL: Readonly<Record<PieceDirection, string>> = {
  [PIECE_DIRECTION.North]: '北',
  [PIECE_DIRECTION.NorthEast]: '北東',
  [PIECE_DIRECTION.East]: '東',
  [PIECE_DIRECTION.SouthEast]: '南東',
  [PIECE_DIRECTION.South]: '南',
  [PIECE_DIRECTION.SouthWest]: '南西',
  [PIECE_DIRECTION.West]: '西',
  [PIECE_DIRECTION.NorthWest]: '北西',
  [PIECE_DIRECTION.Center]: '中央',
};

/** 段の数。1 = 面を選ぶ、2 = 分断線を引く、3 = 引き継ぐ面を選ぶ、4 = 名前を入れる。 */
export const KNIFE_STEP_COUNT = 4;

/** 分割の途中で、対象が隠れたか、その年に無くなったとき。ツールは継続し、対象を選ぶ段階へ戻る。 */
export const KNIFE_TARGET_GONE_MESSAGE =
  '対象の末端地物が表示されなくなったため、対象選択に戻りました。';

/** 分割のツールの断り（`useKnifeTool.ts`）。 */
export const KNIFE_TOOL_TEXT = {
  targetShapeChanged: '分割する面の形が変更されました。分断線を確認し、再度確定してください。',
} as const;
