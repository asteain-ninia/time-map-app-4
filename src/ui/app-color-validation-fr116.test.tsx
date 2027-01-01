import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { createColorInfo } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { STYLE_STRINGS } from './property/style-section';
import { PROJECT_FIELD_STRINGS, SETTINGS_DIALOG_TEXT } from './settings/strings';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));

it('FR-116: 面の色と設定の色を画面で変え、ZIP を保存して開き直す', async () => {
  const tile = leafTile('A', 0, 0, 20, 20);
  const feature = { ...tile.feature, color: createColorInfo(false, '#123456', '#abcdef', '#112233') };
  const project = {
    ...buildEmptyProject(),
    histories: [history('A', [{ year: 1000, features: [feature], vertices: tile.vertices }])],
  };
  const bytes: Uint8Array[] = [];
  const path = '/tmp/fr116-colors.gimoza';
  const app = await mountApp(latestStore, project, ({ api }) => {
    const save = async (request: SaveRequest) => {
      bytes.push(buildTmap(request));
      return { ok: true as const, path };
    };
    Object.assign(api, { save, saveAs: save });
  });
  const current = () => app.store.getState().domain;
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('A')));
  await app.flush();
  const before = current();
  const border = screen.getByLabelText(PROPERTY_STRINGS.borderColorLabel);
  act(() => fireEvent.change(border, { target: { value: 'あか' } }));
  await app.click('save-button');
  expect(current()).toBe(before);
  expect(border).toHaveValue('あか');
  expect(screen.getByTestId('save-message')).toHaveTextContent(PROPERTY_STRINGS.borderColorLabel);
  act(() => {
    fireEvent.change(border, { target: { value: 'rgb(1 2 3 / 50%)' } });
    fireEvent.change(screen.getByLabelText(STYLE_STRINGS.fillColorLabel), { target: { value: '#112244' } });
    fireEvent.change(screen.getByLabelText(STYLE_STRINGS.selectedColorLabel), { target: { value: '#aabbcc' } });
  });
  await app.click('save-button');
  const expectedColor = { fillColor: '#112244', selectedColor: '#aabbcc', borderColor: 'rgb(1 2 3 / 50%)' };
  const colorNow = () => featureByIdAt(current(), timePointYear(1000), fid('A'))?.color;
  expect(colorNow()).toMatchObject(expectedColor);

  await app.click('menu-tools');
  act(() => fireEvent.click(document.querySelector('[data-command="tools.settings"]')!));
  await app.flush();
  await app.click('settings-tab-project');
  await app.click('settings-palette-add');
  act(() => {
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridColor), { target: { value: '#789abc' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridEmphasisColor), { target: { value: '#123456' } });
    fireEvent.change(screen.getByLabelText(SETTINGS_DIALOG_TEXT.customPaletteColorLabel('1')), { target: { value: '#334455' } });
  });
  await app.click('settings-save');
  await waitFor(() => expect(app.has('settings-dialog')).toBe(false));
  const expectedSettings = { gridColor: '#789abc', gridEmphasisColor: '#123456', customPalette: ['#334455'] };
  expect(current().uiSettings.project).toMatchObject(expectedSettings);
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileSaveAs);
  await waitFor(() => expect(bytes).toHaveLength(1));
  const loaded = loadTmapBytes(path, bytes[0]!);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error(loaded.reason);
  expect(loaded.manifest).toEqual(serialize(current()));
  const saved = current();
  app.api.next = async () => loaded;
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  await waitFor(() => expect(current()).not.toBe(saved));
  expect(colorNow()).toMatchObject(expectedColor);
  expect(current().uiSettings.project).toMatchObject(expectedSettings);
  expect(app.has('repair-dialog')).toBe(false);
});
