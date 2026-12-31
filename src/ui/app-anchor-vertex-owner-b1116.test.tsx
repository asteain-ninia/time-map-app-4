// 頂点だけを選んだとき、右サイドバーと各コマンドで錨の対象が一致する（B1116）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function start(year: number, twoAnchors = false) {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 40, 0, 20, 20);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, '甲')], vertices: a.vertices },
        ...(twoAnchors ? [{ year: 1300, features: [withName(a.feature, '乙')], vertices: a.vertices }] : []),
      ]),
      history('b', [{ year: 1000, features: [withName(b.feature, '別地物')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  await app.click('tool-edit.vertex');
  await app.tap('map-input-layer', 0, 0);
  if (app.store.getState().selection.activeFeature !== null) await app.key('Escape');
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(app.store.getState().selection.vertexOwner).toBe('a');
  expect([...app.store.getState().selection.vertexIds]).toEqual(['v-a-0']);
  return app;
}

async function menu(app: AppBench, id: typeof COMMAND_ID.EditCreateAnchorHere | typeof COMMAND_ID.EditAnchorItems) {
  await app.click('menu-edit');
  const item = screen.getByRole('menuitem', { name: new RegExp(MENU_ITEM_LABELS[id]) });
  expect(item).toBeEnabled();
  act(() => fireEvent.click(item));
  await app.flush();
}

const entries = (app: AppBench, id: string) =>
  app.store.getState().domain.histories.find(h => h.featureId === id)!.series.entries.map(e => e.start.year);
const nameAt = (app: AppBench, year: number) =>
  featureByIdAt(app.store.getState().domain, timePointYear(year), app.store.getState().domain.histories[0]!.featureId)!.attributes.name;

it.each(['menu', 'keyboard', 'palette', 'sidebar'])('頂点だけを選び %s から錨を作る', async (route) => {
  const app = await start(1100);
  const before = serialize(app.store.getState().domain);
  expect(screen.getByTestId('create-anchor-here')).toBeEnabled();
  if (route === 'menu') await menu(app, COMMAND_ID.EditCreateAnchorHere);
  else if (route === 'keyboard') await app.key('k', { ctrlKey: true, code: 'KeyK' });
  else if (route === 'palette') {
    await app.key('p', { ctrlKey: true, code: 'KeyP' });
    act(() => fireEvent.change(screen.getByTestId('jump-palette-input'), { target: { value: '>' + MENU_ITEM_LABELS[COMMAND_ID.EditCreateAnchorHere] } }));
    await app.flush();
    await app.click('jump-palette-item-' + COMMAND_ID.EditCreateAnchorHere);
  } else await app.click('create-anchor-here');
  expect(entries(app, 'a')).toEqual([1000, 1100]);
  expect(entries(app, 'b')).toEqual([1000]);
  const after = serialize(app.store.getState().domain);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(app.store.getState().domain)).toEqual(before);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(app.store.getState().domain)).toEqual(after);
});

it.each(['menu', 'sidebar'])('頂点だけを選び %s から有効な錨を編集する', async (route) => {
  const app = await start(1300, true);
  const before = serialize(app.store.getState().domain);
  if (route === 'menu') await menu(app, COMMAND_ID.EditAnchorItems);
  else await app.click('anchor-edit-open-anchor-a-1');
  await app.click('anchor-edit-name-older');
  await app.click('anchor-edit-confirm');
  expect(nameAt(app, 1300)).toBe('甲');
  expect(nameAt(app, 1000)).toBe('甲');
  expect(entries(app, 'b')).toEqual([1000]);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(app.store.getState().domain)).toEqual(before);
});

it('既存の錨・閲覧のみ・対象なし・不在の年の断りと記録を保つ', async () => {
  const app = await start(1000);
  const before = serialize(app.store.getState().domain);
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  expect(app.text('statusbar-result')).toContain(EDIT_PLAN_STRINGS.createAnchorHereDisabledReason('1000年'));
  expect(serialize(app.store.getState().domain)).toEqual(before);
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  expect(app.text('statusbar-result')).toContain(EDIT_PLAN_STRINGS.createAnchorHereViewOnly);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(null));
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  expect(app.text('statusbar-result')).toContain(EDIT_PLAN_STRINGS.createAnchorHereNoTarget);
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.moveTo(900);
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  expect(app.text('statusbar-result')).toContain(EDIT_PLAN_STRINGS.createAnchorHereAbsent('900年'));
  expect(serialize(app.store.getState().domain)).toEqual(before);
});

it('共有頂点の最初の持ち主を隠すと右サイドバーと同じ見えている持ち主に錨を作る', async () => {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [withName(a.feature, '甲')], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [withName(b.feature, '乙')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => app.store.getState().setFeatureHidden(fid('a'), true));
  await app.flush();
  await app.click('tool-edit.vertex');
  await app.tap('map-input-layer', 20, 0);
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(app.store.getState().selection.vertexOwner).toBe('b');
  expect(screen.getByTestId('create-anchor-here')).toBeEnabled();
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  expect(entries(app, 'a')).toEqual([1000]);
  expect(entries(app, 'b')).toEqual([1000, 1100]);
});

it.each(['button', 'keyboard'])('頂点だけを選び %s から前後の錨へ移動する', async (route) => {
  const app = await start(1100, true);
  const before = serialize(app.store.getState().domain);
  const move = async (direction: 'prev' | 'next') => {
    if (route === 'button') await app.click('rail-' + direction + '-anchor');
    else {
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      await app.key(direction === 'prev' ? '[' : ']', { code: direction === 'prev' ? 'BracketLeft' : 'BracketRight' });
    }
  };
  await move('next');
  expect(app.store.getState().currentTime.year).toBe(1300);
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect([...app.store.getState().selection.vertexIds]).toEqual(['v-a-0']);
  await move('prev');
  expect(app.store.getState().currentTime.year).toBe(1000);
  expect(serialize(app.store.getState().domain)).toEqual(before);
});

it('共有角を選んで最初の持ち主を隠したときも、右欄と同じ持ち主の錨へ移る', async () => {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      history('a', [1000, 1200].map((year) => ({ year, features: [withName(a.feature, '甲')], vertices: a.vertices }))),
      history('b', [1000, 1500].map((year) => ({ year, features: [withName(b.feature, '乙')], vertices: b.vertices }))),
    ],
  });
  await app.moveTo(1100); await app.click('mode-view');
  act(() => app.store.getState().setFeatureHidden(fid('a'), true));
  await app.flush(); await app.click('tool-edit.vertex'); await app.tap('map-input-layer', 20, 0);
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(app.store.getState().selection.vertexOwner).toBe('b');
  const before = serialize(app.store.getState().domain);
  await app.click('rail-next-anchor');
  expect(app.store.getState().currentTime.year).toBe(1500);
  await app.click('rail-prev-anchor');
  expect(app.store.getState().currentTime.year).toBe(1000);
  expect(serialize(app.store.getState().domain)).toEqual(before);
});
