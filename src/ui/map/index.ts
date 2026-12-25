// UI 層（U18 / 地図ウィジェット）の公開バレル。
//
// 経度シフトウィジェット（FR-12）とグリッド ON/OFF のクイック切り替え（FR-13）を提供する。
// 経度シフトは表示とコールバック駆動の React コンポーネントで、グリッドの切り替えはストアに接続した
// React コンポーネントである。単一の真実源である中心経度やグリッドのプロジェクト設定は U16 の
// ストアにあり、ズームに応じたシフト変換はここではなくドメインまたは配線層で 1 回だけ適用する
// （教訓 5.16）。グリッドの全設定（間隔・色・不透明度・表示。
// FR-13 / FR-109）は SettingsDialog で編集する。以前あった単独の GridSettingsPanel は一度も
// マウントされていなかったため削除した（教訓 5.7: 同じデータに対する未接続の重複 UI を残さない）。

export {
  LongitudeShiftControl,
  type LongitudeShiftControlProps,
} from './LongitudeShiftControl';

export {
  GlobalDepthControl,
  type GlobalDepthControlProps,
} from './GlobalDepthControl';

// FR-13 グリッド ON/OFF: 上部バーのグリッド表示クイック切り替え（ストア接続済み）。
export {
  GridToggleControl,
  GRID_TOGGLE_STRINGS,
  type GridToggleControlProps,
} from './GridToggleControl';

// U40: 中央の地図におけるモード対応のポインター振り分けとパン・ズーム（FR-09）。
//
// 純粋な判定・しきい値ロジック（`decideDispatch`、ドラッグしきい値、パン判定表）、純粋なパン計算、
// 依存ポート、および命令的な `PointerDispatcher` の接続層を公開する。
// カメラとズームの計算は U17 に、カメラの状態は U16 に委譲しており、このバレルは振り分け規則のみを
// 公開する（受け入れ基準 7 / 8）。
export {
  POINTER_BUTTON,
  type PointerButton,
  pointerButtonFromCode,
  panStartsFor,
  DISPATCH_TARGET,
  type DispatchTarget,
  type DispatchInput,
  decideDispatch,
  DRAG_THRESHOLD_PX,
  screenDistanceSq,
  exceedsDragThreshold,
} from './dispatch';

export { type PanReference, panCameraTo } from './pan';

export {
  type CameraPort,
  type HitTester,
  type SelectionPort,
  type EditSessionPort,
  type AddPort,
  type ContextMenuPort,
  type PointerCaptureTarget,
  type PointerModifiers,
  type MapCameraInput,
  NO_MODIFIERS,
  EMPTY_HIT_TESTER,
  NOOP_SELECTION_PORT,
  NOOP_ADD_PORT,
  NOOP_CONTEXT_MENU_PORT,
  NOOP_MAP_CAMERA_INPUT,
} from './ports';

export {
  type NormalizedPointer,
  type NormalizedWheel,
  type PointerDispatcherOptions,
  PointerDispatcher,
  buttonFromButtonsMask,
} from './PointerDispatcher';

// U24 の完了トリガー配線: ポインター入力から U24 のドラッグセッション（`beginDrag` / `updateDrag` /
// `confirmRelease`）を駆動する具体的な `EditSessionPort` 実装。
// 確定処理が UI から到達可能になるようにする（受け入れ基準 9 / 教訓 5.7）。
export {
  type EditSessionAdapterDeps,
  createEditSessionPort,
} from './edit-session-adapter';
