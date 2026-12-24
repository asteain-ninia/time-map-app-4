// B533: 時間軸の範囲の外にある歴史の錨へ行く入口が、範囲の端の年へ黙って移らず、理由を言うこと。
// B534: 別の書類を開く・新規作成の後に、前の書類の一時的な状態が残らないこと（取りやめ・失敗では残ること）。
// どちらも実際の App を画面の入口から動かして見る。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { eachInOwnSeries, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import type { LoadResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { RAIL_STRINGS } from './timeline/rail-strings';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const CAL = getCalendar('gregorian');

/** エー（1000 年と 1400 年に歴史の錨）と、1100〜1200 年だけ存在するジー。 */
function worldA(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const g = leafTile('g', 40, 30, 10, 10);
  return { ...buildEmptyProject(), histories: eachInOwnSeries([
    history('a', [
      { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
      { year: 1400, features: [withName(a.feature, 'エー改')], vertices: a.vertices },
    ]),
    history('g', [{ year: 1100, end: 1200, features: [withName(g.feature, 'ジー')], vertices: g.vertices }]),
  ], CAL) };
}

function worldB(): DomainProject {
  const z = leafTile('z', 30, 0, 10, 10);
  return { ...buildEmptyProject(), histories: [
    history('z', [{ year: 0, features: [withName(z.feature, 'ゼット')], vertices: z.vertices }]),
  ] };
}

const mount = (): Promise<AppBench> =>
  mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, worldA());

const yearOf = (app: AppBench): number => app.store.getState().currentTime.year;
const statusOf = (app: AppBench): string => app.text('statusbar-result');

function control(testId: string, selector: string): HTMLElement {
  const el = screen.getByTestId(testId).querySelector<HTMLElement>(selector);
  if (el === null) throw new Error(`${testId} に ${selector} が無い`);
  return el;
}
const yearInput = (): HTMLInputElement => control('rail-year', 'input') as HTMLInputElement;
const playButton = (): HTMLElement => control('timeline-playback', 'button');

async function menu(app: AppBench, top: string, label: string): Promise<void> {
  await app.click(top);
  const item = screen.getAllByRole('menuitem').find((el) => el.textContent?.startsWith(label));
  if (item === undefined) throw new Error(`${label} が無い`);
  act(() => { fireEvent.click(item); });
  await app.flush();
}

/** 設定の画面から時間軸の範囲を狭める（設定を保存できるのは鍵が開いているときだけ）。 */
async function narrow(app: AppBench, label: 'タイムライン最小年' | 'タイムライン最大年', year: number): Promise<void> {
  await menu(app, 'menu-tools', '設定');
  act(() => { fireEvent.change(screen.getByLabelText(label), { target: { value: String(year) } }); });
  await app.click('settings-save');
}

async function jump(app: AppBench, year: number): Promise<void> {
  act(() => {
    fireEvent.change(yearInput(), { target: { value: String(year) } });
    fireEvent.keyDown(yearInput(), { key: 'Enter' });
  });
  await app.flush();
  act(() => yearInput().blur());
}

const back = async (app: AppBench): Promise<void> => {
  act(() => { fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }); });
  await app.flush();
};

/** 右サイドバーの歴史の錨の行（年の順）。 */
const anchorRow = (index: number): HTMLElement => {
  const row = screen.getAllByRole('option').filter((el) => el.dataset.testid?.startsWith('anchor-row-'))[index];
  if (row === undefined) throw new Error('歴史の錨の行が無い');
  return row;
};
const clickRow = async (app: AppBench, index: number): Promise<void> => {
  act(() => { fireEvent.click(anchorRow(index)); });
  await app.flush();
};
const marked = (index: number): boolean => anchorRow(index).getAttribute('aria-selected') === 'true';
const historyRow = (name: string): HTMLElement => {
  const row = [...document.querySelectorAll<HTMLElement>('[data-testid^="event-list-item-"]')]
    .find((el) => el.textContent?.includes(name));
  if (row === undefined) throw new Error(`通史に ${name} が無い`);
  return row;
};
const intervalStart = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('[data-testid^="anchor-interval-start-"][data-testid$="-year"]');

const NOT_MOVED = (year: number, min: number, max: number): string =>
  RAIL_STRINGS.outOfRange(`${String(year)}年`, `${String(min)}年`, `${String(max)}年`);

