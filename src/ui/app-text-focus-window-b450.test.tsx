import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { APP_STRINGS, MENU_ITEM_LABELS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('B450: 窓が後ろにある間に名前の欄が消えても「文字の欄に居る」が残らない', () => {
  it('窓が前に戻った後に描き始めると、Delete は道具の作業中として止まり、前に保存した面は消えない', async () => {
    const app = await mountApp(latestStore, buildEmptyProject());
    await app.click('mode-view');
    await app.click('tool-add.area');
    for (const [x, y] of [[10, 10], [30, 10], [30, 30]] as const) await app.tap('add-input-layer', x, y);
    await app.click('add-complete');
    act(() => screen.getByTestId('add-name').focus());
    expect(app.text('app-focus-owner')).toBe('text');

    act(() => {
      fireEvent.submit(screen.getByTestId('add-property-form'));
    });
    await vi.waitFor(() => expect(app.has('add-property-form')).toBe(false));
    act(() => {
      window.dispatchEvent(new FocusEvent('focus'));
    });
    await app.flush();
    expect(document.activeElement).toBe(document.body);
    expect(app.text('app-focus-owner')).toBe('map');

    for (const [x, y] of [[60, 10], [80, 10], [80, 30]] as const) await app.tap('add-input-layer', x, y);
    expect(app.text('app-focus-owner')).toBe('tool-drawing');
    const before = app.store.getState().domain;
    await app.key('Delete', { code: 'Delete' });
    expect(app.has('delete-impact')).toBe(false);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.shortcutBusyTool(MENU_ITEM_LABELS['edit.delete']));
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('add-vertex-count')).toBe('3');
  });
});
