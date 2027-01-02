// B1550: 種別の一括設定は、ダイアログを開いた年の姿に効く。開いた後に年を動かしても、
// 確定した年の姿で数え直さない（終了の「押した年で終わらせる」と同じ扱い）。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import {
  chooseContextMenu,
  mountApp,
  openLedgerRowMenu,
  typeInto,
} from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('B1550 種別の一括設定は開いた年で効く', () => {
  it('開いた後に、片方が存在しない年へ移って確定しても、開いた年の2件に付く', async () => {
    const a = leafTile('a', 0, 0, 30, 20);
    const b = leafTile('b', 40, 0, 30, 20);
    const world = {
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, end: 1800, features: [a.feature], vertices: a.vertices }]),
        history('b', [{ year: 1000, end: 1200, features: [b.feature], vertices: b.vertices }]),
      ],
    };
    const app = await mountApp(latestStore, world);
    await app.moveTo(1150);
    await app.click('mode-view');
    await app.click('sidebar-tab-list');
    act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
    await app.flush();
    await openLedgerRowMenu(app, fid('a'));
    await chooseContextMenu(app, '種別ラベルを一括設定');
    await typeInto(app, 'bulk-kind-input', '州');

    // b が存在しない 1300 年へ移ってから確定する。
    await app.moveTo(1300);
    expect(app.has('bulk-kind-dialog')).toBe(true);
    await app.click('bulk-kind-confirm');

    expect(app.has('bulk-kind-dialog')).toBe(false);
    const s = app.store.getState();
    expect(s.currentTime).toEqual(timePointYear(1300));
    expect(featureByIdAt(s.domain, timePointYear(1150), fid('a'))?.kindLabel).toBe('州');
    expect(featureByIdAt(s.domain, timePointYear(1150), fid('b'))?.kindLabel).toBe('州');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.bulkKindDone(2, '州'));
    expect(s.ledger.marked.size).toBe(0);
  });
});