describe('B533: 時間軸の範囲の外にある歴史の錨', () => {
  it('右サイドバーの行: 読むだけなら、年も印も動かず理由を言う。範囲の中の行では年と印が動き、断りの文が残らない', async () => {
    const app = await mount();
    await jump(app, 1450);
    await app.click('mode-view');
    await narrow(app, 'タイムライン最小年', 1250);
    await app.click('mode-view');
    expect(app.store.getState().mode).toBe('view');
    await app.click('feature-list-item-a');
    await clickRow(app, 0);
    expect(yearOf(app)).toBe(1450);
    expect(statusOf(app)).toContain(NOT_MOVED(1000, 1250, 10000));
    expect([marked(0), marked(1)]).toEqual([false, true]);
    // 画面上部の「次の一手」には出さない（ほかの入口で年を動かしても残るため）。
    expect(app.text('option-bar-next-step')).not.toContain('1000年');

    await clickRow(app, 1);
    expect(yearOf(app)).toBe(1400);
    expect(marked(1)).toBe(true);
    expect(statusOf(app)).toContain(RAIL_STRINGS.movedTo('1400年'));
  });

  it('右サイドバーの行: 編集できるなら、年は動かさず理由を言い、その歴史の錨の存続期間を直す道は残る', async () => {
    const app = await mount();
    await jump(app, 1450);
    await app.click('mode-view');
    await app.click('feature-list-item-a');
    await narrow(app, 'タイムライン最小年', 1250);
    await clickRow(app, 0);
    expect(yearOf(app)).toBe(1450);
    expect(statusOf(app)).toContain(NOT_MOVED(1000, 1250, 10000));
    expect(intervalStart()?.value).toBe('1000');
  });

  it('右サイドバーの行: 存続期間の入力があれば、範囲の外の行へ印を移す前に聞く。戻れば印も入力も残り、捨てれば移った行を年を動かさず保存できる', async () => {
    const app = await mount();
    await jump(app, 1450);
    await app.click('mode-view');
    await app.click('feature-list-item-a');
    await narrow(app, 'タイムライン最小年', 1250);
    const typeStart = (value: string): void => {
      act(() => { fireEvent.change(intervalStart()!, { target: { value } }); });
    };
    await clickRow(app, 1);
    await jump(app, 1450);
    typeStart('1410');

    await clickRow(app, 0);
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    await app.click('draft-discard-confirm-cancel');
    expect([yearOf(app), marked(1), intervalStart()?.value]).toEqual([1450, true, '1410']);

    await clickRow(app, 0);
    await app.click('draft-discard-confirm-confirm');
    expect([yearOf(app), marked(0), intervalStart()?.value]).toEqual([1450, true, '1000']);

    typeStart('900');
    await app.click('save-button');
    expect(yearOf(app)).toBe(1450);
    expect(app.store.getState().domain.histories.find((h) => h.featureId === 'a')?.series.entries.map((e) => e.start.year))
      .toEqual([900, 1400]);
    expect(screen.queryByTestId('draft-discard-confirm')).toBeNull();
    expect([marked(0), intervalStart()?.value]).toEqual([true, '900']);
  });

  it('通史の行: 年を動かさず理由を言う。範囲の外だけに存在する地物も選べて、存続期間を直す道が残る', async () => {
    const app = await mount();
    await jump(app, 1450);
    await app.click('mode-view');
    await narrow(app, 'タイムライン最小年', 1250);
    await app.click('list-mode-history');
    act(() => { fireEvent.click(historyRow('ジー')); });
    await app.flush();
    expect(yearOf(app)).toBe(1450);
    expect(statusOf(app)).toContain(NOT_MOVED(1100, 1250, 10000));
    expect(app.store.getState().activeFeature).toBe('g');
    await clickRow(app, 0);
    expect(yearOf(app)).toBe(1450);
    expect(intervalStart()?.value).toBe('1100');
  });

  it('Alt+←: 範囲の外の年へは動かさず理由を言い、次の Alt+← はその前にいた年へ戻る', async () => {
    const app = await mount();
    await jump(app, 1300);
    await jump(app, 1500);
    await jump(app, 1200);
    await app.click('mode-view');
    await narrow(app, 'タイムライン最大年', 1400);
    await back(app);
    expect(yearOf(app)).toBe(1200);
    expect(statusOf(app)).toContain(NOT_MOVED(1500, 0, 1400));
    await back(app);
    expect(yearOf(app)).toBe(1300);
    expect(statusOf(app)).toContain(RAIL_STRINGS.movedTo('1300年'));
  });
});

