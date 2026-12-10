// マニュアルの録画の区間（`act`）で使う、所属変更と「選んだ地物」の欄の書き換え。`steps.ts` と同じく、
// **どれも実入力だけ**で、押した後の画面を読むだけの確かめで止める（想定と違えば、そこで落ちる）。
// `options.label` は最初の入力に付き、動画の記録（`<名前>.json`）に残る。
//
// 次の見本の班へ（手本は `04-mali-federation.spec.ts` と `05-newfoundland.spec.ts`）:
//   - 所属変更は、一覧の印 `markInLedger` → 道具 `pickTool(ctx, 'edit.reparent')` → `openReparentOptions`
//     （［所属変更を確定］で板を開く）→ 板の中の枝を選んで `confirmReparent`（［所属を変える］）。確定すると
//     一覧の印は自動で外れ、移した地物が選ばれたままになる（2026-12-10 の実測）。
//   - 属性の書き換えは `typeIntoProperty`（右の欄を巻いて欄を見せてから打つ）→ `saveProperty`（保存の
//     ボタンの文を確かめてから押す）。
//   - 集約地物の下の面は、地図で押すと集約地物が選ばれる（表示の深さが既定の 0 のとき）ので、一覧の行で選ぶ。
//     選ぶと地図がその面に寄る（アプリの動き）。後で地図で押す点は、寄った後の地図に入る所にする。
//   - 上の帯の［深さ］を 1 にして下の面を地図で選ぶ案は採らない。深さ 1 で下の面を選ぶと、上位領域の
//     集約地物が灰色の 1 つの面で上に描かれて、選んだ面が隠れる（2026-12-10 の実測。見本 04 の 1958 年の
//     セネガル共和国。アプリの不具合として報告した）。

import { expect, type Locator } from '@playwright/test';

import { LEDGER_STRINGS } from '../../src/ui/discovery/strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';

import type { ScenarioContext, StepOptions } from './recorder';

/** 左の道具の列の 1 つを押す（`edit.select`・`edit.reparent` など。`src/ui/shell/tools.ts` の id）。 */
export async function pickTool(ctx: ScenarioContext, toolId: string, options?: StepOptions): Promise<void> {
  const tool = ctx.page.getByTestId(`tool-${toolId}`);
  await ctx.click(tool, options);
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
}

/**
 * 一覧の行の頭の升目（「〔名前〕 を対象にする」）を押して印を付ける。行が一覧の見えている所に無ければ、
 * 先に一覧をホイールで送る。押した後の「対象 n 件」を確かめる。
 *
 * 送るときに見るのは行の名前（高さ 18px）で、升目（24px）ではない。最後の行の升目は、一覧を一番下まで
 * 送っても欄の下の端から余白 4px の内に収まらないことがある（2026-12-10 の実測: 印の帯が出て一覧が 79px に縮んだ後の、3 行目の升目）。
 */
export async function markInLedger(
  ctx: ScenarioContext,
  featureId: string,
  markedCount: number,
  options?: StepOptions,
): Promise<void> {
  const mark = ctx.page.getByTestId(`ledger-mark-${featureId}`);
  await ctx.scrollUntilVisible(ctx.page.getByTestId(`feature-list-item-${featureId}`), ctx.page.getByTestId('ledger-scroller'));
  await ctx.click(mark, options);
  await expect(mark).toBeChecked();
  await expect(ctx.page.getByTestId('ledger-marked-count')).toHaveText(LEDGER_STRINGS.markedCount(markedCount));
}

/** 所属の道具を構えた後に、上の帯の［所属変更を確定］を押して「所属を変える」の板を開く。 */
export async function openReparentOptions(ctx: ScenarioContext, options?: StepOptions): Promise<Locator> {
  await ctx.click(ctx.page.getByTestId('reparent-confirm'), options);
  const dialog = ctx.page.getByTestId('reparent-options-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * 板の下見の文（`expectedPreview`）を、板をホイールで送って見せてから、［所属を変える］を押す。
 * 板が閉じて、状態行に結果が出るまで確かめる。
 */
export async function confirmReparent(
  ctx: ScenarioContext,
  expectedPreview: readonly string[],
  options?: StepOptions & { readonly readMs?: number },
): Promise<void> {
  const { page } = ctx;
  const dialog = page.getByTestId('reparent-options-dialog');
  const preview = page.getByTestId('reparent-preview');
  await ctx.scrollUntilVisible(preview, dialog, options);
  for (const line of expectedPreview) await expect(preview).toContainText(line);
  await ctx.pause(options?.readMs ?? 3000);
  const confirm = page.getByTestId('reparent-options-confirm');
  await ctx.scrollUntilVisible(confirm, dialog);
  await ctx.click(confirm);
  await expect(dialog).toHaveCount(0);
}

/** 「選んだ地物」の欄の、名前か種別の入力欄。 */
export function propertyField(ctx: ScenarioContext, which: 'name' | 'kindLabel'): Locator {
  const label = which === 'name' ? PROPERTY_STRINGS.nameLabel : PROPERTY_STRINGS.kindLabelLabel;
  return ctx.page.getByTestId('basic-info').getByLabel(label, { exact: true });
}

/** 「選んだ地物」の欄を巻いて名前か種別の欄を見せ、中身を `text` に打ち替える。 */
export async function typeIntoProperty(
  ctx: ScenarioContext,
  which: 'name' | 'kindLabel',
  text: string,
  options?: StepOptions,
): Promise<void> {
  const field = propertyField(ctx, which);
  await ctx.scrollUntilVisible(field, ctx.page.getByTestId('property-panel-body'));
  await ctx.type(field, text, options);
}

/**
 * 欄の下の保存のボタン（［〔年〕の錨を上書き保存］か［〔年〕に錨を作って保存］）の文を確かめてから押す。
 * 状態行に `doneText` が出るまで確かめる。
 */
export async function saveProperty(
  ctx: ScenarioContext,
  expectedLabel: string,
  doneText: string,
  options?: StepOptions,
): Promise<void> {
  const save = ctx.page.getByTestId('save-button');
  await expect(save).toContainText(expectedLabel);
  await expect(save).toBeEnabled();
  await ctx.click(save, options);
  await expect(ctx.page.getByTestId('statusbar-result')).toContainText(doneText);
}
