// B488: 面・線・点の追加で Enter を押しっぱなしにしても、名前を入れる段を通り越して保存しない。
// 実際の App で、形を確定する Enter → 名前の欄へ焦点 → 繰り返しの Enter、の順をそのまま通す。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { AddPropertyForm } from './add/AddPropertyForm';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * 焦点のある要素へ Enter の打鍵を 1 回送る。`repeat` は押しっぱなしの繰り返しか。
 *
 * ブラウザは、止められなかった Enter を form の中の文字の欄で受けると、その form を送信する。jsdom は
 * しないので、その既定の動きだけをここで補う（止められた打鍵では送信しない）。戻り値は、打鍵が
 * 止められなかったか。
 */
function pressEnter(repeat: boolean): boolean {
  const target = document.activeElement ?? document.body;
  let unprevented = true;
  act(() => {
    unprevented = fireEvent.keyDown(target, { key: 'Enter', code: 'Enter', repeat });
  });
  if (unprevented && target instanceof HTMLInputElement && target.form !== null) {
    const form = target.form;
    act(() => {
      fireEvent.submit(form);
    });
  }
  return unprevented;
}

/** Enter を押しっぱなしにする（最初の 1 回と、続く繰り返し）。 */
async function holdEnter(app: AppBench, repeats: number): Promise<void> {
  pressEnter(false);
  await app.flush();
  for (let i = 0; i < repeats; i += 1) {
    pressEnter(true);
    await app.flush();
  }
}

const TOOLS = [
  ['面', 'tool-add.area', [[10, 10], [30, 10], [30, 30]]],
  ['線', 'tool-add.line', [[10, 10], [30, 10]]],
  ['点', 'tool-add.point', [[10, 10]]],
] as const;

describe('B488: Enter を押しっぱなしにしても、名前を入れる前に保存しない', () => {
  it.each(TOOLS)('%s: 形を確定した Enter の繰り返しは、開いた名前の欄で保存にならない', async (_label, tool, points) => {
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject());
    await app.moveTo(1500);
    await app.click('mode-view');
    await app.click(tool);
    for (const [x, y] of points) await app.tap('add-input-layer', x, y);
    const before = app.store.getState().domain;

    await holdEnter(app, 5);

    // 形は確定して名前の欄が開き、そこで止まっている。記録は増えていない。
    expect(app.has('add-property-form')).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId('add-name'));
    expect(app.store.getState().domain).toBe(before);

    // 離してから名前を打って押し直した Enter は、今までどおり保存する。
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '名前あり' } });
    pressEnter(false);
    await app.flush();
    expect(app.has('add-property-form')).toBe(false);
    const after = app.store.getState().domain;
    expect(after.histories).toHaveLength(before.histories.length + 1);
    expect(JSON.stringify(after.histories.at(-1))).toContain('名前あり');
  });

  it('名前の欄・種別の欄・［保存］のどこに焦点があっても、繰り返しの Enter は止め、押し直した Enter は止めない', () => {
    const onSave = vi.fn();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[]}
        defaultParentId={null}
        currentTime={timePointYear(1200)}
        onChooseParent={vi.fn()}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    for (const testId of ['add-name', 'add-kind-label', 'add-save']) {
      act(() => screen.getByTestId(testId).focus());
      expect(pressEnter(true)).toBe(false);
    }
    expect(onSave).not.toHaveBeenCalled();
    act(() => screen.getByTestId('add-name').focus());
    expect(pressEnter(false)).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
