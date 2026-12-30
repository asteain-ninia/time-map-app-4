// 右クリックメニューの、無効の項目の理由の文。

import { CONTEXT_MENU_ITEM_MESSAGES } from './item-messages';
import { DISABLE_REASON, DISABLE_REASON_MESSAGE, type DisableReason } from './items';

/** 無効の理由の文を返す。`monthDay` は {@link ContextMenuModel.monthDay}。 */
export function disableReasonMessage(reason: DisableReason, monthDay?: string): string {
  if (reason === DISABLE_REASON.AnchorAlreadyAtThisYear && monthDay !== undefined) {
    return CONTEXT_MENU_ITEM_MESSAGES.disabledAnchorAlreadyOn(monthDay);
  }
  return DISABLE_REASON_MESSAGE[reason];
}
