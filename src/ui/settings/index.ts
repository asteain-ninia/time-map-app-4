// 設定の画面の公開口。

export {
  SettingsDialog,
  type SettingsDialogProps,
} from './SettingsDialog';

export { type SettingsStorePort } from './useSettingsDialog';

// 保存とバックアップ（自動保存の間隔・世代数。アプリ側の設定ファイルを読み書きする）。
export { type BackupSettingsPort } from './useBackupSettings';

export { PROJECT_FIELD_STRINGS } from './strings';
