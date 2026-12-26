// U15: shell 層 I/O の公開エントリーポイント。`.gimoza` ZIP の読み書きアダプター、
// アトミック書き込み、世代バックアップ、自動保存スケジューラ、読み込みアダプター（Zod 境界）、
// 保存パイプラインをまとめて再公開する。永続化 I/O の公開範囲を 1 つの変更単位にそろえるためである
// （教訓 5.31）。

export { MANIFEST_ENTRY, BASEMAP_ENTRY } from './entry-paths';

export {
  buildTmap,
  buildTmapAsync,
  deflateInThreadPool,
  readTmap,
  countFeaturesInTmap,
  countManifestFeatures,
  type Deflate,
  type TmapContents,
  type SerializedTmap,
  type ExtractedTmap,
  type ReadTmapResult,
} from './tmap';

export {
  nodeFsOps,
  tempPathFor,
  atomicWrite,
  type FsOps,
  type AtomicWriteResult,
} from './atomic';

export {
  DEFAULT_MAX_GENERATIONS,
  backupName,
  backupKeyOf,
  compareBackupNames,
  selectBackupsToDelete,
  nextSequence,
  runBackup,
  backupBeforeFirstOverwrite,
  listBackupGenerations,
  describeBackups,
  countBackups,
  countBackupFeatures,
  memoizedFeatureCount,
  parseBackupFileName,
  type BackupFileStat,
  type BackupFsOps,
  type BackupResult,
  type BackupGeneration,
  type BackupInspectPorts,
  type DescribedBackup,
} from './backup';

export {
  DEFAULT_AUTO_SAVE_INTERVAL_MS,
  realTimerPort,
  createAutoSaveScheduler,
  type TimerPort,
  type AutoSaveScheduler,
} from './autosave';

export { loadTmapBytes } from './load';

export { saveTmap, type SaveEnv, type SaveTmapResult } from './save';

export {
  DIAGNOSTIC_LOG_PREFIX,
  DIAGNOSTIC_LOG_EXT,
  DEFAULT_DIAGNOSTIC_LOG_GENERATIONS,
  MAX_LOG_LEVEL_CHARS,
  MAX_LOG_MESSAGE_CHARS,
  MAX_LOG_CONTEXT_VALUE_CHARS,
  MAX_LOG_LINE_BYTES,
  MAX_LOG_FILE_BYTES,
  DIAGNOSTIC_LOG_FILE_CAP_MESSAGE,
  nodeDiagnosticLogFs,
  diagnosticLogFileName,
  formatDiagnosticLogLine,
  normalizeDiagnosticLogRecord,
  capDiagnosticLogLine,
  diagnosticLogDateKey,
  selectDiagnosticLogsToDelete,
  appendDiagnosticLog,
  pruneDiagnosticLogs,
  type DiagnosticLogFs,
  type DiagnosticLogEnv,
} from './diagnostic-log';

export {
  APP_PREFS_FILE,
  nodeAppPrefsFs,
  appPrefsPath,
  parseAppPrefs,
  mergeAppPrefs,
  readAppPrefs,
  serialAppPrefsWriter,
  type SerialAppPrefsWriter,
  writeAppPrefs,
  type AppPrefsFs,
  type AppPrefsEnv,
  type AppPrefsFileWriteResult,
} from './app-prefs';
