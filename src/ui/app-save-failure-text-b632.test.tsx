// B632: 保存に失敗したときの文に、「Error: …」や英字の内部の文を出さない。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { history, leafTile } from '../domain/deletion/fixtures';
import { MSG_INTERNAL_ERROR } from '../domain/consistency/index';
import { setConsistencyProcessGate } from './consistency-binding';
import { withName, type AppBench, mountInViewMode } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

let removeGate: (() => void) | null = null;

afterEach(() => {
  removeGate?.();
  removeGate = null;
  cleanup();
  vi.restoreAllMocks();
});

const REFUSAL = '試験の断り';

async function mountWithGate(gate: () => string | null): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  const app = await mountInViewMode([history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])], 1100, latestStore);
  await app.click('feature-list-item-a');
  removeGate = setConsistencyProcessGate(gate);
  return app;
}

/** 地物一覧で改名する。 */
async function renameInLedger(app: AppBench): Promise<void> {
  act(() => {
    fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'));
  });
  await app.flush();
  const input = screen.getByTestId('ledger-name-input-a');
  fireEvent.change(input, { target: { value: 'ビー' } });
  act(() => {
    fireEvent.keyDown(input, { key: 'Enter' });
  });
  await app.flush();
}

/** 右サイドバーの名前の欄を変更して保存する。 */
async function saveInPanel(app: AppBench): Promise<void> {
  fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: 'ビー' } });
  await app.click('save-button');
}

const refusing = (): string => REFUSAL;
const throwing = (): string => {
  throw new TypeError('Cannot read properties of undefined');
};

describe('B632: 保存に失敗したときの文', () => {
  for (const [place, save] of [['地物一覧', renameInLedger], ['右サイドバー', saveInPanel]] as const) {
    it(`${place}: 確定の手続きの断りは、その文だけを出す`, async () => {
      const app = await mountWithGate(refusing);
      await save(app);
      expect(document.body.textContent).toContain(`${PROPERTY_STRINGS.saveFailedPrefix}${REFUSAL}`);
    });

    it(`${place}: 想定外の例外は、内部の誤りの文にする`, async () => {
      const app = await mountWithGate(throwing);
      await save(app);
      expect(document.body.textContent).toContain(`${PROPERTY_STRINGS.saveFailedPrefix}${MSG_INTERNAL_ERROR}`);
      expect(document.body.textContent).not.toContain('Cannot read');
    });
  }
});
