import type { Locator } from '@playwright/test';

/**
 * `indicator` に `text` が表示された DOM 更新のタイミングで、すぐに Ctrl+Z を送る仕組みを設定する。
 * 送信すると `data-accepted-point` が付く。外部からキー操作をすると更新の後になるため、同期的に
 * 送る。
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
