// U15: shell 層 I/O の公開エントリーポイント。`.gimoza` ZIP の読み書きアダプター、
// アトミック書き込み、世代バックアップ、自動保存スケジューラ、読み込みアダプター（Zod 境界）、
// 保存パイプラインをまとめて再公開する。永続化 I/O の公開範囲を 1 つの変更単位にそろえるためである
// （教訓 5.31）。

export { deflateInThreadPool } from './tmap';

export { nodeFsOps } from './atomic';

export {
  DEFAULT_AUTO_SAVE_INTERVAL_MS,
  createAutoSaveScheduler,
} from './autosave';

export { type SaveEnv } from './save';

export {
  DEFAULT_DIAGNOSTIC_LOG_GENERATIONS,
  nodeDiagnosticLogFs,
  appendDiagnosticLog,
  pruneDiagnosticLogs,
  type DiagnosticLogEnv,
} from './diagnostic-log';

export {
  nodeAppPrefsFs,
  readAppPrefs,
  serialAppPrefsWriter,
  type SerialAppPrefsWriter,
  type AppPrefsEnv,
} from './app-prefs';
