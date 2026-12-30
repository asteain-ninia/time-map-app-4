// UI 層（U18 / 地図ウィジェット）の公開バレル。
//
// 経度シフトウィジェット（FR-12）とグリッド ON/OFF のクイック切り替え（FR-13）を提供する。
// 経度シフトは表示とコールバック駆動の React コンポーネントで、グリッドの切り替えはストアに接続した
// React コンポーネントである。単一の真実源である中心経度やグリッドのプロジェクト設定は U16 の
// ストアにあり、ズームに応じたシフト変換はここではなくドメインまたは配線層で 1 回だけ適用する
// （教訓 5.16）。グリッドの全設定（間隔・色・不透明度・表示。
// FR-13 / FR-109）は SettingsDialog で編集する。以前あった単独の GridSettingsPanel は一度も
// マウントされていなかったため削除した（教訓 5.7: 同じデータに対する未接続の重複 UI を残さない）。

export { LongitudeShiftControl } from './LongitudeShiftControl';

export { GlobalDepthControl } from './GlobalDepthControl';

// FR-13 グリッド ON/OFF: 上部バーのグリッド表示クイック切り替え（ストア接続済み）。
export { GridToggleControl } from './GridToggleControl';

export {
  type MapCameraInput,
  NOOP_MAP_CAMERA_INPUT,
} from './ports';
