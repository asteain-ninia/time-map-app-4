// 削除の確認を待つ間、別の操作が背後の画面へすり抜けないことを、App の実際の接続で確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { referencedVertexIds } from '../domain/feature';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const tiles = [leafTile('a', 0, 0, 10, 10), leafTile('b', 30, 0, 10, 10), leafTile('c', 60, 0, 10, 10)];

async function setup(vertex: boolean) {
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: tiles.map(tile => history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])),
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  const select = async (id: string): Promise<void> => {
    await app.tap('map-input-layer', ({ a: 5, b: 35, c: 65 })[id as 'a' | 'b' | 'c'], 5);
    expect(app.store.getState().selection.activeFeature).toBe(fid(id));
  };
  const original = app.store.getState().domain;
  await select('c');
  await app.key('Delete', { code: 'Delete' });
  await app.click('delete-impact-confirm');
  const edited = app.store.getState().domain;
  expect(edited).not.toBe(original);
  expect(featureByIdAt(edited, app.store.getState().currentTime, fid('c'))).toBeUndefined();
  await select('a');
  const corner = tiles[0]!.vertices[0]!.id;
  if (vertex) {
    await app.click('tool-edit.vertex');
    act(() => app.store.getState().replaceVertexSelection(fid('a'), [corner]));
    await app.flush();
  }
  await app.key('Delete', { code: 'Delete' });
  const prefix = vertex ? 'vertex-delete-impact' : 'delete-impact';
  expect(app.has(prefix)).toBe(true);
  return { app, prefix, select, original, edited, corner };
}

describe('削除確認中の操作', () => {
  it.each([false, true])('頂点削除=%s: 年・Undo・別ファイル・選択を止め、取りやめた後は操作できる', async (vertex) => {
    const { app, prefix, select, original, edited } = await setup(vertex);
    const before = app.store.getState();
    const dialog = screen.getByTestId(prefix);
    expect(dialog).toHaveFocus();
    const text = dialog.textContent;
    let opens = 0;
    app.api.next = async () => { opens++; return loadedResponse(buildEmptyProject()); };
    const unchanged = () => {
      const now = app.store.getState();
      expect(now.domain).toBe(edited);
      expect(now.currentTime).toEqual(before.currentTime);
      expect(now.selection).toEqual(before.selection);
      expect(now.projectLoadNonce).toBe(before.projectLoadNonce);
      expect(dialog).toBeInTheDocument();
      expect(dialog.textContent).toBe(text);
    };
    await app.key('ArrowLeft', { altKey: true, code: 'ArrowLeft' });
    unchanged();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    unchanged();
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await app.key('n', { ctrlKey: true, code: 'KeyN' });
    const file = new File(['x'], 'other.gimoza');
    Object.defineProperty(file, 'path', { value: '/tmp/other.gimoza' });
    act(() => { fireEvent.drop(dialog, { dataTransfer: { files: [file], types: ['Files'] } }); });
    await app.flush();
    expect(opens).toBe(0);
    unchanged();
    // 背面の選択へ Tab が抜けない。jsdom は座標による重なり判定を行わないので、クリック先は
    // オーバーレイそのものになる。
    for (let i = 0; i < 4; i++) {
      await app.key('Tab', { shiftKey: i % 2 === 0 });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await app.key('ArrowDown', { code: 'ArrowDown' });
    act(() => {
      const backdrop = screen.getByTestId(`${prefix}-backdrop`);
      fireEvent.pointerDown(backdrop, { button: 0 });
      fireEvent.click(backdrop);
    });
    await app.flush();
    unchanged();
    await app.key('Escape');
    expect(app.has(prefix)).toBe(false);
    expect(opens).toBe(0);
    expect(app.store.getState().domain).toBe(edited);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(original);
    await app.key('ArrowLeft', { altKey: true, code: 'ArrowLeft' });
    expect(app.store.getState().currentTime).not.toEqual(before.currentTime);
    await app.moveTo(1200);
    await select('b');
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    if (app.has('unsaved-discard')) await app.click('unsaved-discard');
    expect(opens).toBe(1);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce + 1);
  });

  it.each([false, true])('頂点削除=%s: 割り込みを試みても確定は元の対象だけに効き、一回で戻る', async (vertex) => {
    const { app, prefix, edited, corner } = await setup(vertex);
    const { currentTime, selection } = app.store.getState();
    await app.key('ArrowLeft', { altKey: true, code: 'ArrowLeft' });
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await app.key('ArrowDown', { code: 'ArrowDown' });
    expect(app.store.getState().selection).toEqual(selection);
    expect(app.store.getState().currentTime).toEqual(currentTime);
    await app.click(`${prefix}-confirm`);
    expect(app.has(prefix)).toBe(false);
    const after = app.store.getState().domain;
    expect(after).not.toBe(edited);
    const a = featureByIdAt(after, currentTime, fid('a'));
    if (vertex) {
      expect(a).toBeDefined();
      expect(referencedVertexIds(a!)).not.toContain(corner);
    } else expect(a).toBeUndefined();
    expect(featureByIdAt(after, currentTime, fid('b'))).toEqual(featureByIdAt(edited, currentTime, fid('b')));
    expect(featureByIdAt(after, currentTime, fid('c'))).toBeUndefined();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(edited);
  });
});
