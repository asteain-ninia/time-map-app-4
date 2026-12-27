// B591: 右サイドバーの「この地物は1500年で終了します。」の横の［存続期間を編集］。押すと「歴史の錨」の中の終了年の
// 欄が開いて、そこへフォーカスが移る。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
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

const a = leafTile('a', 0, 0, 10, 10);
const child = leafTile('child', 40, 0, 10, 10, 'land');

/** a は 1000 年と 1200 年に歴史の錨を持ち、1500 年で終わる。land は下位領域の child が 1500 年で終わるので存在しなくなる。 */
const WORLD: DomainProject = {
  ...buildEmptyProject(),
  histories: [
    history('a', [
      { year: 1000, end: 1200, features: [withName(a.feature, 'エー')], vertices: a.vertices },
      { year: 1200, end: 1500, features: [withName(a.feature, '新エー')], vertices: a.vertices },
    ]),
    history('land', [{ year: 1000, features: [withName(aggregate('land'), 'ランド')], vertices: [] }]),
    history('child', [{ year: 1000, end: 1500, features: [withName(child.feature, 'チャイルド')], vertices: child.vertices }]),
  ],
};

async function mountAt(year: number, id: string, edit = true): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, WORLD);
  if (edit) await app.click('mode-view');
  await app.moveTo(year);
  act(() => { app.store.getState().setActiveFeature(fid(id)); });
  await app.flush();
  return app;
}

/** 欄を囲む折りたたみが全部開いているか（畳んだままだと、実際の画面ではフォーカスを受け取れない）。 */
function allOpenAround(el: Element): boolean {
  for (let d = el.closest('details'); d !== null; d = d.parentElement?.closest('details') ?? null) {
    if (!d.open) return false;
  }
  return true;
}

describe('B591: 終了年の文の横の［存続期間を編集］', () => {
  it('終了年の欄が開いてフォーカスが移り、そのまま直して保存できる。表示中の年は動かない', async () => {
    const app = await mountAt(1300, 'a');
    expect(app.text('end-here-state')).toBe('この地物は1500年で終了します。');
    expect(app.text('edit-end-year')).toBe('存続期間を編集');
    await app.click('edit-end-year');
    const field = screen.getByTestId<HTMLInputElement>('anchor-interval-end-anchor-a-1-year');
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('1500');
    expect(allOpenAround(field)).toBe(true);
    expect(app.store.getState().currentTime.year).toBe(1300);
    act(() => { fireEvent.change(field, { target: { value: '1600' } }); });
    await app.click('save-button');
    expect(app.text('end-here-state')).toBe('この地物は1600年で終了します。');
  });

  it('終了年を持つ歴史の錨が後にあるときは、その錨の年へ移ってから開く', async () => {
    const app = await mountAt(1100, 'a');
    expect(app.text('end-here-state')).toBe('この地物は1500年で終了します。');
    await app.click('edit-end-year');
    expect(app.store.getState().currentTime.year).toBe(1200);
    expect(document.activeElement).toBe(screen.getByTestId('anchor-interval-end-anchor-a-1-year'));
  });

  it.each([false, true])('B1115: 頂点だけを選んだ地物の終了年（選んだ角が次の錨に無い=%s）', async (different) => {
    const later = different ? leafTile('a-new', 0, 0, 10, 10) : a;
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      ...WORLD,
      histories: [
        history('a', [
          { year: 1000, end: 1200, features: [a.feature], vertices: a.vertices },
          { year: 1200, end: 1500, features: [{ ...later.feature, id: fid('a') }], vertices: later.vertices },
        ]),
        ...WORLD.histories.slice(1),
      ],
    });
    await app.click('mode-view');
    await app.moveTo(1100);
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 0, 0);
    expect(app.store.getState().selection.activeFeature).toBeNull();
    expect(app.store.getState().selection.vertexOwner).toBe(fid('a'));
    await app.click('edit-end-year');
    expect(app.store.getState().currentTime.year).toBe(1200);
    const field = screen.getByTestId<HTMLInputElement>('anchor-interval-end-anchor-a-1-year');
    expect(allOpenAround(field)).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(app.store.getState().selection.activeFeature).toBe(different ? fid('a') : null);
    act(() => { fireEvent.change(field, { target: { value: '1600' } }); });
    await app.click('save-button');
    expect(app.text('end-here-state')).toBe(PROPERTY_STRINGS.endHereFuture('1600年'));
  });

  it('畳んだ後にもう一度押すと、また開く', async () => {
    const app = await mountAt(1300, 'a');
    await app.click('edit-end-year');
    screen.getByTestId<HTMLDetailsElement>('anchor-section').open = false;
    (document.activeElement as HTMLElement).blur();
    await app.click('edit-end-year');
    const field = screen.getByTestId('anchor-interval-end-anchor-a-1-year');
    expect(allOpenAround(field)).toBe(true);
    expect(document.activeElement).toBe(field);
  });

  it('押した後に別の地物を選択して戻っても、押していないのに欄が開いたりフォーカスが移ったりしない', async () => {
    const app = await mountAt(1300, 'a');
    await app.click('edit-end-year');
    act(() => { app.store.getState().setActiveFeature(fid('child')); });
    await app.flush();
    act(() => { app.store.getState().setActiveFeature(fid('a')); });
    await app.flush();
    expect(screen.getByTestId<HTMLDetailsElement>('anchor-section').open).toBe(false);
    expect(document.activeElement).not.toBe(screen.getByTestId('anchor-interval-end-anchor-a-1-year'));
    // もう一度押せば、また開く。
    await app.click('edit-end-year');
    expect(document.activeElement).toBe(screen.getByTestId('anchor-interval-end-anchor-a-1-year'));
  });

  it('押した後に別の歴史の錨へ移って戻っても、フォーカスは移らない', async () => {
    const app = await mountAt(1300, 'a');
    await app.click('edit-end-year');
    await app.moveTo(1100);
    await app.moveTo(1300);
    expect(document.activeElement).not.toBe(screen.getByTestId('anchor-interval-end-anchor-a-1-year'));
  });

  it('保存の前に［継続中にする］を押してあるときは、［終了を指定］へフォーカスが移る', async () => {
    const app = await mountAt(1300, 'a');
    await app.click('anchor-interval-end-anchor-a-1-clear');
    await app.click('edit-end-year');
    expect(document.activeElement).toBe(screen.getByTestId('anchor-interval-end-anchor-a-1-specify'));
  });

  it('閲覧のみでは押せない', async () => {
    await mountAt(1300, 'a', false);
    expect(screen.getByTestId('edit-end-year')).toBeDisabled();
  });

  it('下位領域が存在しなくなって終わる年は歴史の錨の終了年ではないので、ボタンを出さない', async () => {
    const app = await mountAt(1300, 'land');
    expect(app.text('end-here-state')).toContain('1500年');
    expect(app.has('edit-end-year')).toBe(false);
  });
});

