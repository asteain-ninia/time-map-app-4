// B1301/B1302: 年を動かして掴んでいる末端面が集約地物になったときの、次の点の入力と断り。
import { screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import { timePointYear } from '../domain/time/time-point';
import { DRILL_STRINGS } from './drill/strings';
import { mountInViewMode } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { RING_REJECT_MESSAGES } from './ring-edit/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ['B1301', 'tool-edit.drill', 'drill', DRILL_STRINGS.targetGone],
  ['B1302', 'tool-edit.ring', 'ring-edit', RING_REJECT_MESSAGES['target-not-found']],
] as const)('%s: 末端面を選んだまま集約地物となる年へ移動して、地図を押す', async (_id, tool, prefix, message) => {
  const a = leafTile('a', 0, 0, 20, 20);
  const p = leafTile('p', 0, 0, 20, 20, 'a', [a]);
  const app = await mountInViewMode([
    history('a', [
      { year: 1000, features: [a.feature], vertices: a.vertices },
      { year: 1300, features: [aggregate('a')], vertices: [] },
    ]),
    history('p', [{ year: 1300, features: [p.feature], vertices: p.vertices }]),
  ], 1200, latestStore);
  await app.click(tool);
  await app.tap(`${prefix}-input-layer`, 5, 5);
  expect(app.store.getState().activeFeature).toBe(fid('a'));
  expect(app.text('option-bar-target')).toContain('leaf-a');
  expect(app.text(`${prefix}-vertex-count`)).toBe('0');
  await app.moveTo(1400);
  const before = app.store.getState().domain;
  expect(featureByIdAt(before, timePointYear(1400), fid('a'))?.kind).toBe(FEATURE_KIND.Aggregate);
  expect(app.text('option-bar-target')).toContain('agg-a');
  await app.tap(`${prefix}-input-layer`, 8, 8);
  expect(app.text('option-bar-next-step')).toBe(message);
  expect(app.text(`${prefix}-vertex-count`)).toBe('0');
  expect(app.text('option-bar-target')).toContain('未選択');
  expect(app.store.getState().domain).toBe(before);
  // 同じ年でその下位の末端面を掴み直せる。クリックを1つ勝手に打たないことも確認する。
  await app.tap(`${prefix}-input-layer`, 8, 8);
  expect(app.store.getState().activeFeature).toBe(fid('p'));
  expect(app.text(`${prefix}-vertex-count`)).toBe('0');
  expect(app.text('option-bar-next-step')).not.toBe(message);
  expect(screen.getByTestId(`${prefix}-confirm`)).toBeDisabled();
});
