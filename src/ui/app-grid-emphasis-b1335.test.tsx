import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import { serialize } from '../domain/persistence';
import { MSG_INVALID } from '../domain/persistence/boundary';
import { richValidProject } from '../domain/persistence/fixtures';
import type { RenderBatch } from '../render/map-renderer';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';
import { PROJECT_FIELD_STRINGS } from './settings/strings';

vi.mock('./state/store', async load => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => vi.restoreAllMocks());

const COLOR = '赤道・0度/180度線の色';
const OPACITY = '赤道・0度/180度線の不透明度';
const path = '/tmp/b1335.gimoza';

async function settings(app: AppBench) {
  await app.click('menu-tools');
  act(() => fireEvent.click(document.querySelector('[data-command="tools.settings"]')!));
  await app.flush();
  await app.click('settings-tab-project');
}

it('プロジェクト設定の基準線色と不透明度が描画・保存・再読込に届き、通常線の設定と混ざらない', async () => {
  let last: RenderBatch | undefined;
  const original = Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype, 'drawBatch').mockImplementation(function (this: Canvas2DMapRenderer, batch) {
    last = batch;
    original.call(this, batch);
  });
  const saved: Uint8Array[] = [];
  const app = await mountApp(latestStore, buildEmptyProject(), ({ api }) => {
    const save = async (request: SaveRequest) => {
      saved.push(buildTmap(request));
      return { ok: true as const, path };
    };
    Object.assign(api, { save, saveAs: save });
  });
  await settings(app);
  expect(screen.getByLabelText(COLOR)).toBeDisabled();
  expect(screen.getByLabelText(OPACITY)).toBeDisabled();
  expect(screen.getByLabelText(COLOR)).toHaveValue('#cc3333');
  expect(screen.getByLabelText(OPACITY)).toHaveValue('1');
  const normalOpacityLabel = screen.getByLabelText(PROJECT_FIELD_STRINGS.gridOpacity).closest('label')!;
  expect(normalOpacityLabel.nextElementSibling?.contains(screen.getByLabelText(COLOR))).toBe(true);
  expect(normalOpacityLabel.nextElementSibling?.nextElementSibling?.contains(screen.getByLabelText(OPACITY))).toBe(true);
  await app.click('settings-cancel');
  await app.click('mode-view');
  await settings(app);
  act(() => {
    fireEvent.change(screen.getByLabelText(COLOR), { target: { value: '#123456' } });
    fireEvent.change(screen.getByLabelText(OPACITY), { target: { value: '0.2' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridColor), { target: { value: '#789abc' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridOpacity), { target: { value: '0.35' } });
  });
  await app.click('settings-save');
  await waitFor(() => expect(app.has('settings-dialog')).toBe(false));
  const expected = { gridColor: '#789abc', gridOpacity: 0.35, gridEmphasisColor: '#123456', gridEmphasisOpacity: 0.2 };
  expect(app.store.getState().projectSettings).toMatchObject(expected);
  expect(app.store.getState().domain.uiSettings.project).toMatchObject(expected);
  const primitives = () => last?.primitives ?? [];
  await waitFor(() => {
    expect(primitives().some(p => p.kind === 'gridline' && p.widthPx === 2 && p.stroke === 'rgba(18, 52, 86, 0.2)')).toBe(true);
    expect(primitives().some(p => p.kind === 'gridline' && p.widthPx === 1 && p.stroke === 'rgba(120, 154, 188, 0.35)')).toBe(true);
    expect(primitives().some(p => p.kind === 'label' && p.text === '0°' && p.fill === 'rgba(18, 52, 86, 0.4)')).toBe(true);
  });
  await app.click('option-display-button');
  await app.click('display-filter-grid-emphasis');
  await waitFor(() => expect(primitives().some(p => p.kind === 'gridline' && p.widthPx === 2)).toBe(false));
  await app.click('display-filter-grid-emphasis');
  await waitFor(() => expect(primitives().some(p => p.kind === 'gridline' && p.widthPx === 2 && p.stroke === 'rgba(18, 52, 86, 0.2)')).toBe(true));
  await app.click('option-display-button');
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileSaveAs);
  await waitFor(() => expect(saved).toHaveLength(1));
  const opened = loadTmapBytes(path, saved[0]!);
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.reason);
  expect(opened.manifest.ui.project).toMatchObject(expected);
  const before = app.store.getState().domain;
  app.api.next = async () => opened;
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  await waitFor(() => expect(app.store.getState().domain).not.toBe(before));
  expect(app.store.getState().projectSettings).toMatchObject(expected);
  expect(app.has('repair-dialog')).toBe(false);
});

it('旧形式のZIPを開こうとしても現在のプロジェクトを残し、既存の形式不正の文で断る', async () => {
  const app = await mountApp(latestStore, buildEmptyProject());
  const start = app.store.getState().domain;
  const legacy = serialize(richValidProject());
  const project: Record<string, unknown> = { ...legacy.ui.project };
  delete project.gridEmphasisColor;
  delete project.gridEmphasisOpacity;
  const loaded = loadTmapBytes('/tmp/b1335-legacy.gimoza', buildTmap({
    manifest: { ...legacy, ui: { project } }, baseMapImage: new Uint8Array([1, 2, 3]),
  }));
  expect(loaded).toMatchObject({ ok: false, reason: 'invalid' });
  const alert = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
  app.api.next = async () => loaded;
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining(MSG_INVALID)));
  expect(app.store.getState().domain).toBe(start);
  expect(app.has('repair-dialog')).toBe(false);
});
