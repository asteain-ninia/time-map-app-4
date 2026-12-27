// B774: 形を確定した後に、別のツールへ切り替える・Esc を押すなどで「未確定の変更を破棄しますか」が
// 表示されたとき、破棄される内容（描いた形の頂点の数と、入力した名前）が表示される。実際の App で確認する。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { TOOL_ID } from './shell/tools';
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

/** 形を確定して、名前を入力する段まで進める手順。 */
const SHAPES = {
  add: { tool: 'tool-add.area', grab: null, points: [[0, 40], [10, 40], [10, 50]], confirm: ['add-complete'], shape: '作成中の形（頂点 3 個）' },
  point: { tool: 'tool-add.point', grab: null, points: [[0, 40]], confirm: ['add-complete'], shape: '作成中の点' },
  knife: { tool: 'tool-edit.knife', grab: [3, 15], points: [[10, -5], [10, 25]], confirm: ['knife-confirm-cut', 'knife-confirm-inheritor'], shape: '作成中の分断線（頂点 2 個）' },
  drill: { tool: 'tool-edit.drill', grab: [3, 15], points: [[5, 5], [10, 5], [10, 10]], confirm: ['drill-confirm'], shape: 'くり抜く形（頂点 3 個）' },
} as const;
type ShapeKey = keyof typeof SHAPES;

async function confirmed(key: ShapeKey, upTo?: number): Promise<{ app: AppBench; layer: string }> {
  const a = leafTile('a', 0, 0, 20, 20);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
  });
  await app.moveTo(1500);
  await app.click('mode-view');
  const { tool, grab, points, confirm } = SHAPES[key];
  const layer = key === 'point' ? 'add' : key;
  await app.click(tool);
  if (grab !== null) await app.tap(`${layer}-input-layer`, grab[0], grab[1]);
  for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
  for (const id of confirm.slice(0, upTo)) {
    await screen.findByTestId(id);
    await app.click(id);
  }
  return { app, layer };
}

async function typeInto(app: AppBench, testId: string, value: string): Promise<void> {
  const input = await screen.findByTestId(testId);
  act(() => {
    fireEvent.change(input, { target: { value } });
  });
  await app.flush();
}

/** 別のツールを押して、確認の本文を読む。 */
async function bodyOf(app: AppBench, layer: string): Promise<string> {
  await app.click('tool-edit.merge');
  return app.text(`${layer}-draft-discard-confirm`);
}

const TAIL = '別のツールに切り替えると破棄されます。';

describe('B774: 破棄の確認に、何が破棄されるかを書く', () => {
  it.each(Object.keys(SHAPES) as ShapeKey[])('形を確定した後: %s', async (key) => {
    const { app, layer } = await confirmed(key);
    const { shape } = SHAPES[key];
    await screen.findByTestId('add-name');
    expect(await bodyOf(app, layer)).toContain(`${shape}があります。${TAIL}`);
    await app.click(`${layer}-draft-discard-no`);

    await typeInto(app, 'add-kind-label', '州');
    expect(await bodyOf(app, layer)).toContain(`${shape}と、入力中の内容があります。${TAIL}`);
    await app.click(`${layer}-draft-discard-no`);

    await typeInto(app, 'add-name', 'ガンマ');
    expect(await bodyOf(app, layer)).toContain(`${shape}と、入力中の内容（名前「ガンマ」）があります。${TAIL}`);
  });

  it('分割の引き継ぐ面を選ぶ段では、分断線を言う', async () => {
    const { app } = await confirmed('knife', 1);
    await screen.findByTestId('knife-inheritor-dialog');
    // 引き継ぐ面を選ぶ画面が出ている間に、鍵盤でツールを切り替えたのと同じ動き。
    act(() => app.store.getState().setActiveTool(TOOL_ID.EditMerge));
    await app.flush();
    expect(app.text('knife-draft-discard-confirm')).toContain(`作成中の分断線（頂点 2 個）があります。${TAIL}`);
  });
});
