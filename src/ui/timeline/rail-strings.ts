// UI layer (U21 / 時刻レール): レールの画面の言葉（設計書 §C.7 / §H.4 / §I.2）。
//
// **文言は 1 か所に置く**（教訓 5.64: 画面の言葉を検査に直書きすると、言い換えのたびに
// 検査だけが古い言葉のまま残る）。E2E も単体もここを引く。
//
// **用語は §H.1 の「画面の第一表記」に揃える**（2026-09-07 の手直し）。錨レーンの
// 第一表記は **歴史の帯**、その中の 1 本の記録が **歴史の錨** である ―― 旧版はレーンの
// 読み上げ名に「歴史の錨」を使っていて、器と中身が同じ名前になっていた。

/** 表示範囲の幅を読める単位で言う（設計書 §C.7 の (a) の右端）。 */
export function railSpanNote(days: number, pixelLength: number): string {
  if (days <= 0 || pixelLength <= 0) return '';
  const perPx = days / pixelLength;
  return `現在の表示幅は${spanText(days)}（1px ≒ ${perPixelText(perPx)}）`;
}

/** 1 年の日数のならし（`rail-ticks.ts` と同じ値）。 */
const DAYS_PER_YEAR = 365.2425;
/** 1 月の日数のならし。 */
const DAYS_PER_MONTH = DAYS_PER_YEAR / 12;

/**
 * 幅を表示する文言。**深く拡大したら単位を月・日に切り替える**（2026-09-07 の手直し）。旧版は年に
 * 固定していたので、1 年より狭くすると「0年ぶん（1px ≒ 0.00年）」になって何も読めなかった。
 */
function spanText(days: number): string {
  if (days >= DAYS_PER_YEAR) {
    const years = days / DAYS_PER_YEAR;
    return `${years >= 10 ? Math.round(years).toLocaleString('ja-JP') : years.toFixed(1)}年`;
  }
  if (days >= DAYS_PER_MONTH) return `${(days / DAYS_PER_MONTH).toFixed(1)}か月`;
  return `${days < 10 ? days.toFixed(1) : String(Math.round(days))}日`;
}

/** 1 画素あたりの文（同じく単位を落とす）。 */
function perPixelText(daysPerPx: number): string {
  if (daysPerPx >= DAYS_PER_YEAR) {
    const years = daysPerPx / DAYS_PER_YEAR;
    return `${years >= 1 ? Math.round(years).toLocaleString('ja-JP') : years.toFixed(2)}年`;
  }
  if (daysPerPx >= 1) return `${daysPerPx.toFixed(1)}日`;
  const hours = daysPerPx * 24;
  return hours >= 1 ? `${hours.toFixed(1)}時間` : `${(hours * 60).toFixed(1)}分`;
}

