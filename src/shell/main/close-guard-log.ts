// FR-107 終了確認ガードの診断ログ文言。`close-guard.ts` が参照し、そこから再エクスポートする。
//
// 診断ログのファイルにだけ出力する文言であり、画面には表示しない。
// そのため文言の表の規則（開発ガイド §5.99）の対象から除外している（`scripts/ui-text-rule.mjs` の
// 除外一覧）。内容は `close-guard.ts` に置いていたものを一字一句変えずに移動した。

/** ログ文言（診断ログに出る単一の真実源）。 */
export const CLOSE_GUARD_LOG = {
  requested: '[close-guard] 終了要求: レンダラへ未保存確認を照会します',
  acked: '[close-guard] 未保存確認の購読者を確認しました（判定を待ちます）',
  duplicate: '[close-guard] 終了要求が重複したため無視しました（未保存確認の応答待ち）',
  allowed: '[close-guard] 未保存確認が許可されたため閉じます',
  blocked: '[close-guard] 未保存確認が中止を選んだため閉じません',
  // 所見1 HIGH: ACK が来ない場合、「購読者不在」か「動作しているが応答不能（フリーズ）」かは
  // 区別できない。自動では閉じず、ネイティブ確認ダイアログを表示する。
  unresponsivePrompting:
    '[close-guard] レンダラが応答しない（ACK なし）ため終了確認ダイアログを提示します',
  unresponsiveQuit: '[close-guard] 応答なしの確認でユーザーが終了を選んだため閉じます',
  unresponsiveCancelled:
    '[close-guard] 応答なしの終了確認がキャンセルされたため閉じません（次の操作で再照会します）',
  unresponsiveStale:
    '[close-guard] 応答なし確認ダイアログの後着選択を無視しました（ACK 到着 / 状態変化で失効）',
  rendererReloading:
    '[close-guard] 照会中にレンダラが再読み込みを開始したため確認を中止しました（次の操作で再照会します）',
  staleVerdict: '[close-guard] 失効した終了確認の応答を無視しました',
  invalidVerdict: '[close-guard] 不正な形式の終了確認の応答を無視しました',
  rendererGone: '[close-guard] レンダラが応答不能のため未保存確認を省略して閉じます',
  // 所見3: 要求を発行した webContents 以外からの応答（sender 不一致）。
  // 単一ウィンドウの現行アプリでは防御的措置として、別 webContents による要求 ID の詐称を拒否する。
  senderMismatch:
    '[close-guard] 要求元と異なる webContents からの応答を無視しました（sender 不一致）',
  forceAllowed: '[close-guard] 終了確認を強制的に省略します: ',
  prefsWaitTimedOut: '[close-guard] 終了前のアプリ設定の書き込み待機が時間切れになりました。',
} as const;
