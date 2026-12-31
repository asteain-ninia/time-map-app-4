// B630: 名前の無い地物を地物一覧で改名するとき、内部の id を名前として記録しない。

import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { history, leafTile } from '../domain/deletion/fixtures';
import { LEDGER_STRINGS } from './discovery/strings';
import { withName, type AppBench, mountInViewMode } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

/** いちばん新しい歴史の錨に記録された名前。 */
const nameOf = (app: AppBench): string | undefined =>
  app.store.getState().domain.histories[0]?.series.entries.at(-1)?.anchor.snapshot.features[0]?.attributes.name;

async function openRename(app: AppBench): Promise<HTMLInputElement> {
  act(() => {
    fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'));
  });
  await app.flush();
  return screen.getByTestId<HTMLInputElement>('ledger-name-input-a');
}

async function enter(app: AppBench): Promise<void> {
  act(() => {
    fireEvent.keyDown(screen.getByTestId('ledger-name-input-a'), { key: 'Enter' });
  });
  await app.flush();
}

async function mountNamed(name: string): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  return mountInViewMode([history('a', [{ year: 1000, features: [withName(a.feature, name)], vertices: a.vertices }])], 1100, latestStore);
}

describe('B630: 地物一覧での改名', () => {
  it('名前の無い地物の入力欄は空で始まり、そのまま Enter を押しても何も記録しない', async () => {
    const app = await mountNamed('');
    const before = app.store.getState().domain;
    const input = await openRename(app);
    expect(input.value).toBe('');
    await enter(app);
    expect(app.has('ledger-name-input-a')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(nameOf(app)).toBe('');
    expect(document.body.textContent).not.toContain(LEDGER_STRINGS.renameEmpty);
  });

  it('名前の無い地物に、入力した名前を記録する', async () => {
    const app = await mountNamed('');
    fireEvent.change(await openRename(app), { target: { value: 'エー' } });
    await enter(app);
    expect(nameOf(app)).toBe('エー');
  });

  it('名前のある地物は、記録の名前から始まり、空にして Enter を押すと確定できない', async () => {
    const app = await mountNamed('エー');
    const input = await openRename(app);
    expect(input.value).toBe('エー');
    fireEvent.change(input, { target: { value: '' } });
    await enter(app);
    expect(nameOf(app)).toBe('エー');
    expect(document.body.textContent).toContain(LEDGER_STRINGS.renameEmpty);
  });
});

describe('B1304: 編集ロック解除の案内は解除済みなら取り下げる', () => {
  const unlockButtonId = 'option-bar-next-action-ledger-unlock';

  it('一覧で選択して閲覧専用の改名を試し、ツールバーで解除しても地物の選択を保つ', async () => {
    const app = await mountNamed('エー');
    await app.click('feature-list-item-a');
    const selected = app.store.getState().selection;
    expect(app.store.getState().activeFeature).toBe('a');
    await app.click('mode-view');
    act(() => fireEvent.doubleClick(screen.getByTestId('feature-list-item-a')));
    await app.flush();
    expect(app.has(unlockButtonId)).toBe(true);
    expect(app.text('option-bar-next-step')).toContain(LEDGER_STRINGS.editRefusedViewOnly);
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.editRefusedViewOnly);
    await app.click('mode-view');
    expect(app.store.getState().selection).toEqual(selected);
    // 以前のボタンが残っていれば押すと選択が外れるという旧版の動作も捕える。
    if (app.has(unlockButtonId)) await app.click(unlockButtonId);
    expect(app.store.getState().selection).toEqual(selected);
    expect(app.has(unlockButtonId)).toBe(false);
    expect(app.text('option-bar-next-step')).not.toContain(LEDGER_STRINGS.editRefusedViewOnly);
    expect(app.text('statusbar-result')).not.toContain(LEDGER_STRINGS.editRefusedViewOnly);
  });

  it('案内のボタン自体で解除する場合も選択を保ち、ボタンは消える', async () => {
    const app = await mountNamed('エー');
    await app.click('feature-list-item-a');
    const selected = app.store.getState().selection;
    await app.click('mode-view');
    act(() => fireEvent.doubleClick(screen.getByTestId('feature-list-item-a')));
    await app.flush();
    expect(app.has(unlockButtonId)).toBe(true);
    await app.click(unlockButtonId);
    expect(app.store.getState().selection).toEqual(selected);
    expect(app.has(unlockButtonId)).toBe(false);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])('閲覧専用時の印の案内も、ロック解除後は消え、選択と印を保つ (%j)', async (modifier) => {
    const app = await mountNamed('エー');
    await app.click('feature-list-item-a');
    await app.click('ledger-mark-a');
    const s = app.store.getState();
    const selected = s.selection;
    const marked = s.ledger.marked;
    expect([...marked]).toEqual(['a']);
    const before = s.domain;
    await app.click('mode-view');
    act(() => fireEvent.click(screen.getByTestId('feature-list-item-a'), modifier));
    await app.flush();
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.markReadOnly);
    expect(app.text('option-bar-next-step')).toContain(LEDGER_STRINGS.markReadOnly);
    expect(app.has(unlockButtonId)).toBe(true);
    await app.click('mode-view');
    expect(app.store.getState().selection).toEqual(selected);
    expect(app.store.getState().ledger.marked).toEqual(marked);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has(unlockButtonId)).toBe(false);
    expect(app.text('option-bar-next-step')).not.toContain(LEDGER_STRINGS.markReadOnly);
    expect(app.text('statusbar-result')).not.toContain(LEDGER_STRINGS.markReadOnly);
    // 再び鍵を掛ければ、次の断りと案内はいつもどおり出る。
    await app.click('mode-view');
    act(() => fireEvent.click(screen.getByTestId('feature-list-item-a'), modifier));
    await app.flush();
    expect(app.has(unlockButtonId)).toBe(true);
  });
});
