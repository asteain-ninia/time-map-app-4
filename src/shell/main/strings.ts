// メインプロセスが画面に表示する文言。`src/ui/**` を読み込めないので、ここに置く。計算は呼び出し
// 側で行い、ここでは値を埋め込むだけにする。

export const SHELL_MAIN_STRINGS = {
  imageFilterName: '画像',
  // --- 応答が無いときの OS の確認ダイアログ（index.ts） ---
  unresponsiveCancel: 'キャンセル',
  unresponsiveQuit: '終了する',
  unresponsiveTitle: 'アプリが応答していません',
  unresponsiveMessage: 'アプリが応答していません。',
  unresponsiveDetail: '未保存の変更があれば失われる可能性があります。終了しますか？',

  // 読み込みと世代（ipc-handlers.ts）。
  readFailed: 'ファイルの読み込みに失敗しました。',
  unknownBackup:
    '選択したバックアップの世代は一覧に見つかりませんでした。「バックアップから開く」からもう一度選んでください。',
  backupGone:
    '選択したバックアップの世代のファイルが見つかりませんでした（一覧を表示した後に削除または名前変更された可能性があります）。現在開いている内容はそのままです。',

  // 保存する中身の検査（ipc-handlers.ts の validateSaveRequest）。
  saveRequestInvalid: '保存要求の形式が不正です。',
  baseMapTooLarge: 'ベースマップの画像が大きすぎるため、保存できません。小さい画像に変更してください。',
  saveDataInvalid: '保存データの検証に失敗しました。お手数ですが開発者へ報告してください。',
  manifestTooLarge: 'プロジェクトデータが大きすぎるため保存できません。',
  projectTooLarge: 'プロジェクト全体のサイズが大きすぎるため保存できません。',
  saveFailed: (reason: string): string => `${reason}。`,
  /** 保存に失敗したとき、元のエラーの文を添えて診断ログにだけ書く。 */
  logSaveFailed: '保存に失敗しました。',

  // バックアップ（ipc-handlers.ts）。診断ログにだけ書く。
  logFirstBackupNotCreated: '上書きの前に、元のファイルのバックアップを作成できませんでした。',
  logBackupNotCreated: '保存はできましたが、バックアップを作成できませんでした。',
  logBackupNotPruned: '保存とバックアップの作成はできましたが、古いバックアップを削除できませんでした。',

  // 受け止められなかったエラーの知らせ（process-error-log.ts）。
  uncaughtTitle: '予期しないエラーが発生しました',
  uncaughtMessage:
    'アプリの内部で予期しないエラーが発生しました。操作は続けられますが、正しく動作しない可能性があります。' +
    '未保存の変更がある場合は、［名前を付けて保存］で別のファイルに保存してから、アプリを再起動してください。',

  // 起動の準備に失敗したときの知らせと記録（index.ts）。
  startupFailureTitle: 'アプリを起動できませんでした',
  startupFailureMessage: '起動準備で問題が起きたため、終了します。もう一度起動しても開けない場合は、開発者へ報告してください。',
  logStartupFailure: 'アプリの起動準備で想定外のエラーが発生しました。',

  // 受け止められなかったエラー（process-error-log.ts）。診断ログにだけ書く。
  logMainException: 'メインプロセスで想定外のエラーが発生しました。',
  logMainRejection: 'メインプロセスの非同期処理で想定外のエラーが発生しました。',
  logRendererGone: '画面側のプロセスが停止しました。',

  // 設定（ipc-handlers.ts）。
  prefsWriteRefused: '設定を書き込めませんでした。',
  /** 設定の書き込みに失敗したとき、元のエラーメッセージを添えて診断ログにだけ書く。 */
  logPrefsWriteFailed: '設定の書き込みに失敗しました。',
} as const;
