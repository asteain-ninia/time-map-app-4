// ファイル操作の公開口。

export { buildEmptyProject } from './save-context';

export {
  type SupplyZoomRange,
  type WindowCloseHook,
  type FileDropHandlers,
  type DropTargetHook,
  type BasemapReplaceHook,
  FileOpsController,
} from './FileOpsController';

export {
  closeVerdictWithoutGuard,
  wireWindowCloseBridge,
} from './close-bridge';
