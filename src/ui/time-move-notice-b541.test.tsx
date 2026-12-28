// @vitest-environment jsdom
// B541: 利用者の操作で年を移ったら、どの入口からでも「○年へ移動しました。」を今の年で言う（前の移動の文が残らない）。
// 移った先に選んだ地物が居なければ、続けて言う。
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { ORIGIN_KIND } from '../domain/feature-origin';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/index';

import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { APP_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';
import { RAIL_STRINGS } from './timeline/rail-strings';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** a（エー）は 1000 年から、1200 年にも記録がある。g（ジー）は 1100〜1400 年だけ居る。p（ピー）は c を下位領域に持つ。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const g = leafTile('g', 40, 30, 10, 10);
  const c = leafTile('c', -40, 0, 10, 10, 'p');
  return {
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 1200, features: [withName(a.feature, 'エー改')], vertices: a.vertices },
      ]),
      history('g', [{ year: 1100, end: 1400, features: [withName(g.feature, 'ジー')], vertices: g.vertices }]),
      history('p', [{ year: 1000, features: [withName(aggregate('p'), 'ピー')], vertices: [] }]),
      history('c', [{ year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** `selected` を選び、下の年の欄で 1200 年へ移ったところまで進める。 */
async function openMovedTo1200(selected?: string, root = world()): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1150);
  await app.click('mode-view');
  if (selected !== undefined) await app.click(`feature-list-item-${selected}`);
  type(document.querySelector('[data-testid="rail-year"] input'), '1200');
  await app.click('rail-jump');
  expect(result(app)).toContain(RAIL_STRINGS.movedTo('1200年'));
  return app;
}

const result = (app: AppBench): string => app.text('statusbar-result').replace(/×$/, '');

function type(el: Element | null, value: string): void {
  if (el === null) throw new Error('欄が無い');
  act(() => {
    fireEvent.change(el, { target: { value } });
  });
}

/** Ctrl+P で年を打って Enter。 */
async function jumpByPalette(app: AppBench, year: string): Promise<void> {
  await app.key('p', { ctrlKey: true, code: 'KeyP' });
  const input = document.querySelector('[data-testid="jump-palette-input"]');
  type(input, year);
  act(() => {
    fireEvent.keyDown(input!, { key: 'Enter' });
  });
  await app.flush();
}

describe('年を移った知らせ（B541）', () => {
  it('Ctrl+P で年へ移る', async () => {
    const app = await openMovedTo1200();
    await jumpByPalette(app, '1300');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1300年'));
  });

  it('Ctrl+P で、選んだ地物が居ない年へ移ると、居ないことも言う', async () => {
    const app = await openMovedTo1200('g');
    await jumpByPalette(app, '1600');
    expect(result(app)).toBe(
      RAIL_STRINGS.movedTo('1600年') + APP_STRINGS.selectionAbsentAtYear('ジー', '1600年'),
    );
  });

  it('B778: 結合でできた地物と元の地物の名前が同じなら、どちらの地物が存在しないのかも言う', async () => {
    const m = leafTile('m', 40, 30, 10, 10);
    const base = world();
    const root: DomainProject = {
      ...base,
      histories: [
        ...base.histories,
        history('m', [{ year: 1400, features: [withName(m.feature, 'ジー')], vertices: m.vertices }]),
      ],
      origins: [{ featureId: fid('m'), kind: ORIGIN_KIND.Merge, sources: [{ id: fid('g'), name: 'ジー' }] }],
    };
    const app = await openMovedTo1200('g', root);
    await jumpByPalette(app, '1500');
    expect(result(app)).toBe(
      `${RAIL_STRINGS.movedTo('1500年')}選択中の結合前の「ジー」は1500年には存在しません（1400年に結合。選択状態は維持しています）。`,
    );
    await app.click('feature-list-item-m');
    await jumpByPalette(app, '1300');
    expect(result(app)).toBe(
      `${RAIL_STRINGS.movedTo('1300年')}選択中の結合後の「ジー」は1300年には存在しません（1400年に結合。選択状態は維持しています）。`,
    );
    // 同じ名前の地物が無い年では、名前だけで分かる。
    await jumpByPalette(app, '1050');
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1050年') + APP_STRINGS.selectionAbsentAtYear('ジー', '1050年'));
  });

  it('B778: 結合でできた後、次の結合の元になった地物は、移動先に合うほうの結合を言う', async () => {
    const m = leafTile('m', 40, 30, 10, 10);
    const n = leafTile('n', 40, 30, 10, 10);
    const base = world();
    const root: DomainProject = {
      ...base,
      histories: [
        ...base.histories,
        history('m', [{ year: 1400, end: 1800, features: [withName(m.feature, 'ジー')], vertices: m.vertices }]),
        history('n', [{ year: 1800, features: [withName(n.feature, 'ジー')], vertices: n.vertices }]),
      ],
      origins: [
        { featureId: fid('m'), kind: ORIGIN_KIND.Merge, sources: [{ id: fid('g'), name: 'ジー' }] },
        { featureId: fid('n'), kind: ORIGIN_KIND.Merge, sources: [{ id: fid('m'), name: 'ジー' }] },
      ],
    };
    const app = await openMovedTo1200(undefined, root);
    await jumpByPalette(app, '1500');
    await app.click('feature-list-item-m');
    await jumpByPalette(app, '1900');
    expect(result(app)).toContain('選択中の結合前の「ジー」は1900年には存在しません（1800年に結合。');
    await jumpByPalette(app, '1300');
    expect(result(app)).toContain('選択中の結合後の「ジー」は1300年には存在しません（1400年に結合。');
  });

  it('右サイドバーの歴史の錨の行で移る', async () => {
    const app = await openMovedTo1200('a');
    await app.click('anchor-row-anchor-a-0');
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1000年'));
  });

  it('いま見ている年の行を押しただけなら、直前の結果の文を消さない', async () => {
    const app = await openMovedTo1200('a');
    const name = document.querySelector(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`);
    type(name, '新しい名前');
    await app.click('save-button');
    const saved = result(app);
    expect(saved).not.toContain(RAIL_STRINGS.movedTo('1200年'));
    await app.click('anchor-row-anchor-a-1');
    expect(result(app)).toBe(saved);
  });

  it('地物一覧の年表の行で移る。選んでいた地物が居ない年でも、行の地物を選び直すので「存在しません」とは言わない', async () => {
    const app = await openMovedTo1200('g');
    await app.click('list-mode-history');
    await app.click('event-list-item-anchor-a-0');
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1000年'));
  });

  it('地物一覧の年表の行で、下位領域に代わって描かれない上位領域を選ぶと、枠線で描いていることを移動の文に続けて言う', async () => {
    const app = await openMovedTo1200('g');
    await app.click('list-mode-history');
    act(() => app.store.getState().setGlobalDepth(1));
    await app.click('event-list-item-anchor-p-0');
    expect(app.store.getState().activeFeature).toBe(fid('p'));
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1000年') + APP_STRINGS.forcedOutline('ピー'));
  });

  it('時間軸の右クリック「この錨の開始年を変える」の知らせは、移ったことだけを 1 度言う', async () => {
    const app = await openMovedTo1200('p');
    const { readRailObservation } = await import('./e2e/rail-observation');
    const lane = document.querySelector<HTMLElement>('[data-testid="anchor-lane"]')!;
    const marks = readRailObservation()!.getAnchorMarkPositions();
    act(() => {
      fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks[0]! });
    });
    await app.flush();
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-rail-item="changeAnchorStart"]')!.click();
    });
    await app.flush();
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1000年'));
  });

  it('右サイドバーの未確定変更の確認で元の場所へ戻る', async () => {
    const app = await openMovedTo1200('a');
    const name = document.querySelector(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`);
    type(name, '保存していない名前');
    await jumpByPalette(app, '1100');
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1100年'));
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime.year).toBe(1200);
    expect(result(app)).toBe(RAIL_STRINGS.movedTo('1200年'));
  });
});