describe('B534: 開く・新規作成の後に、前の書類の一時的な状態が残らない', () => {
  const openWith = async (app: AppBench, answer: LoadResponse): Promise<void> => {
    app.api.next = async () => answer;
    // メニューを開くと再生が止まるので、打鍵から入る。
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
  };
  const replacements: readonly (readonly [string, (app: AppBench) => Promise<void>])[] = [
    ['開く', (app) => openWith(app, loadedResponse(worldB()))],
    ['新規作成', (app) => app.key('n', { ctrlKey: true, code: 'KeyN' })],
  ];
  const nonReplacements: readonly (readonly [string, LoadResponse])[] = [
    ['取りやめ', { ok: false, reason: 'cancelled' }],
    ['失敗', { ok: false, reason: 'read-failed', message: '読めません' }],
  ];

  /** 戻れる年・再生・作業のまとまりの式と種類・年の欄の打ちかけを、前の書類に作る。 */
  const prepare = async (app: AppBench): Promise<void> => {
    // 再生の刻みだけを止める。実時間のままだと、PC が混んでいるときに 1 コマ進んで、戻れる年が 1 つ増える。
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await jump(app, 1300);
    await jump(app, 1500);
    act(() => { fireEvent.change(screen.getByTestId('bundle-preset'), { target: { value: 'kana-sea' } }); });
    act(() => { fireEvent.change(screen.getByTestId('bundle-expression'), { target: { value: '^前の書類の式' } }); });
    act(() => { fireEvent.change(yearInput(), { target: { value: '77' } }); });
    act(() => { fireEvent.click(playButton()); });
    await app.flush();
    expect(playButton().getAttribute('aria-pressed')).toBe('true');
  };

  for (const [name, replace] of replacements) {
    it(`${name}: 戻れる年・再生・作業のまとまりの式と種類・年の欄の打ちかけを捨てる`, async () => {
      const app = await mount();
      const preset = (screen.getByTestId('bundle-preset') as HTMLSelectElement).value;
      const expression = (screen.queryByTestId('bundle-expression') as HTMLInputElement | null)?.value;
      await prepare(app);
      const nonce = app.store.getState().projectLoadNonce;
      await replace(app);
      expect(app.store.getState().projectLoadNonce).toBe(nonce + 1);

      expect(playButton().getAttribute('aria-pressed')).toBe('false');
      expect((screen.getByTestId('bundle-preset') as HTMLSelectElement).value).toBe(preset);
      expect((screen.queryByTestId('bundle-expression') as HTMLInputElement | null)?.value).toBe(expression);
      expect(yearInput().value).toBe('0');
      await back(app);
      expect(yearOf(app)).toBe(0);
      expect(statusOf(app)).toContain(RAIL_STRINGS.noBackHistory);
      // 新しい書類の中での移動は、今までどおり戻れる。
      await jump(app, 200);
      await back(app);
      expect(yearOf(app)).toBe(0);
    });
  }

  for (const [name, answer] of nonReplacements) {
    it(`開くの${name}: どれも残る`, async () => {
      const app = await mount();
      await prepare(app);
      const nonce = app.store.getState().projectLoadNonce;
      await openWith(app, answer);
      expect(app.store.getState().projectLoadNonce).toBe(nonce);
      expect((screen.getByTestId('bundle-preset') as HTMLSelectElement).value).toBe('kana-sea');
      expect((screen.getByTestId('bundle-expression') as HTMLInputElement).value).toBe('^前の書類の式');
      expect(yearInput().value).toBe('77');
      expect(playButton().getAttribute('aria-pressed')).toBe('true');
      act(() => { fireEvent.click(playButton()); });
      await app.flush();
      await jump(app, 1700);
      await back(app);
      await back(app);
      expect(yearOf(app)).toBe(1300);
    });
  }

  it('開く: 右サイドバーの保存の断りの文を、次の書類へ持ち込まない', async () => {
    const app = await mount();
    await jump(app, 1450);
    await app.click('mode-view');
    await app.click('feature-list-item-a');
    const memo = control('property-panel', 'textarea');
    act(() => { fireEvent.change(memo, { target: { value: 'x'.repeat(200_000) } }); });
    await app.click('save-button');
    expect(app.has('save-message')).toBe(true);
    act(() => { fireEvent.change(memo, { target: { value: '' } }); });
    await openWith(app, loadedResponse(worldB()));
    await app.click('mode-view');
    await app.click('feature-list-item-z');
    expect(app.has('property-panel')).toBe(true);
    expect(app.has('save-message')).toBe(false);
  });
});
