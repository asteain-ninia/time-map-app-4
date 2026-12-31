import type { Locator } from '@playwright/test';

/**
 * `indicator` に `text` が出た DOM の更新のその場で Ctrl+Z を届ける仕掛けを付ける。届けたら
 * `data-accepted-point` が付く。外から鍵盤を押すと更新の後になるので、同期で送る。
 */
export async function undoWhenTextAppears(indicator: Locator, text: string): Promise<void> {
  await indicator.evaluate((el, expected) => {
    const observer = new MutationObserver(() => {
      if (!el.textContent?.includes(expected)) return;
      observer.disconnect();
      el.setAttribute('data-accepted-point', '1');
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
      }));
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
  }, text);
}
