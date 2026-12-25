// B651: 所属変更のツールが、表示中の年に存在しなくなった対象を持ったまま確定へ進まない。
// 実際の App で、画面と同じ入口（地図・右サイドバー・一覧のチェック）から確かめる。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { REPARENT_STRINGS } from './reparent/strings';
import { APP_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type History = DomainProject['histories'][number];
const A = leafTile('a', 0, 0, 10, 10);
const B = leafTile('b', 10, 0, 10, 10, undefined, [A]);
const D = leafTile('d', -10, 0, 10, 10, undefined, [A]);
const E = leafTile('e', 40, 0, 10, 10);

const leaf = (tile: ReturnType<typeof leafTile>, name: string, year = 1000, end?: number): History =>
  history(String(tile.feature.id), [
    { year, ...(end === undefined ? {} : { end }), features: [withName(tile.feature, name)], vertices: tile.vertices },
  ]);

/** 1000 年からのエー・ビー・ディーと、1100 年からのイー。900 年には何も存在しない。 */
const WORLD: readonly History[] = [leaf(A, 'エー'), leaf(B, 'ビー'), leaf(D, 'ディー'), leaf(E, 'イー', 1100)];

async function mount(year: number): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...WORLD],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

const settle = async (app: AppBench): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await app.flush();
};
const exists = (app: AppBench, id: string): boolean => {
  const s = app.store.getState();
  return featureByIdAt(s.domain, s.currentTime, fid(id)) !== undefined;
};
const flow = (): string | null => screen.getByTestId('reparent-tool').getAttribute('data-flow');
const disabled = (testId: string): boolean => (screen.getByTestId(testId) as HTMLButtonElement).disabled;
const status = (app: AppBench): string => app.text('statusbar-result');
/** 対象から外した知らせが、ステータスバーに出ている回数。 */
const goneNotices = (app: AppBench): number => status(app).split(APP_STRINGS.toolFeatureTargetGoneByTime).length - 1;

async function menuItem(app: AppBench, lon: number, lat: number, kind: string): Promise<void> {
  await app.rightClick('reparent-input-layer', lon, lat);
  const item = screen.getByTestId('context-menu').querySelector<HTMLElement>(`[data-item-kind="${kind}"]`);
  if (item === null) throw new Error(`右クリックのメニューに ${kind} が無い`);
  act(() => {
    fireEvent.click(item);
  });
  await app.flush();
  await settle(app);
}
async function deleteAllYears(app: AppBench, lon: number, lat: number): Promise<void> {
  await menuItem(app, lon, lat, 'delete');
  await app.click('delete-impact-confirm');
  await settle(app);
}
async function endHere(app: AppBench, lon: number, lat: number): Promise<void> {
  await menuItem(app, lon, lat, 'endHere');
  if (app.has('end-here-impact-confirm')) await app.click('end-here-impact-confirm');
  await settle(app);
}

/** 対象を離して、対象を選ぶ所へ戻っている。確定へ進むボタンは押せない。 */
function expectReleased(app: AppBench): void {
  expect(app.text('reparent-target')).toBe('');
  expect(flow()).toBe('pick-target');
  expect(app.text('option-bar-next-step')).toBe(REPARENT_STRINGS.guidePickTarget);
  expect(disabled('reparent-confirm')).toBe(true);
  expect(disabled('reparent-confirm-none')).toBe(true);
  expect(disabled('reparent-create-parent')).toBe(true);
  expect(app.has('reparent-options-dialog')).toBe(false);
}

describe('B651: 地図で選択した対象が表示中の年に存在しなくなる', () => {
  async function hold(year = 1150): Promise<AppBench> {
    const app = await mount(year);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', -5, 5);
    expect(app.text('reparent-target')).toBe('d');
    return app;
  }

  it('すべての年から削除すると対象を離す（削除の結果が知らせになる）', async () => {
    const app = await hold();
    await deleteAllYears(app, -5, 5);
    expect(exists(app, 'd')).toBe(false);
    expectReleased(app);
    expect(status(app)).toContain('ディー');
    expect(goneNotices(app)).toBe(0);
  });

  it('この年で終了すると対象を離し、終了の結果に続けて知らせる', async () => {
    const app = await hold();
    await endHere(app, -5, 5);
    expect(exists(app, 'd')).toBe(false);
    expectReleased(app);
    expect(status(app)).toContain(PROPERTY_STRINGS.endHereDone('ディー', '1150年'));
    expect(goneNotices(app)).toBe(1);
  });

  it('対象が存在しない年へ移動すると対象を離して知らせる', async () => {
    const app = await hold();
    await app.moveTo(900);
    expect(exists(app, 'd')).toBe(false);
    expectReleased(app);
    expect(goneNotices(app)).toBe(1);
  });

  it('別のファイルを開いて対象が無くなったときは、対象から外したとは知らせない', async () => {
    const app = await hold();
    await app.open({ ...buildEmptyProject(), histories: [leaf(A, 'エー')] });
    await settle(app);
    expect(app.has('reparent-tool')).toBe(false);
    expect(goneNotices(app)).toBe(0);
  });

  it('離した対象は、取り消しや年の移動で再び存在するようになっても対象に戻らない', async () => {
    const app = await hold();
    await endHere(app, -5, 5);
    expectReleased(app);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await settle(app);
    expect(exists(app, 'd')).toBe(true);
    expectReleased(app);

    await app.tap('reparent-input-layer', -5, 5);
    expect(app.text('reparent-target')).toBe('d');
    await app.moveTo(900);
    expectReleased(app);
    await app.moveTo(1150);
    expect(exists(app, 'd')).toBe(true);
    expectReleased(app);
  });
});

