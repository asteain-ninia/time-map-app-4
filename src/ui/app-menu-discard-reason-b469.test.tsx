// B469: 右クリックの項目を押して「未確定の変更を破棄しますか」が出たとき、理由の文が押した操作と合う。
// 右サイドバーの入力の有無・押した場所（地図・一覧）・選択しているツールによらない。実際の App で
// 確認する。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { DRAFT_DISCARD_STRINGS } from './shell/strings';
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

/** 描きかけを持つツール。`points` は確定できる数の点。 */
const DRAWINGS = {
  knife: { tool: 'tool-edit.knife', grabs: false, points: [[10, -5], [10, 25]] },
  'ring-edit': { tool: 'tool-edit.ring', grabs: true, points: [[5, 5], [10, 5], [10, 10]] },
  drill: { tool: 'tool-edit.drill', grabs: true, points: [[5, 5], [10, 5], [10, 10]] },
  add: { tool: 'tool-add.area', grabs: false, points: [[0, 40], [10, 40], [10, 50]] },
} as const;
type Layer = keyof typeof DRAWINGS;

/** 離れた面「エー」「ビー」。「エー」を選び、`typed` なら右サイドバーの名前を入力したままにして、`layer` で点を打つ。 */
async function drawing(layer: Layer, typed: boolean): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 60, 0, 20, 20);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(1500);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  const { tool, grabs, points } = DRAWINGS[layer];
  await app.click(tool);
  if (grabs) await app.tap(`${layer}-input-layer`, 3, 15);
  for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
  if (typed) {
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '編集中' } });
    });
    await app.flush();
  }
  return app;
}

/** 「ビー」を地図か一覧で右クリックし、`label` の項目を押す。 */
async function pressOnB(app: AppBench, layer: Layer, from: '地図' | '一覧', label: string): Promise<void> {
  if (from === '地図') await app.rightClick(`${layer}-input-layer`, 70, 10);
  else {
    act(() => {
      fireEvent.contextMenu(screen.getByTestId('ledger-row-b'));
    });
    await app.flush();
  }
  const item = screen.getAllByTestId('context-menu-item').find((el) => el.textContent === label);
  if (item === undefined) throw new Error(`${label} の項目が無い`);
  act(() => {
    fireEvent.click(item);
  });
  await app.flush();
}

const layers = Object.keys(DRAWINGS) as Layer[];
const cases = layers.flatMap((layer) =>
  ([true, false] as const).flatMap((typed) => (['地図', '一覧'] as const).map((from) => [layer, typed, from] as const)),
);

describe('B469: 右クリックの項目を押したときの、破棄の確認の理由', () => {
  it.each(cases)('［所属を変更］はツールを切り替えると言う: %s・右サイドバーの入力 %s・%s', async (layer, typed, from) => {
    const app = await drawing(layer, typed);
    await pressOnB(app, layer, from, CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation);
    const n = DRAWINGS[layer].points.length;
    expect(app.text(`${layer}-draft-discard-confirm`)).toContain(DRAFT_DISCARD_STRINGS.message(n, 'tool'));
    // ［破棄する］の後は、言ったとおり所属変更のツールになる。
    await app.click(`${layer}-draft-discard-yes`);
    if (typed) await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().activeTool).toBe('edit.reparent');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
  });

  it.each(['地図', '一覧'] as const)('［分割］もツールを切り替えると言う: %s', async (from) => {
    const app = await drawing('ring-edit', true);
    await pressOnB(app, 'ring-edit', from, CONTEXT_MENU_ITEM_MESSAGES.split);
    expect(app.text('ring-edit-draft-discard-confirm')).toContain(DRAFT_DISCARD_STRINGS.message(3, 'tool'));
    await app.click('ring-edit-draft-discard-yes');
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().activeTool).toBe('edit.knife');
  });

  it.each(cases)('［プロパティを編集］は別の地物を選択すると言い、一覧とは言わない: %s・右サイドバーの入力 %s・%s', async (layer, typed, from) => {
    const app = await drawing(layer, typed);
    const { activeTool } = app.store.getState();
    await pressOnB(app, layer, from, CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    const text = app.text(`${layer}-draft-discard-confirm`);
    expect(text).toContain('別の地物を選択すると破棄されます。');
    expect(text).not.toContain('一覧で');
    await app.click(`${layer}-draft-discard-yes`);
    if (typed) await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().activeTool).toBe(activeTool);
    expect(app.store.getState().activeFeature).toBe(fid('b'));
  });
});
