// B592: 所属変更の確認の画面は、何が起きるかの説明を確定のボタンのすぐ上に固定し、選ぶ部分だけを巻き取る。
//
// jsdom はレイアウトを計算しないので、ここでは「重ねずに縦へ並べる」構造を、CSS の宣言と DOM の並びで固定する
// （`property/property-layout.test.ts` と同じ作法。教訓 5.61）。実寸は `e2e/b592-reparent-preview-fixed.spec.ts` が測る。

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { aggregate, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { asFeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { readSourceText } from '../../test-support/read-source-text';

import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';

const here = dirname(fileURLToPath(import.meta.url));
const css = readSourceText(resolve(here, 'reparent.css'));

// CSS のコメントの中や、消された宣言を拾わないように CSSOM から規則を読む。
// 実寸を計算する検査ではない。規則を読むための style は、その場で外す。
function styleRules(source: string): readonly CSSStyleRule[] {
  const style = document.createElement('style');
  style.textContent = source;
  document.head.append(style);
  try {
    if (style.sheet === null) throw new Error('CSS stylesheet not found');
    return Array.from(style.sheet.cssRules).filter(
      (rule): rule is CSSStyleRule => rule.type === CSSRule.STYLE_RULE,
    );
  } finally {
    style.remove();
  }
}

const rules = styleRules(css);

function ruleBody(selector: string): readonly CSSStyleDeclaration[] {
  const bodies = rules.filter((rule) => rule.selectorText === selector).map((rule) => rule.style);
  if (bodies.length === 0) throw new Error(`CSS rule not found: ${selector}`);
  return bodies;
}

/** 同じセレクタの規則が複数あれば、後の宣言と !important を優先する。 */
function decl(bodies: readonly CSSStyleDeclaration[], prop: string): string | undefined {
  let value: string | undefined;
  let important = false;
  for (const body of bodies) {
    const next = body.getPropertyValue(prop).trim().replace(/\s+/g, ' ');
    const nextImportant = body.getPropertyPriority(prop) === 'important';
    if (next !== '' && (!important || nextImportant)) {
      value = next;
      important = nextImportant;
    }
  }
  return value;
}

describe('B592: 画面は「題／選ぶ部分／説明と断り／確定の列」を重ねずに縦へ並べる', () => {
  it('入れ物は縦の flex で、選ぶ部分だけが残りの高さを取って巻き取る', () => {
    const dialog = ruleBody('.reparent-options-dialog');
    expect(decl(dialog, 'display')).toBe('flex');
    expect(decl(dialog, 'flex-direction')).toBe('column');

    const body = ruleBody('.reparent-options-dialog__body');
    expect(decl(body, 'flex')).toBe('1 1 auto');
    expect(decl(body, 'overflow-y')).toBe('auto');
    // 説明が長くても、選ぶ部分に操作する高さを残す（0 まで縮めない）。
    const minHeight = decl(body, 'min-height') ?? '';
    expect(minHeight).toMatch(/^\d+(?:\.\d+)?px$/);
    expect(Number.parseFloat(minHeight)).toBeGreaterThanOrEqual(84);
  });

  it('題・説明・断り・進み具合・確定の列は縮まない', () => {
    for (const name of ['header', 'preview', 'message', 'progress', 'footer']) {
      expect(decl(ruleBody(`.reparent-options-dialog__${name}`), 'flex'), name).toBe('0 0 auto');
    }
  });

  it('説明が長いときは説明の中を巻き取り、選ぶ部分を押し出さない', () => {
    const preview = ruleBody('.reparent-options-dialog__preview');
    expect(decl(preview, 'max-height')).toBe('40vh');
    expect(decl(preview, 'overflow-y')).toBe('auto');
  });
});

describe('B592: 説明は、巻き取る部分の外の、確定の列のすぐ上にある', () => {
  function world(): readonly Feature[] {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const lone = leafTile('lone', 40, 0, 10, 10);
    return [aggregate('agg'), a.feature, lone.feature];
  }

  it('選ぶ部分は巻き取る部分の中、説明・断り・確定の列はその後ろに並ぶ', () => {
    render(
      <ReparentOptionsDialog
        at={timePointYear(1200)}
        features={world()}
        plan={{ movedIds: [asFeatureId('lone')], dropped: [] }}
        initialChoice={REPARENT_CHOICE.Existing}
        initialParentId={asFeatureId('agg')}
        eligibility={() => null}
        message="断りの文"
        committing
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const dialog = screen.getByTestId('reparent-options-dialog');
    const body = screen.getByTestId('reparent-options-body');
    const preview = screen.getByTestId('reparent-preview');
    const footer = screen.getByTestId('reparent-options-cancel').closest('footer')!;

    expect(body.parentElement).toBe(dialog);
    expect(body.contains(screen.getByTestId('reparent-options-parent'))).toBe(true);
    for (const el of [preview, screen.getByTestId('reparent-options-message'), screen.getByTestId('reparent-commit-progress'), footer]) {
      expect(body.contains(el)).toBe(false);
      expect(el.parentElement).toBe(dialog);
    }
    // 並びは、巻き取る部分 → 説明 → 断り・進み具合 → 確定の列。
    const order = [...dialog.children];
    expect(order.indexOf(body)).toBeLessThan(order.indexOf(preview));
    expect(order.indexOf(preview)).toBeLessThan(order.indexOf(footer));
    expect(order.at(-1)).toBe(footer);
  });
});
