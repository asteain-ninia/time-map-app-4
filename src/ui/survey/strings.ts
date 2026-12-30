// 測量の文。

export const SURVEY_STRINGS = {
  /** 左のレールのボタン。 */
  modeLabel: '📏 測量',
  /** レールの「測る」の吹き出し（BH1-18）。ほかの道具と同じ操作ガイドの形。 */
  modeTooltip: '地図上の 2 点をクリックして距離を測ります',
  /** オプションバーの名前。レールのボタンと同じ語にする。 */
  toolName: '📏 測量',
  /** オプションバーのボタン。 */
  finishLabel: '測量を終了',
  /** 対象欄に出す「まだ 1 点も押していない」。 */
  targetNone: '（未計測）',
  /** 対象欄に出す「始点だけ押した」。 */
  targetStartOnly: '始点のみ指定',
  /** 対象欄に出す確定した線の本数。 */
  targetLines: (n: number): string => `測量線 ${String(n)} 本`,
  /** 測量を始めた直後の案内。右クリックでは地物を選べるので、「地物を選べない」とは言わない。 */
  nextStepIdle: '左クリックで 2 点を指定すると、距離を表示します。',
  /** 右クリックした所に、線が 1 つだけあるとき。正距円筒と大円の 2 本が一緒に消える。 */
  removeThisLine: 'この線を削除',
  /** 2 つ以上あるとき。大円の距離で見分ける。 */
  removeLineOfKm: (km: string): string => `${km} の線を削除`,
  /** 距離の文が同じになったときだけ、端点も付ける。 */
  removeLineOfKmWithEnds: (km: string, ends: string): string => `${km} の線を削除（${ends}）`,
  /** 端点まで同じ線（同じ 2 点を 2 回測った）に添える、測った順。 */
  endsWithOrder: (ends: string, order: number): string => `${ends}・測った順で ${String(order)} 本目`,
  /** 右クリックで線を消したあとの状態行。［戻す］を添える。 */
  lineRemoved: '測量の線を削除しました',
  /** 状態行の［戻す］ボタンの文字。 */
  restoreLineAction: '戻す',
  /** 読むだけで Ctrl+Z が止まり、状態行のボタンでなら線を戻せるとき。 */
  restoreLineViewOnly: '測量の線は、横の［戻す］で元に戻せます。',
  restoreLineHiddenViewOnly: '編集ロックを解除しても、削除した測量の線は戻りません。',
  restoreLineUnavailable: '削除した測量の線は、もう元に戻せません。',
  /** ［戻す］・消した直後の Ctrl+Z で線を戻したあとの状態行。 */
  lineRestored: '測量の線を元に戻しました',
  /** 線の見本の説明。 */
  legendEquirectangular: '地図上の直線（実線）',
  legendGreatCircle: '地球上の最短経路（破線）',
  clearLabel: '測量結果をクリア',
  /** オプションバーに出す、短いラベル。 */
  equirectangularShort: '正距円筒',
  greatCircleShort: '大円',
  /** 「座標 ▾」ポップオーバーのアンカーの文字（▾ は器が付ける）。 */
  coordsMenuLabel: '座標',
  unitKm: 'km',
  startPointLabel: '始点',
  endPointLabel: '終点',
  /** 始点を決める前の案内。 */
  guideIdle: '地図上をクリックして測量の始点を指定してください。',
  /** 始点を決めた後の案内。 */
  guideAwaitingEnd: 'もう一度クリックして終点を指定してください（Esc で中止します）。',
  /** 内部エラー。 */
  internalError: '内部エラーが発生しました。開発者へ報告してください。',
  /** 座標の出し方。 */
  formatLabel: '座標表示',
  formatBoth: '両方',
  formatDms: '度分秒',
  formatDecimal: '十進',
  /** まだ測っていない値。 */
  noValue: '—',
} as const;

/** 距離の文。例: `1,234.56 km`。 */
export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km)) {
    return SURVEY_STRINGS.internalError;
  }
  const rounded = km.toLocaleString('ja-JP', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${rounded} ${SURVEY_STRINGS.unitKm}`;
}

/** ［測量結果をクリア］のうしろの件数の括弧（`SurveyControls.tsx`）。 */
export const SURVEY_TEXT = {
  countOpen: '（',
  countClose: '）',
} as const;
