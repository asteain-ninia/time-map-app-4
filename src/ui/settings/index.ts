// UI layer (U38 / settings): public barrel for the settings dialog + confirm flow.
//
// The modal (FR-109 / FR-110), the draft/validate/confirm hook (the調停層), the
// PURE validation + draft→commit diff, and the centralised
// Japanese strings. ui → domain / ui-state only (lint-enforced); the settings
// TRUTH, classification and notification stay in U16's store (技術方針 2.5 /
// 2.13, 教訓 5.19).

export {
  SettingsDialog,
  type SettingsDialogProps,
} from './SettingsDialog';

export { type SettingsStorePort } from './useSettingsDialog';

// 増分 8D: 保存とバックアップ（自動保存の間隔・世代数。アプリ側の設定ファイルを読み書きする）。
export { type BackupSettingsPort } from './useBackupSettings';

export { PROJECT_FIELD_STRINGS } from './strings';
