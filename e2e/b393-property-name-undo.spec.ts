import { expect, test } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import { besideSquareX, commitOneFace, commitSquareFace, DEFAULT_FACE_HALF, jumpControls, jumpToYear, launchApp } from './helpers';

test('B393: 右の名前欄を確定名に戻しても文字の取り消しが残る', async () => {
  const { app, page } = await launchApp();
  try {
    const a = await commitOneFace(page);
    const b = await commitSquareFace(page, besideSquareX(a.cx, DEFAULT_FACE_HALF, 60), a.cy, 60, { name: 'B' });
    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel, exact: true });
    const redo = page.getByTestId('app-can-redo');
    await expect(page.getByTestId('app-active-feature')).toHaveText(b);
    await expect(name).toHaveValue('B');
    await name.press('End');
    await name.pressSequentially('x');
    await expect(name).toHaveValue('Bx');
    await name.press('Backspace');
    await expect(name).toHaveValue('B');
    await expect(name).toHaveAttribute('data-pristine', 'true');
    await page.keyboard.press('Control+z');
    expect.soft(await redo.textContent()).toBe('0');
    await expect(name).toHaveValue('Bx');
    await expect(name).toBeFocused();
    await page.keyboard.press('Control+y');
    await expect(name).toHaveValue('B');
    await expect(redo).toHaveText('0');
  } finally {
    await app.close();
  }
});

for (const mode of ['untouched', 'feature', 'month'] as const) {
  test(`B393: 名前欄の新しい入力先では地図の取り消しを妨げない (${mode})`, async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const a = await commitOneFace(page);
      const b = await commitSquareFace(page, besideSquareX(a.cx, DEFAULT_FACE_HALF, 60), a.cy, 60, { name: 'B' });
      await page.getByTestId('tool-edit.select').click();
      await page.getByTestId('sidebar-tab-properties').click();
      const active = page.getByTestId('app-active-feature');
      const name = page.getByTestId('basic-info').getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel, exact: true });
      const redo = page.getByTestId('app-can-redo');
      await expect(active).toHaveText(b);
      if (mode !== 'untouched') {
        await name.press('End');
        await name.pressSequentially('x');
        await name.press('Backspace');
        await expect(name).toHaveValue('B');
        await expect(name).toHaveAttribute('data-text-history', 'native');
        if (mode === 'feature') {
          await page.mouse.click(a.cx, a.cy);
          await expect(active).toHaveText(a.faceId);
        } else {
          await page.getByTestId('rail-ymd-button').click();
          const pane = page.getByTestId('rail-ymd-panel');
          const title = RAIL_STRINGS.jumpFieldTitle;
          await pane.getByRole('button', { name: RAIL_STRINGS.jumpFieldMonthUnsetLabel(title) }).click();
          await pane.getByRole('spinbutton', { name: RAIL_STRINGS.jumpFieldMonthLabel(title) }).fill('2');
          await page.keyboard.press('Escape');
          await jumpControls(page).go.click();
          await expect(page.getByTestId('timeline-current')).toHaveText('1500年2月');
          await expect(active).toHaveText(b);
        }
      }
      await name.focus();
      await expect(name).not.toHaveAttribute('data-text-history', 'native');
      await page.keyboard.press('Control+z');
      await expect(redo).toHaveText('1');
    } finally {
      await app.close();
    }
  });
}

for (const label of [PROPERTY_STRINGS.kindLabelLabel, PROPERTY_STRINGS.referenceNameLabel]) {
  test(`B393: ${label}を確定値に戻しても文字の履歴を使う`, async () => {
    const { app, page } = await launchApp();
    try {
      const a = await commitOneFace(page);
      const b = await commitSquareFace(page, besideSquareX(a.cx, DEFAULT_FACE_HALF, 60), a.cy, 60, { name: 'B' });
      await page.getByTestId('tool-edit.select').click();
      await page.getByTestId('sidebar-tab-properties').click();
      const info = page.getByTestId('basic-info');
      const field = info.getByRole('textbox', { name: label, exact: true });
      const active = page.getByTestId('app-active-feature');
      const redo = page.getByTestId('app-can-redo');
      await expect(active).toHaveText(b);
      const saved = await field.inputValue();
      await field.press('End');
      await field.pressSequentially('x');
      await expect(field).toHaveValue(saved + 'x');
      await field.press('Backspace');
      await expect(field).toHaveValue(saved);
      await expect(field).toHaveAttribute('data-pristine', 'true');
      for (const sibling of [PROPERTY_STRINGS.nameLabel, PROPERTY_STRINGS.kindLabelLabel, PROPERTY_STRINGS.referenceNameLabel].filter(value => value !== label)) {
        await expect(info.getByRole('textbox', { name: sibling, exact: true })).not.toHaveAttribute('data-text-history', 'native');
      }
      await field.press('Control+z');
      expect.soft(await redo.textContent()).toBe('0');
      await expect(active).toHaveText(b);
      await expect(field).toHaveValue(saved + 'x');
      await field.press('Control+y');
      await expect(field).toHaveValue(saved);
      await expect(redo).toHaveText('0');
      // 別の地物へ移った後、同じ欄でも未入力なら従来どおり地図を戻す。
      await page.mouse.click(a.cx, a.cy);
      await expect(active).toHaveText(a.faceId);
      await field.focus();
      await expect(field).not.toHaveAttribute('data-text-history', 'native');
      await field.press('Control+z');
      await expect(redo).toHaveText('1');
    } finally {
      await app.close();
    }
  });
}
