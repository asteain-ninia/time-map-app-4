// 長すぎる作業メモは保存せずに断り、上限ちょうどなら保存する。空にして保存すると、欄ごと消える。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { MAX_DETAIL_DOCUMENT_LENGTH, withDetailDocument, type Feature } from '../../domain/feature';
import { mountApp, type AppBench } from '../fixtures-app-bench';
import { latestStore } from '../fixtures-store-capture';
import { F, Y, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { featureByIdAt } from '../live-lookup';

import { detailDocumentTooLongMessage } from './messages';

vi.mock('../state/store', async (load) =>
  (await import('../fixtures-store-capture')).captureStores(await load()),
);

afterEach(cleanup);

const CORNERS = [['x0', 0, 0], ['x1', 10, 0], ['x2', 10, 10], ['x3', 0, 10]] as const;

async function openWithMemo(memo: string): Promise<AppBench> {
  const app = await mountApp(latestStore, project([
    hist('X', [{
      year: 1000,
      features: [withDetailDocument(leafOf('X', CORNERS.map(([id]) => id)), memo)],
      vertices: verts(CORNERS),
    }]),
  ]));
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(F('X')));
  await app.flush();
  await app.click('detail-document-summary');
  return app;
}

async function saveMemo(app: AppBench, memo: string): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId('detail-doc-textarea'), { target: { value: memo } }); });
  await app.flush();
  await app.click('save-button');
  await app.flush();
}

const saved = (app: AppBench): Feature => featureByIdAt(app.store.getState().domain, Y(1000), F('X'))!;

it('上限を 1 文字でも超えたら断り、記録を変えない', async () => {
  const app = await openWithMemo('旧');
  const before = app.store.getState().domain;
  await saveMemo(app, 'x'.repeat(MAX_DETAIL_DOCUMENT_LENGTH + 1));
  expect(screen.getByTestId('save-message')).toHaveTextContent(
    detailDocumentTooLongMessage(MAX_DETAIL_DOCUMENT_LENGTH + 1),
  );
  expect(app.store.getState().domain).toBe(before);
});

it('上限ちょうどなら保存する', async () => {
  const app = await openWithMemo('旧');
  const atMax = 'x'.repeat(MAX_DETAIL_DOCUMENT_LENGTH);
  await saveMemo(app, atMax);
  expect(saved(app).detailDocument).toBe(atMax);
});

it('空にして保存すると、作業メモの欄が無くなる', async () => {
  const app = await openWithMemo('消える文書');
  await saveMemo(app, '');
  expect('detailDocument' in saved(app)).toBe(false);
});
