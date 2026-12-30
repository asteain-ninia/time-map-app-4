// UI layer (U39): public barrel for the file-operation UI flows + zoom limit.
//
// File operations (保存 / 名前を付けて保存 / 読み込み / D&D), the unsaved-changes
// guard (FR-107), the new-project / save-context initialisation (教訓 5.36 / FR-03),
// the load-time consistency auto-repair flow (FR-106), and the zoom-limit settings
// (FR-10). These are PURE flow/decision modules + thin handlers (受け入れ基準 7);
// the React shell wires them onto U20's menu / shortcuts / modal and U15's typed
// IPC, and supplies the zoom range to U17 via U16's store (spec §依存).

// --- save context / new-project (教訓 5.36 / FR-03 / D) ----------------------
export { buildEmptyProject } from './save-context';

export {
  type SupplyZoomRange,
  type WindowCloseHook,
  type FileDropHandlers,
  type DropTargetHook,
  type BasemapReplaceHook,
  FileOpsController,
} from './FileOpsController';

// --- FR-107 close ブリッジ: main の close 照会 → 未保存確認ガードの起動経路 -----
export {
  closeVerdictWithoutGuard,
  wireWindowCloseBridge,
} from './close-bridge';
