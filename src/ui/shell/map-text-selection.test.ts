// @vitest-environment jsdom
// 地図の上を押しても、画面の文字の選択が始まらない・広がらないこと（Shift+クリックは頂点の加除に使う）。
// 押下を受ける入力の層と、地図の上の部品を、CSS の実物で固定する。実際の選択は E2E で見る。

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { normaliseSelector, readCssRules, styleRules } from '../../test-support/css-rules';
import { readSourceText } from '../../test-support/read-source-text';

const here = dirname(fileURLToPath(import.meta.url));
const shellCss = readCssRules(readSourceText(resolve(here, 'shell.css')));

/** セレクタ列のどれかが `selector` で、`user-select: none` を宣言している規則があるか。 */
function unselectable(selector: string): boolean {
  return styleRules(shellCss).some((rule) =>
    rule.style.getPropertyValue('user-select') === 'none' &&
    normaliseSelector(rule.selectorText).split(',').includes(selector));
}

describe('地図の上では文字を選択させない', () => {
  it.each([
    '.map-area__input',
    '.add-tool__input',
    '.knife-tool__input',
    '.drill-tool__input',
    '.ring-edit-tool__input',
    '.merge-tool__input',
    '.reparent-tool__input',
    '.survey-tool__input',
  ])('押下を受ける層 %s', (selector) => {
    expect(unselectable(selector)).toBe(true);
  });

  it.each([
    '.map-view-controls',
    '.map-scale-bar',
    '.map-zoom-limit-note',
    '.vertex-candidates',
  ])('地図の上の部品 %s', (selector) => {
    expect(unselectable(selector)).toBe(true);
  });

  it.each(['.clipped-notice', '.map-area__overlay', '.map-area'])('断りの文やダイアログの文は選択できるまま: %s', (selector) => {
    expect(unselectable(selector)).toBe(false);
  });
});