/** いちばん新しい歴史の錨の印を右クリックして「この錨の開始年を変更」を押す。 */
async function changeStartFromRail(app: AppBench): Promise<void> {
  const { readRailObservation } = await import('./e2e/rail-observation');
  const lane = screen.getByTestId('anchor-lane');
  const x = readRailObservation()!.getAnchorMarkPositions().at(-1)!;
  act(() => { fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + x }); });
  await app.flush();
  act(() => { document.querySelector<HTMLButtonElement>('[data-rail-item="changeAnchorStart"]')!.click(); });
  await app.flush();
}

describe.each([
  { way: '［存続期間を編集］', field: 'end', press: (app: AppBench) => app.click('edit-end-year') },
  { way: '時間軸の右クリック', field: 'start', press: changeStartFromRail },
])('$way の途中で、未確定変更の確認が出たとき', ({ field, press }) => {
  const sectionOpen = (): boolean => screen.getByTestId<HTMLDetailsElement>('anchor-section').open;
  const yearField = (): HTMLElement => screen.getByTestId(`anchor-interval-${field}-anchor-a-1-year`);

  /** 1100 年で名前を変え、保存しないまま 1200 年の歴史の錨の存続期間を開こうとする。 */
  async function pressWithUnsavedName(): Promise<AppBench> {
    const app = await mountAt(1100, 'a');
    const name = document.querySelector(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`)!;
    act(() => { fireEvent.change(name, { target: { value: '改名エー' } }); });
    await press(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime.year).toBe(1200);
    return app;
  }

  it('［元の場所に戻る］を選ぶと、その後に押していないのに欄が開いたりフォーカスが移ったりしない', async () => {
    const app = await pressWithUnsavedName();
    expect(sectionOpen()).toBe(false);
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime.year).toBe(1100);
    expect(sectionOpen()).toBe(false);
    await app.click('save-button');
    await app.moveTo(1300);
    expect(sectionOpen()).toBe(false);
    expect(document.activeElement).not.toBe(yearField());
    act(() => { app.store.getState().setActiveFeature(fid('child')); });
    await app.flush();
    act(() => { app.store.getState().setActiveFeature(fid('a')); });
    await app.flush();
    expect(sectionOpen()).toBe(false);
    // もう一度押せば開く。
    await press(app);
    expect(allOpenAround(yearField())).toBe(true);
    expect(document.activeElement).toBe(yearField());
  });

  it('［破棄する］を選ぶと、押したとおりに欄が開く', async () => {
    const app = await pressWithUnsavedName();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1200);
    expect(allOpenAround(yearField())).toBe(true);
  });
});

describe('ナイフの途中で名前も変えてから［存続期間を編集］を押したとき', () => {
  const sectionOpen = (): boolean => screen.getByTestId<HTMLDetailsElement>('anchor-section').open;
  const endYear = (): HTMLElement => screen.getByTestId('anchor-interval-end-anchor-a-1-year');

  /** ナイフの確認で［破棄する］を選び、続けて出る未確定変更の確認まで進める。 */
  async function pressDuringCut(): Promise<AppBench> {
    const app = await mountAt(1100, 'a');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', -1, 5);
    await app.tap('knife-input-layer', 5, 5);
    const name = document.querySelector(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`)!;
    act(() => { fireEvent.change(name, { target: { value: '改名エー' } }); });
    await app.click('edit-end-year');
    expect(app.has('knife-draft-discard-confirm')).toBe(true);
    expect(sectionOpen()).toBe(false);
    await app.click('knife-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(sectionOpen()).toBe(false);
    return app;
  }

  it('未確定変更の確認で［元の場所に戻る］を選ぶと、後で年や地物を変えても欄が開かない', async () => {
    const app = await pressDuringCut();
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime.year).toBe(1100);
    expect(sectionOpen()).toBe(false);
    await app.click('save-button');
    await app.moveTo(1300);
    expect(sectionOpen()).toBe(false);
    act(() => { app.store.getState().setActiveFeature(fid('child')); });
    await app.flush();
    act(() => { app.store.getState().setActiveFeature(fid('a')); });
    await app.flush();
    expect(sectionOpen()).toBe(false);
    expect(document.activeElement).not.toBe(endYear());
  });

  it('未確定変更の確認で［破棄する］を選ぶと、終了年の欄が開く', async () => {
    const app = await pressDuringCut();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1200);
    expect(allOpenAround(endYear())).toBe(true);
  });
});
