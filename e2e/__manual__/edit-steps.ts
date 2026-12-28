// マニュアルの録画の区間（`act`）で使う、所属変更と「選んだ地物」の欄の書き換え。`steps.ts` と同じく、
// **どれも実入力だけ**で、押した後の画面を読むだけの確かめで止める（想定と違えば、そこで落ちる）。
// `options.label` は最初の入力に付き、動画の記録（`<名前>.json`）に残る。
//
// 次の見本の班へ（手本は `04-mali-federation.spec.ts` と `05-newfoundland.spec.ts`）:
//   - 所属変更は、一覧の印 `markInLedger` → 道具 `pickTool(ctx, 'edit.reparent')` → `openReparentOptions`
//     （［所属変更を確定］で板を開く）→ 板の中の枝を選んで `confirmReparent`（［所属を変更］）。確定すると
//     一覧の印は自動で外れ、移した地物が選ばれたままになる（2026-12-10 の実測）。
//   - 属性の書き換えは `typeIntoProperty`（右の欄を巻いて欄を見せてから打つ）→ `saveProperty`（保存の
//     ボタンの文を確かめてから押す）。
//   - 集約地物の下の面は、地図で押すと集約地物が選ばれる（表示の深さが既定の 0 のとき）ので、一覧の行で選ぶ。
//     選ぶと地図がその面に寄る（アプリの動き）。後で地図で押す点は、寄った後の地図に入る所にする。
//   - 上の帯の［深さ］を 1 にして下の面を地図で選ぶ案は採らない。深さ 1 で下の面を選ぶと、上位領域の
//     集約地物が灰色の 1 つの面で上に描かれて、選んだ面が隠れる（2026-12-10 の実測。見本 04 の 1958 年の
//     セネガル共和国。アプリの不具合として報告した）。

import { expect, type Locator } from '@playwright/test';

import type { PieceDirection } from '../../src/domain/knife/piece-summary';
import { LEDGER_STRINGS } from '../../src/ui/discovery/strings';
import { KNIFE_DIRECTION_LABEL, KNIFE_STRINGS } from '../../src/ui/knife/strings';
import { MERGE_STRINGS } from '../../src/ui/merge/strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import type { WorldPos } from '../helpers';

import type { ScenarioContext, StepOptions } from './recorder';

/** 左の道具の列の 1 つを押す（`edit.select`・`edit.reparent` など。`src/ui/shell/tools.ts` の id）。 */
export async function pickTool(ctx: ScenarioContext, toolId: string, options?: StepOptions): Promise<void> {
  const tool = ctx.page.getByTestId(`tool-${toolId}`);
  await ctx.click(tool, options);
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
}

/**
 * 一覧の行を、一覧の表示範囲へ出す（ホイールでスクロールする）。一覧は表示範囲の行しか描画しない（`ledgerWindow`）
 * ため、行がまだ描画されていなければ、一覧の先頭まで戻してから描画されるまで下へスクロールする。描画されたら、欄内に
 * 収まるまでスクロールする。
 */
