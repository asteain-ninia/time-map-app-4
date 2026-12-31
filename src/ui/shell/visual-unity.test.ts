// @vitest-environment jsdom
// 見た目の統一（増分 8E 後半 / N-24・N-25・N-26・N-28）を CSS の宣言で固定する。
//
// jsdom はレイアウトも CSS の適用も持たないので、ここで見るのは **宣言があること**だけ（教訓 5.49 の 1 段目）。
// 実寸は `e2e/inc8e-visual-unity.spec.ts` が見る（2 段目）。
//
// 守りたい形: ボタンと見出しの土台を `:where()` で 1 か所に置き、部品の側は違うところだけを書く。
// 土台が無くなるとブラウザ既定の `1.6px outset` の系統が戻り、もう 1 色の青を書くと「押されている青」が
// また 2 色になる。

import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readSourceText } from '../../test-support/read-source-text';
import { allStyleRules, decl, declarationNames, readCssRules, ruleBody as cssRuleBody, styleRules } from '../../test-support/css-rules';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(here, '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

// 全ファイルから禁止された直値を探す 2 件は従来どおり、注釈を除いたテキスト全体を対象にする。
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const allCss = cssFiles(uiRoot).map((path) => {
  const source = readSourceText(path);
  return { path, css: stripComments(source), rules: readCssRules(source) };
});

function cssIn(filename: string): readonly CSSRule[] {
  const entry = allCss.find(({ path }) => path.endsWith(filename));
  if (entry === undefined) throw new Error(`CSS file not found: ${filename}`);
  return entry.rules;
}
const shellCss = cssIn('shell.css');
const ruleBody = (selector: string, rules = shellCss) => cssRuleBody(rules, selector);

/** 全部の CSS の宣言（@media の中の規則も拾う）。 */
const rulesWithPaths = allCss.flatMap(({ path, rules }) =>
  allStyleRules(rules).map((rule) => ({
    path,
    selector: 'selectorText' in rule ? rule.selectorText : rule.keyText,
    body: [rule.style],
  })),
);
const allRules = () => rulesWithPaths;

describe('設計変数', () => {
  it('高さは 3 段、文字は 4 段で 1 か所に置く', () => {
    const root = ruleBody(':root');
    expect(decl(root, '--control-h-sm')).toBe('24px');
    expect(decl(root, '--control-h')).toBe('28px');
    expect(decl(root, '--control-h-lg')).toBe('32px');
    expect(decl(root, '--font-size-title')).toBe('16px');
    expect(decl(root, '--font-size-heading')).toBe('13px');
    expect(decl(root, '--font-size-body')).toBe('12px');
    expect(decl(root, '--font-size-small')).toBe('11px');
  });
});

describe('バックアップの一覧の行の高さ', () => {
  it('見出しと同じ 32px の変数を使い、行の規則で上書きしない', () => {
    const css = cssIn('file-ops.css');
    expect(decl(ruleBody('.backup-dialog__head,\n.backup-row', css), 'min-height')).toBe(
      'var(--control-h-lg)',
    );
    expect(decl(ruleBody('.backup-row', css), 'min-height')).toBeUndefined();
  });
});

describe('ボタンの土台（N-24 / N-26 / N-28）', () => {
  it('土台は詳細度 0 で、変数だけから見た目を決める', () => {
    const base = ruleBody(':where(button)');
    expect(decl(base, 'min-height')).toBe('var(--control-h)');
    expect(decl(base, 'font-size')).toBe('var(--font-size-body)');
    expect(decl(base, 'color')).toBe('var(--c-text)');
    expect(decl(base, 'background')).toBe('var(--c-surface)');
    expect(decl(base, 'border')).toBe('1px solid var(--c-border-strong)');
    expect(decl(base, 'border-radius')).toBe('var(--radius)');
    expect(decl(base, 'white-space')).toBe('nowrap');
  });

  it('「押されている」は土台の 1 色', () => {
    const pressed = ruleBody(":where(button[aria-pressed='true'])");
    expect(decl(pressed, 'background')).toBe('var(--c-accent)');
    expect(decl(pressed, 'border-color')).toBe('var(--c-accent)');
  });

  it('もう 1 色の青（#1565c0）と、消した独自の取りやめの色を CSS に書かない', () => {
    const offenders = allCss
      .filter(({ css }) => /#1565c0|#0d47a1|#eceff1/i.test(css))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('板の確定の列は折り返してよい（文字ではなくボタンごと次の行へ送る）', () => {
    const group = styleRules(shellCss).find((rule) =>
      /^:where\([^)]*\)$/.test(rule.selectorText) &&
      rule.selectorText.includes('.unsaved-dialog__choices') &&
      declarationNames(rule.style).length === 1,
    );
    expect(group, '確定の列の flex-wrap の規則').toBeDefined();
    const selector = group?.selectorText ?? '';
    expect(decl(ruleBody(selector), 'flex-wrap')).toBe('wrap');
    const list = (selector.slice(7, -1)).split(',').map((part) => part.trim());
    expect(list).toEqual(
      expect.arrayContaining([
        '.unsaved-dialog__choices',
        '.settings-dialog__footer',
        '.conflict-dialog__actions',
        '.knife-dialog__footer',
      ]),
    );
  });
});

describe('無効の見え方（土台の 1 か所）', () => {
  it('土台が色の組を持ち、透明度を重ねない', () => {
    const root = ruleBody(':root');
    expect(decl(root, '--c-disabled-text')).toBe('var(--c-text-muted)');
    expect(decl(root, '--c-disabled-bg')).toBe('var(--c-panel)');
    const base = ruleBody('html button:disabled');
    expect(decl(base, 'color')).toBe('var(--c-disabled-text)');
    expect(decl(base, 'background')).toBe('var(--c-disabled-bg)');
    expect(decl(base, 'border-color')).toBe('var(--c-disabled-border)');
    expect(decl(base, 'opacity')).toBeUndefined();
  });

  it('部品の無効の規則は、地を透明にするだけ（色も透明度も書かない）', () => {
    const offenders = allRules()
      .filter(({ selector }) => /:disabled(?!\))/.test(selector.replace(/:not\(:disabled\)/g, '')))
      .filter(({ selector }) => !selector.startsWith('html '))
      .filter(({ body }) => ['opacity', 'color', 'border-color', 'cursor'].some((n) => decl(body, n) !== undefined))
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it('無効な入力欄も同じ組で、Chromium の select の 0.7 を消す', () => {
    const rule = styleRules(shellCss).find(({ selectorText }) => selectorText.startsWith('html :is(input'));
    expect(rule, '入力欄の無効の規則').toBeDefined();
    const body = ruleBody(rule?.selectorText ?? '');
    expect(decl(body, 'color')).toBe('var(--c-disabled-text)');
    expect(decl(body, 'opacity')).toBe('1');
  });
});

describe('押された状態の色の組（教訓 5.104）', () => {
  /** 地が薄い色で、文字は部品の暗い色のままでよい規則（コントラストは E2E が測る）。 */
  const LIGHT_BACKGROUND = new Set([
    "html button[aria-pressed='true']:disabled",
    ".parent-tree__pick[aria-selected='true']",
    '.knife-choice--selected',
    '.anchor-list__row--selected',
  ]);

  it('押された・選ばれた状態で地を変えるなら、文字の色も一緒に書く', () => {
    const offenders = allRules()
      .filter(({ selector }) => /\[aria-(pressed|selected)='true'\]|--selected/.test(selector))
      .filter(({ body }) => decl(body, 'background') !== undefined || decl(body, 'background-color') !== undefined)
      .filter(({ body }) => decl(body, 'color') === undefined)
      .filter(({ selector }) => !LIGHT_BACKGROUND.has(selector))
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe('右クリックメニュー', () => {
  it('窓より高いときは中でスクロールし、行はアプリバーのメニューと同じ形', () => {
    const menu = ruleBody('.context-menu');
    expect(decl(menu, 'max-height')).toBe('calc(100vh - 8px)');
    expect(decl(menu, 'overflow-y')).toBe('auto');
    const rows = ruleBody('.menubar__item,\n.context-menu__item');
    expect(decl(rows, 'width')).toBe('100%');
    expect(decl(rows, 'background')).toBe('transparent');
    expect(decl(rows, 'border')).toBe('0');
  });

  it('2 つの器はどちらも窓の中へ収める 1 本を通す（押した位置へ直接置かない）', () => {
    for (const file of ['map/MapContextMenu.tsx', 'timeline/RailContextMenu.tsx']) {
      const source = readSourceText(resolve(uiRoot, file));
      expect(source, file).toContain('useMenuInWindow(');
      expect(source, file).toContain('style={placed.style}');
      expect(source, file).not.toMatch(/position: 'fixed', left:/);
    }
  });
});

describe('板の確定の列（教訓 5.61 の形）', () => {
  it('設定とヘルプの板は本文だけがスクロールする', () => {
    const css = cssIn('help-tools.css');
    for (const name of ['help-dialog', 'settings-dialog']) {
      const box = ruleBody(`.${name}`, css);
      expect(decl(box, 'display'), name).toBe('flex');
      expect(decl(box, 'flex-direction'), name).toBe('column');
      expect(decl(box, 'overflow'), name).toBe('hidden');
      const body = ruleBody(`.${name}__body`, css);
      expect(decl(body, 'overflow-y'), name).toBe('auto');
      expect(decl(body, 'flex'), name).toBe('1 1 auto');
    }
  });
});

describe('押せる高さ', () => {
  it('所属の候補の行は行の高さいっぱいを押せる', () => {
    const css = cssIn('reparent.css');
    expect(decl(ruleBody('.parent-tree__pick', css), 'align-self')).toBe('stretch');
    expect(decl(ruleBody('.parent-tree__expand', css), 'align-self')).toBe('stretch');
  });

  it('状態行の × は行の高さいっぱい、結果に添えたボタンは 24px', () => {
    expect(decl(ruleBody('.statusbar__dismiss'), 'align-self')).toBe('stretch');
    expect(decl(ruleBody('.statusbar__action'), 'min-height')).toBe('var(--control-h-sm)');
  });
});

describe('B474: 所属変更の長い名前が板の幅を広げない', () => {
  const css = cssIn('reparent.css');

  it('板の外寸を制限し、空白のない長い文も折り返す', () => {
    // 幅と折り返しは、確認やダイアログに共通の規則（`shell.css` の `--dialog-w`）が持つ。ここで別の幅を書かない。
    expect(decl(ruleBody('.reparent-options-dialog', css), 'width')).toBeUndefined();
    const shared = styleRules(shellCss).find((rule) => decl([rule.style], 'width') === 'var(--dialog-w)');
    expect(shared?.selectorText).toContain('.reparent-options-dialog');
    const body = ruleBody(shared?.selectorText ?? '');
    expect(decl(body, 'width')).toBe('var(--dialog-w)');
    expect(decl(body, 'max-width')).toBe('92vw');
    expect(decl(body, 'overflow-wrap')).toBe('anywhere');
    for (const name of ['section', 'terminal']) {
      expect(decl(ruleBody(`.reparent-options-dialog__${name}`, css), 'min-inline-size')).toBe('0');
    }
  });

  it('同名の識別に使う長い親名・種別も縮める', () => {
    const row = ruleBody('.parent-tree__qualifier,\n.parent-tree__kind', css);
    expect(decl(row, 'flex')).toBe('0 1 auto');
    expect(decl(row, 'min-width')).toBe('0');
    expect(decl(row, 'text-overflow')).toBe('ellipsis');
    expect(decl(row, 'overflow')).toBe('hidden');
  });
});

describe('灰色の直値（B103）', () => {
  const GREYS = /#(?:555|666|777|444|333|1a1a1a|222|888|999|ddd|eee|ccc|e3e3e3|cfd8dc|fafafa|f7f7f7|5b6573)\b/i;

  it('文字・枠・地の灰色は変数から引く', () => {
    const offenders = allRules()
      .filter(({ selector }) => selector !== ':root')
      .filter(({ body }) => body.some((style) => GREYS.test(style.cssText)))
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it('板の地は白の直値で書かない', () => {
    const offenders = allRules()
      .filter(({ selector }) => /-dialog$/.test(selector) || selector === '.draggable-panel')
      .filter(({ body }) => (decl(body, 'background') ?? '').startsWith('#'))
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe('板の器（N-19 / N-20）', () => {
  /** 変数の定義そのものと、板でない小さな吹き出し（検索して移動の候補）は外す。 */
  const isBoard = (selector: string): boolean => /-dialog$/.test(selector) || selector === '.draggable-panel';

  it('板の角丸と影は変数から引く（角丸 8px の板と 12px の板を作らない）', () => {
    const boards = allRules().filter(({ selector }) => isBoard(selector));
    expect(boards.length).toBeGreaterThan(5);
    const offenders = boards
      .filter(({ body }) => decl(body, 'box-shadow') !== undefined || decl(body, 'border-radius') !== undefined)
      .filter(
        ({ body }) => decl(body, 'border-radius') !== 'var(--radius-dialog)' || decl(body, 'box-shadow') !== 'var(--shadow-dialog)',
      )
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it('暗幕は 1 色', () => {
    const offenders = allRules()
      .filter(({ selector }) => /-backdrop$/.test(selector))
      .filter(({ body }) => decl(body, 'background') !== 'var(--c-backdrop)')
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe('余白の体系（N-26）', () => {
  // 4 / 6 / 8 / 10 / 12 / 16 と、詰まった行の 1 / 2 と、0。
  const SCALE = new Set(['0', '1', '2', '4', '6', '8', '10', '12', '16']);

  it('余白の宣言は体系の値か変数だけを使う', () => {
    const offenders: string[] = [];
    for (const { path, selector, body } of allRules()) {
      for (const style of body) {
        for (const name of declarationNames(style).filter((n) => /^(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)?$/.test(n))) {
          const value = style.getPropertyValue(name);
          for (const px of value.matchAll(/(-?)(\d+(?:\.\d+)?)px/g)) {
            if (!SCALE.has(px[2] ?? '')) offenders.push(`${path}: ${selector} ${name} ${value}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('升目とラジオ（N-26）', () => {
  it('土台は 24×24 の当たり判定で、透明な枠と負の余白で見た目を 16×16 にする', () => {
    const base = ruleBody(":where(input[type='checkbox'], input[type='radio'])");
    expect(decl(base, 'appearance')).toBe('none');
    expect(decl(base, 'width')).toBe('24px');
    expect(decl(base, 'height')).toBe('24px');
    expect(decl(base, 'border')).toBe('4px solid transparent');
    expect(decl(base, 'margin')).toBe('-4px -1px -4px -4px');
  });

  it('一覧の印の升目も土台の寸法のまま', () => {
    expect(decl(ruleBody('.ledger__mark'), 'width')).toBeUndefined();
    expect(decl(ruleBody('.ledger__mark'), 'margin')).toBeUndefined();
  });

  it('部品の規則で升目の寸法を上書きしない', () => {
    const offenders = allRules()
      .filter(({ selector }) => /type='(?:checkbox|radio)'/.test(selector) && !selector.includes(':where('))
      .filter(({ selector }) => !selector.includes(':not('))
      .filter(({ body }) => decl(body, 'width') !== undefined || decl(body, 'height') !== undefined)
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe('文字の大きさの直値', () => {
  it('補助の文字は変数から引く（11px を直に書かない）', () => {
    const offenders = allCss.filter(({ css }) => /font-size:\s*11px/.test(css)).map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('ボタンの文字の大きさを `font: inherit` で親（13px）から受けない', () => {
    // 部品の規則で `font: inherit` だけを書くと、親の 13px に戻って土台の 12px と混ざる（B103）。`font: inherit` は
    // 行の高さも親から受けるので残し、大きさを続けて書く。入力欄は別なので、ボタンだけを見る。
    const offenders = allRules()
      .filter(({ selector }) => /(^|[\s,>])button\b|__button\b|__item\b|__mode\b|__name\b|__panel-title\b/.test(selector))
      .filter(({ selector }) => !selector.startsWith(':where'))
      .filter(({ body }) => decl(body, 'font') === 'inherit' && decl(body, 'font-size') === undefined)
      .map(({ path, selector }) => `${path}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it('10px のボタンは一覧の種別（56px の枠に種別名を入れる）だけ', () => {
    const offenders = allRules()
      .filter(({ body }) => decl(body, 'font-size') === '10px' && decl(body, 'cursor') === 'pointer')
      .map(({ selector }) => selector);
    expect(offenders.sort()).toEqual(['.ledger__kind']);
  });
});

describe('メニューの中身（教訓 5.105）', () => {
  it('overflow: hidden のアプリバーを抜けるように fixed で置く', () => {
    expect(decl(ruleBody('.app-shell__menubar'), 'overflow')).toBe('hidden');
    const list = ruleBody('.menubar__items');
    expect(decl(list, 'position')).toBe('fixed');
    expect(decl(list, 'top')).toBe('var(--shell-appbar-h)');
    // 項目の多いメニューが、低い窓の下へはみ出して押せなくならない。
    expect(decl(list, 'max-height')).toBe('calc(100vh - var(--shell-appbar-h) - 4px)');
    expect(decl(list, 'overflow-y')).toBe('auto');
  });
});

describe('見出しの土台（N-25）', () => {
  it('h1〜h6 に規則があり、大きさは変数から引く', () => {
    expect(decl(ruleBody(':where(h1, h2)'), 'font-size')).toBe('var(--font-size-title)');
    expect(decl(ruleBody(':where(h3)'), 'font-size')).toBe('var(--font-size-heading)');
    expect(decl(ruleBody(':where(h4, h5, h6)'), 'font-size')).toBe('var(--font-size-body)');
    for (const selector of [':where(h1, h2)', ':where(h3)', ':where(h4, h5, h6)']) {
      expect(decl(ruleBody(selector), 'margin'), selector).toMatch(/^0 0 \d+px$/);
      expect(decl(ruleBody(selector), 'font-weight'), selector).toBe('600');
    }
  });

  it('板の題（*-dialog__title）に大きさの直値を書かない', () => {
    const offenders: string[] = [];
    for (const { path, selector, body } of allRules()) {
      if (!selector.includes('-dialog__title')) continue;
      const size = decl(body, 'font-size');
      if (size !== undefined && !size.startsWith('var(')) {
        offenders.push(`${path}: ${selector} ${size}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