describe('B651: 右サイドバーの上位領域の行から対象にした地物が存在しなくなる', () => {
  it('確認の画面を閉じた後に存在しない年へ移動すると、対象を離して知らせる', async () => {
    const app = await mount(1150);
    await app.click('feature-list-item-d');
    await app.click('parent-pick');
    expect(app.has('reparent-options-dialog')).toBe(true);
    await app.click('reparent-options-cancel');
    expect(app.text('reparent-target')).toBe('d');
    await app.moveTo(900);
    expectReleased(app);
    expect(goneNotices(app)).toBe(1);
    // 選択は保つ（B26）。対象の欄は、選択中の地物が存在しないことを表示する（B158）。
    expect(app.store.getState().activeFeature).toBe(fid('d'));
  });
});

describe('B651: 一覧のチェックから対象にした地物の一部が存在しなくなる', () => {
  async function holdMarked(marks: readonly string[]): Promise<AppBench> {
    const app = await mount(1150);
    for (const id of marks) await app.click(`ledger-mark-${id}`);
    await app.click('tool-edit.reparent');
    return app;
  }
  const dialogTitle = (): string => screen.getByTestId('reparent-options-dialog').getAttribute('aria-label') ?? '';

  it('年の移動では、存在しない地物だけを対象から外し、チェックの解除として知らせる', async () => {
    const app = await holdMarked(['b', 'e']);
    await app.moveTo(1050);
    expect(exists(app, 'e')).toBe(false);
    expect(app.text('reparent-target')).toBe('b');
    expect(status(app)).toContain(APP_STRINGS.markDroppedByTime(1));
    expect(goneNotices(app)).toBe(0);
    await app.click('reparent-confirm-none');
    expect(dialogTitle()).toContain(REPARENT_STRINGS.optionsTitleWithCount(1));
  });

  it('この年で終了した地物だけを対象から外して知らせ、残りを持ち続ける', async () => {
    const app = await holdMarked(['b', 'd']);
    await endHere(app, -5, 5);
    expect(exists(app, 'd')).toBe(false);
    expect(app.text('reparent-target')).toBe('b');
    expect(flow()).toBe('pick-parent');
    expect(status(app)).toContain(PROPERTY_STRINGS.endHereDone('ディー', '1150年'));
    expect(goneNotices(app)).toBe(1);
    await app.click('reparent-confirm-none');
    expect(dialogTitle()).toContain(REPARENT_STRINGS.optionsTitleWithCount(1));
  });

  it('全部が存在しない年へ移動すると、対象が無くなり確定へ進めない', async () => {
    const app = await holdMarked(['b', 'd']);
    await app.moveTo(900);
    expectReleased(app);
    expect(status(app)).toContain(APP_STRINGS.markDroppedByTime(2));
    expect(goneNotices(app)).toBe(0);
  });
});

describe('B651: 一覧のチェックから対象にした地物を、すべての年から削除する', () => {
  it('削除の結果だけを表示し、残りを持ち続ける', async () => {
    const app = await mount(1150);
    for (const id of ['b', 'd']) await app.click(`ledger-mark-${id}`);
    await app.click('tool-edit.reparent');
    await deleteAllYears(app, -5, 5);
    expect(exists(app, 'd')).toBe(false);
    expect(app.text('reparent-target')).toBe('b');
    expect(status(app)).toContain('ディー');
    expect(goneNotices(app)).toBe(0);
  });
});

describe('B651: 行き先に選択した地物が存在しなくなる', () => {
  it('行き先を未選択に戻し、確認の画面で行き先を選び直せる', async () => {
    const app = await mount(1150);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', -5, 5);
    await app.tap('reparent-input-layer', 45, 5);
    expect(app.text('reparent-parent')).toBe('e');
    await app.moveTo(1050);
    expect(exists(app, 'e')).toBe(false);
    expect(app.text('reparent-target')).toBe('d');
    expect(app.text('reparent-parent')).toBe('');
    expect(app.text('option-bar-next-step')).toBe(REPARENT_STRINGS.guidePickParent);
    await app.click('reparent-confirm');
    expect(app.has('reparent-options-dialog')).toBe(true);
    expect(app.has('reparent-parent-existing-pick-item-e')).toBe(false);
    await app.click('reparent-parent-existing-pick-item-a');
    await waitFor(() => expect(disabled('reparent-options-confirm'), app.text('reparent-options-message')).toBe(false));
  });
});