export async function revealInLedger(ctx: ScenarioContext, featureId: string): Promise<void> {
  const { page } = ctx;
  const scroller = page.getByTestId('ledger-scroller');
  const row = page.getByTestId(`feature-list-item-${featureId}`);
  if ((await row.count()) === 0) {
    const box = await scroller.boundingBox();
    if (box === null) throw new Error('一覧が無い');
    await ctx.glide({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const rows = page.locator('[data-testid^="feature-list-item-"]');
    const edge = async (which: 'first' | 'last'): Promise<string | null> => (await rows.count()) === 0 ? null : rows[which]().getAttribute('data-testid');
    for (const [direction, which] of [[-1, 'first'], [1, 'last']] as const) {
      for (let turn = 0; (await row.count()) === 0; turn += 1) {
        if (turn >= 80) throw new Error('一覧を 80 回送っても行が出ない');
        const before = await edge(which);
        await page.mouse.wheel(0, direction * 120);
        await ctx.pause(150);
        if ((await edge(which)) === before && (await row.count()) === 0) break;
      }
      if ((await row.count()) > 0) break;
    }
    if ((await row.count()) === 0) throw new Error(`一覧のどこにも ${featureId} の行が無い（上位領域が閉じている？）`);
  }
  await ctx.scrollUntilVisible(row, scroller);
}

/**
 * 一覧の行の頭の升目（「〔名前〕 を対象にする」）を押して印を付ける。行が一覧の見えている所に無ければ、
 * 先に一覧をホイールで送る（{@link revealInLedger}）。押した後の「対象 n 件」を確かめる。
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
  await revealInLedger(ctx, featureId);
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
 * 板のプレビュー文（`expectedPreview`）を見せてから、［所属を変更］を押す。プレビューは確定の列のすぐ上に
 * 固定されていて、選択部分（`reparent-options-body`）をスクロールしても動かないため、ホイールは回さない。板が
 * 閉じて、状態行に結果が出るまで確かめる。
 */
export async function confirmReparent(
  ctx: ScenarioContext,
  expectedPreview: readonly string[],
  options?: StepOptions & { readonly readMs?: number },
): Promise<void> {
  const { page } = ctx;
  const dialog = page.getByTestId('reparent-options-dialog');
  const preview = page.getByTestId('reparent-preview');
  if (options?.label !== undefined) ctx.mark(options.label);
  for (const line of expectedPreview) await expect(preview).toContainText(line);
  await ctx.pause(options?.readMs ?? 3000);
  const confirm = page.getByTestId('reparent-options-confirm');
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
 * 欄の下の保存ボタン（［〔年〕の錨を上書き保存］か［〔年〕に錨を作って保存］）の文言を確認してから押す。
 * 状態行に `doneText` が出るまで確認する。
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

/** 地図の点を順に押す（分断線・穴あけの輪の点）。最初の 1 点にだけ名前を付ける。 */
export async function clickMapPoints(ctx: ScenarioContext, points: readonly WorldPos[], label: string): Promise<void> {
  for (const [i, p] of points.entries()) {
    await ctx.click(await ctx.mapPoint(p), i === 0 ? { label, ms: 300 } : { ms: 250 });
  }
}

/** 確定後に「空間的な重なりの解決」の画面が出ていないこと（出た場合は、すり替えずにそこで失敗する）。 */
export async function expectNoConflict(ctx: ScenarioContext): Promise<void> {
  await ctx.pause(300);
  await expect(ctx.page.getByTestId('conflict-modal-root'), '空間的な重なりの解決の画面が出ていない').toHaveCount(0);
}

/** 新しい地物の名前と種別。 */
export interface NewFeatureValue {
  readonly name: string;
  readonly kind: string;
}

/** 分割・穴あけの後に出る［新しい地物］の欄に名前と種別を入れて［保存］を押す。 */
export async function nameNewFeature(ctx: ScenarioContext, value: NewFeatureValue): Promise<void> {
  const form = ctx.page.getByTestId('add-property-form');
  await expect(form).toBeVisible();
  await ctx.type(ctx.page.getByTestId('add-name'), value.name, { label: `名前に${value.name}` });
  await ctx.type(ctx.page.getByTestId('add-kind-label'), value.kind, { label: `種別に${value.kind}` });
  await ctx.click(ctx.page.getByTestId('add-save'), { label: '保存' });
  await expect(form).toHaveCount(0);
  await expectNoConflict(ctx);
}

/** {@link splitFace} の指定。 */
export interface SplitFaceOptions {
  /** 最初に押して面を選ぶ所（分断線から離れた面の内側）。 */
  readonly pick: WorldPos;
  /** 分断線の点（面の外の端から面の外の端まで）。 */
  readonly points: readonly WorldPos[];
  /**
   * 継承先（元の地物として残る片）。方角を渡すと、その方角の札を押して選ぶ。`{ contains }` なら、板の下見の絵で
   * その点を含む片の札を押す。`'default'` なら、板が既定で選んだ片（大きい片）の札を押す。どれも、既定のままでも
   * 札を押して、どの片が残るかを見せる。札の方角は片の重心と、両方の片を囲む枠の真ん中から決まる
   * （`piece-summary.ts`）ので、見た目の向きと違うことがある。
   */
  readonly keep: PieceDirection | 'default' | { readonly contains: WorldPos };
  /** 新しい片の名前と種別。 */
  readonly value: NewFeatureValue;
}

/**
 * 地物を選択していれば Esc で外す。［✂ 分割］と［∪ 結合］は、選んだ時に選択していた地物を最初の対象にするので、
 * 別の地物を対象にする前に外しておく。
 */
export async function clearSelectionByEscape(ctx: ScenarioContext): Promise<void> {
  const active = ctx.page.getByTestId('app-active-feature');
  if ((await active.textContent()) === '') return;
  await ctx.press('Escape', { label: '選択を外す' });
  await expect(active).toHaveText('');
}

/**
 * 分割: ツールの［✂ 分割］を押し、面を選び、分断線の点を打って［分断線を確定］を押す。ダイアログ
 * 「継承先を選択」で `keep` の方角の片を押して［引き継ぎ先を確定］を押し、新しい片に名前と種別を入力して
 * 保存する。ダイアログで 2 片に分かれたこと（選択肢が 2 つ）を確認する。
 */
export async function splitFace(ctx: ScenarioContext, options: SplitFaceOptions): Promise<void> {
  const { page } = ctx;
  await clearSelectionByEscape(ctx);
  await pickTool(ctx, 'edit.knife', { label: '分割の道具' });
  await ctx.click(await ctx.mapPoint(options.pick), { label: '分割する面を選ぶ' });
  await expect(page.getByTestId('option-bar-stage')).toHaveText(KNIFE_STRINGS.stage(2));
  await clickMapPoints(ctx, options.points, '分断線の点を順に打つ');
  await ctx.pause(600);
  await ctx.click(page.getByTestId('knife-confirm-cut'), { label: '分断線を確定' });
  const dialog = page.getByTestId('knife-inheritor-dialog');
  await expect(dialog).toBeVisible();
  const choices: Locator = dialog.locator('[data-testid^="knife-choose-"]');
  await expect(choices).toHaveCount(2);
  await ctx.pause(1500);
  if (options.keep === 'default' || typeof options.keep === 'object') {
    let chosen: Locator;
    if (options.keep === 'default') {
      chosen = dialog.locator('[data-testid^="knife-choose-"][aria-pressed="true"]');
    } else {
      const at = options.keep.contains;
      const hits: number[] = [];
      for (let i = 0; i < 2; i += 1) {
        const d = (await dialog.getByTestId(`knife-preview-${String(i)}`).getAttribute('d')) ?? '';
        if (previewPathContains(d, at)) hits.push(i);
      }
      expect(hits, `${JSON.stringify(at)} を含む片`).toHaveLength(1);
      chosen = dialog.getByTestId(`knife-choose-${String(hits[0])}`);
    }
    await expect(chosen).toHaveCount(1);
    const text = ((await chosen.textContent()) ?? '').trim();
    await ctx.click(chosen, { label: '残す片を継承先に選ぶ' });
    await expect(chosen).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('knife-inherit-sentence')).toContainText(text);
  } else {
    // 選ぶ札は「番号（方角・面積）」（`KNIFE_STRINGS.pieceLabel`）。方角で引く。
    const direction = KNIFE_DIRECTION_LABEL[options.keep];
    const pattern = KNIFE_STRINGS.pieceLabel(0, direction, '@').slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('@', '.*');
    const choice = choices.filter({ hasText: new RegExp(`^\\d+${pattern}$`) });
    await expect(choice).toHaveCount(1);
    await ctx.click(choice, { label: `${direction}の片を継承先に選ぶ` });
    await expect(page.getByTestId('knife-inherit-sentence')).toContainText(KNIFE_STRINGS.pieceLabel(0, direction, null).slice(1, -1));
  }
  await ctx.pause(1500);
  await ctx.click(page.getByTestId('knife-confirm-inheritor'), { label: '引き継ぎ先を確定' });
  await expect(dialog).toHaveCount(0);
  await nameNewFeature(ctx, options.value);
}

/**
 * ダイアログ「継承先を選択」のプレビューにある片の path（`M経度 -緯度 L… Z` の輪の並び。`InheritorModal.tsx` の
 * `pathFor`）が点を含むか（偶奇規則。穴も輪として数える）。
 */
function previewPathContains(d: string, at: WorldPos): boolean {
  let inside = false;
  for (const part of d.split('Z')) {
    const ring = [...part.matchAll(/[ML]\s*(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/g)].map((m) => [Number(m[1]), -Number(m[2])] as const);
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i]!;
      const b = ring[j]!;
      if (a[1] > at.lat !== b[1] > at.lat && at.lon < ((b[0] - a[0]) * (at.lat - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

/** 一覧で、その地物の下が閉じていれば［▸］を押して開く（開いていれば何もしない）。 */
export async function expandInLedger(ctx: ScenarioContext, featureId: string, options?: StepOptions): Promise<void> {
  const row = ctx.page.getByTestId(`ledger-row-${featureId}`);
  await revealInLedger(ctx, featureId);
  if ((await row.getAttribute('aria-expanded')) === 'false') await ctx.click(ctx.page.getByTestId(`ledger-expand-${featureId}`), options);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

/** 一覧の行の名前（`exact`）から、その地物の id を読む（行が 1 つに決まること。読むだけ）。 */
export async function featureIdInLedger(ctx: ScenarioContext, name: string): Promise<string> {
  const row = ctx.page.locator('[data-testid^="feature-list-item-"]').filter({ has: ctx.page.getByText(name, { exact: true }) });
  await expect(row).toHaveCount(1);
  const id = ((await row.getAttribute('data-testid')) ?? '').replace('feature-list-item-', '');
  expect(id, `一覧の「${name}」の id`).not.toBe('');
  return id;
}

/**
 * 穴あけ: 道具の［⊙ 穴あけ］を押し、面を選び（手順 2/3 になる）、輪の点を打って［穴あけを確定］を押す。
 * 新しい地物の名前と種別は続けて {@link nameNewFeature} で入れる。
 *
 * 輪の点は、近くにある面の頂点へ吸着する。外周の頂点のすぐ内側に点を置く輪では、`labels.snapOff` を渡して、点を打つ前に
 * ［吸着］の［吸着する］のチェックを外す。
 */
export async function drillHole(
  ctx: ScenarioContext,
  pick: WorldPos,
  points: readonly WorldPos[],
  labels: { readonly pick: string; readonly points: string; readonly snapOff?: string },
): Promise<void> {
  await pickTool(ctx, 'edit.drill', { label: '穴あけの道具' });
  await ctx.click(await ctx.mapPoint(pick), { label: labels.pick });
  await expect(ctx.page.getByTestId('option-bar-stage')).toHaveText('手順 2/3');
  if (labels.snapOff !== undefined) {
    const snapButton = ctx.page.getByTestId('option-snap-button');
    const enabled = ctx.page.getByTestId('snap-enabled');
    await ctx.click(snapButton, { label: labels.snapOff });
    await ctx.click(enabled);
    await expect(enabled).not.toBeChecked();
    await ctx.pause(800);
    await ctx.click(snapButton);
    await expect(enabled).toBeHidden();
  }
  await clickMapPoints(ctx, points, labels.points);
  await ctx.pause(600);
  await ctx.click(ctx.page.getByTestId('drill-confirm'), { label: '穴あけを確定' });
  await expectNoConflict(ctx);
}

/** {@link mergeOnMap} の指定。 */
export interface MergeOnMapOptions {
  /** 地図で押して結ぶ対象に選ぶ所（押す順。最初の地物が「引き継ぎ元の地物」の既定になる）。 */
  readonly picks: readonly { readonly at: WorldPos; readonly label: string }[];
  /** 板の「引き継ぎ元の地物」に出ているはずの地物の名前（最初に押した地物）。 */
  readonly inheritFromName: string;
}

/**
 * 結合: ツールの［∪ 結合］を押し、地図で対象を順に押して［結合を確定］を押す。ダイアログ「結合結果の上位領域と
 * プロパティを選択」で、上位領域「最上位（上位領域を持たない）」と、引き継ぎ元が最初に押した地物であることを
 * 見せてから［結合を実行］を押す。ダイアログでの選び直しが必要な見本は、この関数を使わずに spec の中で書く。
 */
export async function mergeOnMap(ctx: ScenarioContext, options: MergeOnMapOptions): Promise<void> {
  const { page } = ctx;
  await clearSelectionByEscape(ctx);
  await pickTool(ctx, 'edit.merge', { label: '結ぶの道具' });
  const count = page.getByTestId('merge-target-count');
  for (const [i, pick] of options.picks.entries()) {
    await ctx.click(await ctx.mapPoint(pick.at), { label: pick.label });
    await expect(count).toHaveText(String(i + 1));
    await ctx.pause(500);
  }
  const confirm = page.getByTestId('merge-confirm');
  await expect(confirm).toHaveText(MERGE_STRINGS.confirm);
  await ctx.click(confirm, { label: '結合を確定' });
  const dialog = page.getByTestId('merge-options-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('merge-parent-none')).toBeChecked();
  await expect(page.getByTestId('merge-property-inherit')).toBeChecked();
  await expect(page.getByTestId('merge-property-inherit-pick').locator('option:checked')).toHaveText(options.inheritFromName);
  await ctx.pause(3000);
  await ctx.click(page.getByTestId('merge-options-confirm'), { label: '結合を実行' });
  await expect(dialog).toHaveCount(0);
  await expectNoConflict(ctx);
}
