// B994: 実際の右欄で新しい錨に書く属性と終了年の解除を 1 回で保存する。入力がなければ元の不在へ戻す。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createColorInfo } from '../domain/attributes';
import { DEFAULT_BASE_COLORS } from '../domain/coloring/palette';
import { withColor } from '../domain/feature';
import { asFeatureId } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence';

import { mountApp, type AppBench } from './fixtures-app-bench';
import { aggOf, existsIn, hist, issues, leafOf, preSave, project, verts, Y } from './fixtures-vanish-shape';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const id = asFeatureId('P');
const color = createColorInfo(false, '#123456', '#234567', '#345678');
const base = () => project([
  hist('A', [{ year: 1000, end: 1500,
    features: [withColor(leafOf('A', ['a', 'b', 'c', 'd'], { parent: 'P' }), color)],
    vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }]),
  hist('P', [{ year: 1000, features: [withColor(aggOf('P'), color)], vertices: [] }]),
]);
const current = (app: AppBench) => app.store.getState().domain;
const entryAt = (app: AppBench, year: number) => current(app).histories.find((h) => h.featureId === id)!
  .series.entries.find((e) => e.start.year === year)!;
const endField = (app: AppBench, year: number) => `anchor-interval-end-${entryAt(app, year).anchor.id}`;
const manifest = (app: AppBench) => serialize(current(app));
const type = (field: HTMLElement, value: string): void => {
  act(() => { fireEvent.change(field, { target: { value } }); });
};

async function copied(): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, base());
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(id));
  await app.flush();
  await app.click(`${endField(app, 1000)}-specify`);
  type(screen.getByTestId(`${endField(app, 1000)}-year`), '1800');
  await app.click('save-button');
  expect(existsIn(current(app), 'P')).toEqual(['1000-1800']);
  expect(entryAt(app, 1500).end?.year).toBe(1800);
  expect(app.text('app-can-undo')).toBe('1');
  await app.moveTo(1650);
  expect(featureByIdAt(current(app), Y(1650), id)?.kind).toBe('leaf');
  return app;
}

describe('B994: 保存の新しい錨の入力が終了年解除と一緒にある場合', () => {
  it.each(['名前', '色', '変更なし'] as const)('%s: 保存・取り消し・やり直し', async (change) => {
    const app = await copied();
    const before = manifest(app);
    await app.click(`${endField(app, 1500)}-clear`);
    if (change === '名前') type(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), '新しい国');
    if (change === '色') type(screen.getByLabelText(STYLE_STRINGS.fillColorLabel), '#aabbcc');
    expect(manifest(app)).toEqual(before);
    await app.click('save-button');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(manifest(app)).not.toEqual(before);
    const live = featureByIdAt(current(app), Y(1899), id);
    if (change === '名前') expect(live?.attributes.name).toBe('新しい国');
    if (change === '色') expect(live?.color.fillColor).toBe('#aabbcc');
    if (change === '変更なし') {
      expect(live).toBeUndefined();
      expect(manifest(app)).toEqual(serialize(base()));
    }
    expect(issues(current(app))).toEqual([]);
    expect(preSave(current(app))).toEqual([]);
    const after = manifest(app);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(manifest(app)).toEqual(before);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(manifest(app)).toEqual(after);
  });
});

it('B994: 実際の画面で明示の錨を作って延ばし、隣国との自動の塗り分けだけなら終了解除で戻す', async () => {
  const first = DEFAULT_BASE_COLORS[0]!;
  const auto = createColorInfo(true, first, first, '#111111');
  const fixed = createColorInfo(false, first, first, '#111111');
  const initial = project([
    hist('A', [{ year: 1000, features: [withColor(leafOf('A', ['a', 'e', 'h', 'd'], { parent: 'P' }), color)],
      vertices: verts([['a', 0, 0], ['e', 10, 0], ['h', 10, 10], ['d', 0, 10]]) }]),
    hist('P', [{ year: 1000, features: [withColor(aggOf('P'), auto)], vertices: [] }]),
    hist('Q', [{ year: 1500, end: 1700, features: [withColor(leafOf('Q', ['e', 'f', 'g', 'h']), fixed)],
      vertices: verts([['e', 10, 0], ['f', 20, 0], ['g', 20, 10], ['h', 10, 10]]) }]),
  ]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, initial);
  const select = async (id: string): Promise<void> => {
    act(() => app.store.getState().setActiveFeature(asFeatureId(id)));
    await app.flush();
  };
  const save = async (): Promise<void> => {
    await app.click('save-button');
    if (app.has('anchor-unend-impact')) await app.click('anchor-unend-impact-confirm');
    if (app.has('interval-save-impact')) await app.click('interval-save-impact-confirm');
  };
  await app.moveTo(1500);
  await app.click('mode-view');
  await select('P');
  await app.click('create-anchor-here');
  const tail = entryAt(app, 1500);
  await app.click(`${endField(app, 1500)}-specify`);
  type(screen.getByTestId(`${endField(app, 1500)}-year`), '1600');
  await save();
  expect(entryAt(app, 1500).end?.year).toBe(1600);

  await select('A');
  const childId = current(app).histories.find((h) => h.featureId === asFeatureId('A'))!.series.entries[0]!.anchor.id;
  await app.click(`anchor-interval-end-${childId}-specify`);
  type(screen.getByTestId(`anchor-interval-end-${childId}-year`), '1500');
  await save();
  expect(existsIn(current(app), 'P')).toEqual(['1000-1500']);

  // P の存在する年から、現在は空の1500年の錨を選択して延長する。
  await app.moveTo(1499);
  await select('P');
  await app.click(`anchor-row-${tail.anchor.id}`);
  type(screen.getByTestId(`${endField(app, 1500)}-year`), '1700');
  await save();
  expect(existsIn(current(app), 'P')).toEqual(['1000-1700']);
  expect(featureByIdAt(current(app), Y(1499), id)?.color.fillColor).toBe(first);
  expect(featureByIdAt(current(app), Y(1500), id)?.color.fillColor).not.toBe(first);

  await app.moveTo(1650);
  const before = manifest(app);
  await app.click(`${endField(app, 1500)}-clear`);
  await save();
  expect(existsIn(current(app), 'P')).toEqual(['1000-1500']);
  expect(featureByIdAt(current(app), Y(1650), asFeatureId('Q'))?.color.fillColor).toBe(first);
  expect(issues(current(app))).toEqual([]);
  expect(preSave(current(app))).toEqual([]);
  const after = manifest(app);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(manifest(app)).toEqual(before);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(manifest(app)).toEqual(after);
});
