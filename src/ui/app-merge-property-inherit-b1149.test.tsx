// B1149: 実際の結合の画面で、指定した地物の合体年の作業メモ・参照名だけを引き継ぐ。
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createColorInfo } from '../domain/attributes';
import { leafTile, history } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featuresAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });

function makeWorld(): DomainProject {
  const a = leafTile('A', 0, 0, 20, 10);
  const b = leafTile('B', 20, 0, 20, 10, undefined, [a]);
  const changed = {
    ...withName(a.feature, 'A改'),
    kindLabel: 'A種別',
    color: createColorInfo(false, '#aabbcc', '#172638', '#abcdef', 0.7, 0.9),
    detailDocument: 'Aメモ',
    referenceName: 'A参照',
  };
  return {
    ...buildEmptyProject(),
    histories: [
      history('A', [
        { year: 1000, features: [a.feature], vertices: a.vertices },
        { year: 1005, features: [changed], vertices: a.vertices },
      ]),
      history('B', [
        { year: 1000, features: [{ ...b.feature, detailDocument: 'Bメモ', referenceName: 'B参照' }], vertices: b.vertices },
      ]),
    ],
  };
}

function resultAt(root: DomainProject): Feature {
  const result = featuresAt(root, timePointYear(1010)).filter((f) => f.id !== 'A' && f.id !== 'B');
  expect(result).toHaveLength(1);
  return result[0]!;
}

describe('B1149 実際の App での結合', () => {
  it.each([false, true])('新規入力=%s: 画面から確定し、指定年の記録と元に戻す・やり直しを比べる', async (newInput) => {
    const app = await mountApp(latestStore, makeWorld());
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1010);
    await app.click('mode-view');
    await app.click('ledger-mark-A');
    await app.click('ledger-mark-B');
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    expect(app.has('merge-options-dialog')).toBe(true);
    if (newInput) {
      await app.click('merge-property-new');
      fireEvent.change(screen.getByTestId('merge-property-new-name'), { target: { value: '新しい国' } });
    } else {
      await app.click('merge-property-inherit');
      fireEvent.change(screen.getByTestId('merge-property-inherit-pick'), { target: { value: 'A' } });
    }
    const before = app.store.getState().domain;
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
    const after = app.store.getState().domain;
    const f = resultAt(after);
    if (newInput) {
      expect(f.attributes.name).toBe('新しい国');
      expect(f).not.toHaveProperty('detailDocument');
      expect(f).not.toHaveProperty('referenceName');
    } else {
      expect(f.attributes.name).toBe('A改');
      expect(f.kindLabel).toBe('A種別');
      expect(f.color.fillColor).toBe('#aabbcc');
      expect(f.detailDocument).toBe('Aメモ');
      expect(f.referenceName).toBe('A参照');
    }
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(projectsEqual(app.store.getState().domain, after)).toBe(true);
    await app.click('tool-edit.select');
    await app.key('s', { ctrlKey: true, code: 'KeyS' });
    await app.open(after);
    if (app.has('unsaved-dialog')) await app.click('unsaved-discard');
    expect(projectsEqual(app.store.getState().domain, after)).toBe(true);
    expect(resultAt(app.store.getState().domain)).toEqual(f);
  });
});
