// ファイルの読み書きの公開口。

export { deflateInThreadPool } from './tmap';

export { nodeFsOps } from './atomic';
export { nodeCopyBackup } from './backup';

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
