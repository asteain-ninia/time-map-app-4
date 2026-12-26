// U36 — 押せない右クリック項目の理由の文 (FR-115)。
//
// LAYER: pure `domain`.

import { CONTEXT_MENU_ITEM_MESSAGES } from './item-messages';
import { DISABLE_REASON, DISABLE_REASON_MESSAGE, type DisableReason } from './items';

/** Japanese copy for a grayed-out item's disable reason (FR-115). `monthDay` は {@link ContextMenuModel.monthDay}。 */
export function disableReasonMessage(reason: DisableReason, monthDay?: string): string {
  if (reason === DISABLE_REASON.AnchorAlreadyAtThisYear && monthDay !== undefined) {
    return CONTEXT_MENU_ITEM_MESSAGES.disabledAnchorAlreadyOn(monthDay);
  }
  return DISABLE_REASON_MESSAGE[reason];
}
