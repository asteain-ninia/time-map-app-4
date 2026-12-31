// 右クリックメニューの公開窓口。

export {
  MENU_TOOL_KIND,
  type MenuToolKind,
  FLOW_KIND,
  FEATURE_KIND,
  type SharedVertexLookup,
  sharedLookupFromSet,
  type FeatureKindLookup,
  featureKindLookupFromMap,
  type AxisEmphasisLookup,
  NO_AXIS_EMPHASIS,
} from './contracts';

export {
  MENU_ITEM_KIND,
  type MenuItemKind,
  DISABLE_REASON,
  type ContextMenuItem,
  enabledItem,
  disabledItem,
} from './items';

export {
  type MenuPosition,
  type ComposeInput,
  MENU_TARGET_KIND,
  resolveMenuTarget,
  menuTargetFeatureId,
  NO_MENU,
  type NoMenu,
  type ContextMenuModel,
  composeContextMenu,
} from './compose';

export {
  isBlocked,
  dispatchMenuItem,
} from './dispatch';

// 押せない項目の理由の文 (FR-115).
export { disableReasonMessage } from './messages';
