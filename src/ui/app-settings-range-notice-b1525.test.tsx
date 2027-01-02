// 時間軸の範囲を変えて表示中の年が範囲の中へ動いたら、動いたことを状態行に表示する。破棄したものが無くても
// 表示する。
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROJECT_FIELD_STRINGS } from './settings/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS, DRAFT_DISCARD_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

async function mount(year: number): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 20, 20);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }])],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

async function saveRange(app: AppBench, label: string, year: number): Promise<void> {
  await app.click('menu-tools');
  const item = screen.getByTestId('menu-items-tools').querySelector(`[data-command="${COMMAND_ID.ToolsSettings}"]`);
  act(() => { fireEvent.click(item!); });
  await app.flush();
  await app.click('settings-tab-project');
  act(() => { fireEvent.change(screen.getByLabelText(label), { target: { value: String(year) } }); });
  await app.click('settings-save');
  await app.flush();
}

const yearOf = (app: AppBench): number => app.store.getState().currentTime.year;
const statusOf = (app: AppBench): string => app.text('statusbar-result');
const MOVED_500 = APP_STRINGS.yearMovedByRange('500年');
const SETTINGS = COMMAND_LABEL_TEXT.settings;

describe('B1525: 時間軸の範囲に合わせて表示中の年が動いたことを知らせる', () => {
  it('設定の［保存］で年が動いたら、結果の文の後ろに、動いた先の年を続ける', async () => {
    const app = await mount(400);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 500);
    expect(yearOf(app)).toBe(500);
    expect(statusOf(app)).toContain(RESULT_STRINGS.done(SETTINGS));
    expect(statusOf(app)).toContain(MOVED_500);
  });

  it('やり直しで年が動いたときも知らせる。年が動かない取り消しでは言わない', async () => {
    const app = await mount(400);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 500);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().projectSettings.timelineMinYear).toBe(0);
    expect(yearOf(app)).toBe(500);
    expect(statusOf(app)).toContain(RESULT_STRINGS.undone(SETTINGS));
    expect(statusOf(app)).not.toContain(MOVED_500);

    await app.moveTo(400);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(yearOf(app)).toBe(500);
    expect(statusOf(app)).toContain(RESULT_STRINGS.redone(SETTINGS));
    expect(statusOf(app)).toContain(MOVED_500);
  });

  it('範囲を広げた変更の取り消しで年が動いたときも知らせる', async () => {
    const app = await mount(400);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 500);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 300);
    expect(statusOf(app)).not.toContain(MOVED_500);
    await app.moveTo(400);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(yearOf(app)).toBe(500);
    expect(statusOf(app)).toContain(RESULT_STRINGS.undone(SETTINGS));
    expect(statusOf(app)).toContain(MOVED_500);
  });

  it('範囲が変わっても年が動かなければ言わない', async () => {
    const app = await mount(400);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 300);
    expect(yearOf(app)).toBe(400);
    expect(statusOf(app)).toContain(RESULT_STRINGS.done(SETTINGS));
    expect(statusOf(app)).not.toContain(MOVED_500);
  });

  it('描きかけを捨てたときは、捨てたことを言う文が年も言うので、重ねて言わない', async () => {
    const app = await mount(400);
    await app.click('tool-add.area');
    for (const [x, y] of [[40, 40], [60, 40], [60, 60]] as const) await app.tap('add-input-layer', x, y);
    await saveRange(app, PROJECT_FIELD_STRINGS.timelineMinYear, 500);
    await app.click('settings-drawing-discard');
    await app.flush();
    expect(yearOf(app)).toBe(500);
    expect(statusOf(app)).toContain(
      DRAFT_DISCARD_STRINGS.rangeClampedDiscarded('500年', DRAFT_DISCARD_STRINGS.discarded(3)),
    );
    expect(statusOf(app)).not.toContain(MOVED_500);
  });
});