export const RAIL_STRINGS = {
  /** レール全体の読み上げ名（§H.1 の第一表記）。 */
  railLabel: '時間軸',
  /** 錨レーンの読み上げ名。 */
  laneLabel: '選択中の地物の歴史の錨',
  /** 空状態その 1（何も選んでいない。設計書 §B.4「淡い 1 行」）。 */
  laneEmptyNoSelection: '地物を選択すると、歴史の錨がここに表示されます',
  /**
   * 空状態その 2（設計書 §H.4。**実データがまさにこれ**）。選んではいるが、
   * 歴史の節目が時間軸の左端にしか無い。左端の年は設定で変わるので受け取る（B622）。
   */
  laneEmptyOnlyOrigin: (origin: string): string =>
    `現在は${origin}から始まる歴史の錨が 1 つだけです。年を移動して編集すると、その年の歴史の錨がここに表示されます。`,
  /**
   * 空状態その 3（2026-09-07 の手直し）。選んでいるのに **記録が 1 本も無い**
   * （その地物の歴史の錨＝自分の系列が無いとき）。
   */
  laneEmptyNoAnchors: 'この地物の歴史の錨はまだありません',

  /** 目盛りの単位（U-27。**消さない**）。 */
  ticksUnit: '単位: 年',
  /** 日まで拡大して、目盛りが両端の日付になったとき（B913）。 */
  ticksUnitDay: '単位: 日',
  ticksUnitMonth: '単位: 月',
  /** つまみ（目盛り行そのもの）の読み上げ名。**既存の名前を変えない**（T-1）。 */
  sliderLabel: '時間軸スライダー',

  // --- 操作列（(d)） ---
  /** 送りの読み上げ名。**単位（年・月・日）に追従する**（2026-09-07 の手直し）。 */
  stepBackLabel: (amount: number, unitLabel: string): string =>
    `${String(amount)}${unitLabel}前へ戻る`,
  stepForwardLabel: (amount: number, unitLabel: string): string =>
    `${String(amount)}${unitLabel}後へ進む`,
  jumpLabel: 'ジャンプ',
  jumpFieldTitle: '直接ジャンプ',
  zoomInLabel: '時間軸を拡大',
  zoomOutLabel: '時間軸を縮小',
  zoomFitLabel: '時間軸を全体表示',
  zoomMenuLabel: '拡大',
  prevAnchorLabel: '前の歴史の錨へ',
  nextAnchorLabel: '次の歴史の錨へ',
  overflowLabel: '≫',
  overflowAriaLabel: 'その他の時間軸の操作',
  /** 錨ジャンプのボタンの `title`（読み上げ名に、押すキーを添える）。 */
  prevAnchorTitle: (label: string): string => `${label}（[）`,
  nextAnchorTitle: (label: string): string => `${label}（]）`,
  /** 錨ジャンプのボタンの文字。 */
  prevAnchorButton: '◀錨',
  nextAnchorButton: '錨▶',
  /** 拡大 3 ボタンの文字。 */
  zoomOutButton: '−',
  zoomInButton: '＋',
  zoomFitButton: '全体',

  /** ステップ単位（年・月・日）の選択肢の文字。 */
  unitYear: '年',
  unitMonth: '月',
  unitDay: '日',
  unitCaption: 'ステップ単位',
  unitAriaLabel: 'ステップ単位',
  unitTitle: '［前へ］/［次へ］で移動する時間の単位',
  /** ±1 の送りの文字。**現行のまま**（HB-13 が固定している）。 */
  stepBackText: '前へ',
  stepForwardText: '次へ',
  /** 年の欄の読み上げ名（「直接ジャンプ 年」）と、欄の右の単位。 */
  jumpFieldYearLabel: (title: string): string => `${title} 年`,
  yearUnit: '年',

  /** 月日 ▾（直接ジャンプの月日）。**読み上げ名は現行のまま**。 */
  ymdLabel: '月日',
  ymdAriaLabel: '直接ジャンプの月日',
  ymdMonthCaption: '月',
  ymdDayCaption: '日',
  jumpFieldMonthLabel: (title: string): string => `${title} 月`,
  jumpFieldMonthUnsetLabel: (title: string): string => `${title} 月 未指定`,
  jumpFieldDayLabel: (title: string): string => `${title} 日`,
  jumpFieldDayUnsetLabel: (title: string): string => `${title} 日 未指定`,
  ymdSpecified: '指定',
  ymdUnspecified: '未指定',

  /** 再生。**可視テキスト「再生」と読み上げ名「再生」を残す**（HB-13）。 */
  playLabel: '再生',
  pauseLabel: '一時停止',
  playTitle: '時間軸を自動再生します（Space）',
  pauseTitle: '自動再生を一時停止します（Space）',
  speedCaption: '再生速度',
  speedAriaLabel: '再生速度',
  speedTitle: '再生速度（1倍 = 1年/秒）',
  /** 速度の選択肢の数のうしろ（「2倍」の「倍」）。 */
  speedTimesSuffix: '倍',

  // --- 状態行へ出す断り（中身 6・7。§H.5「何が起きたか → なぜか → 次に何をするか」） ---
  /** 範囲外の年を打ったとき（**丸めない**）。 */
  outOfRange: (year: string, min: string, max: string): string =>
    `${year}は時間軸の範囲（${min}〜${max}）外のため、移動できません。範囲を広げるか、範囲内の年を入力してください。`,
  /**
   * 送りが端を越えたとき（決定 (4)、2026-09-07）。**端まで動かして、その旨を表示する。**
   * 直接入力した年（意図が明確）は動かさずに断るが、送りは「その向きへ進む」意図なので端で
   * 止めるほうが素直である。
   */
  stepClampedTo: (edge: string): string =>
    `時間軸の端（${edge}）へ移動しました。これより先へは移動できません。範囲を広げるには設定を開いてください。`,
  /**
   * **すでに端に居るとき**（2026-09-07 の最終手直し）。旧版はここでも「端の 0 年へ
   * 移動しました」と言っていたが、**1 年も動いていない**ので画面が嘘をつく
   * （教訓 5.18: 値を偽らない）。
   */
  alreadyAtEdge: (edge: string): string =>
    `すでに時間軸の端（${edge}）です。これより先へは移動できません。範囲を広げるには設定を開いてください。`,
  /**
   * 再生が端に着いて止まったとき（バグ狩り 2026-11-08-4 の 1-10）。**1 年も動かなかった場合は
   * {@link RAIL_STRINGS.alreadyAtEdge}** を使う。こちらは動いてきて端で止まった場合。
   */
  playbackReachedEnd: (edge: string): string =>
    `時間軸の端（${edge}）に達したため、再生を停止しました。範囲を広げるには設定を開いてください。`,
  /** 前後の錨が無いとき（`[` `]` が端で止まる）。 */
  noPreviousAnchor:
    'これより前に歴史の錨はありません。次の錨へは ] で移動できます。',
  noNextAnchor: 'これより後に歴史の錨はありません。前の錨へは [ で移動できます。',
  /** 地物を選んでいないのに錨ジャンプを押したとき。 */
  noSelectionForAnchorJump: '地物を選択すると、その地物の歴史の錨の間を移動できます。',
  /** 戻れる年が無いとき（Alt+←）。 */
  noBackHistory: '戻る履歴がありません。年を移動すると、元の年へ戻れるようになります。',
  /** 年の欄が空のとき。 */
  emptyYear: '年が入力されていません。移動先の年を数値で入力してください。',
  /**
   * 移動できたときの通知（2026-09-07 の手直し）。**断りを消すために表示する** ―― 状態行は
   * 時間経過では消えないので、断りのあとに成功しても表示が残り続けていた。
   */
  movedTo: (label: string): string => `${label}へ移動しました。`,

  // --- 束の吹き出し（逃げ道 2） ---
  /** 「1200年付近・12 件」。 */
  bundleTitle: (year: string, count: number): string =>
    `${year}付近・${String(count)} 件`,
  bundleClose: '閉じる',

  // --- 右クリック（設計書 §I.3 の「時刻レールの錨の印」「時刻レールの空白」） ---
  menuJumpToAnchor: 'この錨へ移動',
  menuChangeAnchorStart: 'この錨の開始年を変更',
  /** 右サイドバーのボタン（`ANCHOR_EDIT_STRINGS.openButton`）と同じ文。 */
  menuEditAnchorItems: 'ほかの錨から項目を写す',
  menuDeleteAnchor: 'この錨を削除',
  menuJumpHere: 'この年へ移動',
  menuCreateAnchorHere: 'この年に歴史の錨を作成',
  menuMakeLeftEdge: 'ここを表示範囲の左端にする',
  menuFitAll: '全体表示',
  menuReasonSoleAnchor: '最後の 1 つの歴史の錨は削除できません（地物の記録がすべて失われるため）。',
  menuReasonNoOtherAnchor: 'ほかに歴史の錨がないため、写せる項目がありません。',
  menuReasonViewOnly: '閲覧のみのときは編集できません。編集ロックを解除してください。',
  /** その錨の年に地物が現れたばかりで、そこで終わらせると何も残らない（既存の経路が断る形）。 */
  menuReasonEndAtRunStart:
    'この地物はこの錨の年から存在するため、同じ年で終了することはできません。',
  /** 上と同じ理由を、月日つきの歴史の錨で言う形（同じ年のより新しい日には終了できる）。 */
  menuReasonEndAtRunStartOn: (at: string): string =>
    `この地物は${at}から存在するため、${at}で終了することはできません。`,
  /**
   * その錨の年に地物が存在しない（歴史の錨はあるが、下位領域が 1 つも存在しない年の集約地物など。問 2 の段 Q2-2）。
   * 押しても、確定が「その年にはもう存在しない」と断る形。
   */
  menuReasonEndAtAbsent: 'この地物はこの錨の年には存在しないため、この年で終了することはできません。',
  menuReasonEndAtAbsentOn: (at: string): string =>
    `この地物は${at}には存在しないため、${at}で終了することはできません。`,
  menuReasonNoSelection: '地物を選択すると、その年に歴史の錨を作成できます。',
  menuReasonAnchorExists: 'すでにこの年に歴史の錨があります。',
  /** 表示範囲がもう時間軸の右端に届いていて、幅を保ったまま右へ動かせない（全体を表示しているときを含む）。 */
  menuReasonRightEndShown:
    'すでに時間軸の右端まで表示しているため、表示範囲を移動できません。時間軸を拡大してから選択してください。',
} as const;
