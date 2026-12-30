// B170: 非表示にした地物を、マウスを使わずに一覧で選んで再び表示する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(cleanup);

it('B170: 一覧の矢印で非表示の地物を選び、「表示」のパネルのボタンへ Tab で移って再び表示する', async () => {
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: ['a', 'b'].map((id, i) => {
      const t = leafTile(id, i * 4, 0, 3, 3);
      return history(id, [{ year: 1000, features: [withName(t.feature, id)], vertices: t.vertices }]);
    }),
  };
  const app = await mountApp(latestStore, project);
  const user = userEvent.setup();
  await app.moveTo(1100);
  await app.click('sidebar-tab-list');
  act(() => {
    app.store.getState().setFeatureHidden(fid('a'), true);
    screen.getByTestId('ledger-scroller').focus();
  });
  fireEvent.keyDown(screen.getByTestId('ledger-scroller'), { key: 'Home' });
  await app.flush();
  expect(app.store.getState().selection.activeFeature).toBe(fid('a'));

  const tabTo = async (testId: string): Promise<void> => {
    for (let i = 0; i < 80 && document.activeElement?.getAttribute('data-testid') !== testId; i += 1) await user.tab();
    expect(screen.getByTestId(testId)).toHaveFocus();
  };
  await tabTo('option-display-button');
  await user.keyboard('{Enter}');
  await app.flush();
  await tabTo('display-relax-individual');
  await user.keyboard('{Enter}');
  await app.flush();
  expect(app.store.getState().filter.individual.get(fid('a'))?.hidden ?? false).toBe(false);
});
