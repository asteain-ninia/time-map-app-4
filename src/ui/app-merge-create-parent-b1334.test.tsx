import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { affiliationRejectMessage, isLegalNewParent } from '../domain/affiliation/index';
import { buildForest } from '../domain/hierarchy/forest';
import { clickWhenEnabled, expectKept, mountApp, typeInto } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { project } from './fixtures-project';
import { featuresAt, recordedFeaturesAt } from './live-lookup';
import { REPARENT_STRINGS } from './reparent/strings';
import { Y } from './fixtures-vanish-shape';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => vi.restoreAllMocks());

function material() {
  const a = leafTile('A', -30, -10, 20, 20);
  const b = leafTile('B', -10, -10, 20, 20, undefined, [a]);
  const c = leafTile('C', 35, -10, 20, 20, 'P');
  const future = leafTile('K', 65, -10, 20, 20, 'H');
  const histories = [a, b, c].map(tile => history(String(tile.feature.id), [
    { year: 1000, features: [tile.feature], vertices: tile.vertices },
  ]));
  return project([...histories,
    history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
    history('H', [{ year: 1000, features: [aggregate('H')], vertices: [] }]),
    history('K', [{ year: 1100, features: [future.feature], vertices: future.vertices }]),
  ]);
}

it.each([null, 'P', 'C', 'H'])('新規上位領域の名前・種別・所属先（配下=%s）を実Appから記録する', async under => {
  const app = await mountApp(latestStore, material());
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1000);
  await app.click('mode-view');
  const before = app.store.getState().domain;
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer', -20, 0);
  await app.tap('merge-input-layer', 0, 0);
  await clickWhenEnabled(app, 'merge-confirm');
  await app.click('merge-parent-create');

  expect(screen.getByTestId('merge-parent-create-name')).toHaveAccessibleName(REPARENT_STRINGS.parentCreateNameLabel);
  expect(screen.getByTestId('merge-parent-create-kind')).toHaveAccessibleName(REPARENT_STRINGS.parentCreateKindLabel);
  expect(screen.getByTestId('merge-parent-create-kind')).toHaveValue('');
  expect(screen.getByTestId('merge-create-terminal-top')).toBeChecked();
  expect(screen.getByTestId('merge-create-terminal-top')).toHaveAccessibleName(REPARENT_STRINGS.parentCreateTerminalTop);
  expect(screen.getByTestId('merge-create-terminal-under')).toHaveAccessibleName(REPARENT_STRINGS.parentCreateTerminalUnder);
  const name = under === null ? '  連合  ' : '連合';
  await typeInto(app, 'merge-parent-create-name', name);
  await typeInto(app, 'merge-parent-create-kind', '  州連合  ');

  if (under !== null) {
    await app.click('merge-create-terminal-under');
    expect(screen.getByTestId('merge-options-confirm')).toBeDisabled();
    const row = screen.getByTestId('merge-create-terminal-pick-item-A');
    const verdict = isLegalNewParent(buildForest(featuresAt(before, Y(1000))), fid('A'), fid('A'));
    if (verdict.ok) throw new Error('結合対象は所属先にできない');
    expect(row).toBeDisabled();
    expect(row).toHaveAttribute('title', expect.stringContaining(affiliationRejectMessage(verdict.reason)));
    if (under === 'C') await app.click('merge-create-terminal-pick-expand-P');
    await app.click(`merge-create-terminal-pick-item-${under}`);
    if (under === 'H') expect(screen.getByTestId('merge-parent-absent-notice')).toBeVisible();
    if (under === 'C') expect(screen.getByTestId('merge-direct-domain-name')).toBeVisible();
  }
  await clickWhenEnabled(app, 'merge-options-confirm');
  await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
  const after = app.store.getState().domain;
  expect(after).not.toBe(before);
  const recorded = recordedFeaturesAt(after, Y(1000));
  const parent = recorded.find(f => f.attributes.name === name);
  expect(parent).toMatchObject({ kind: 'aggregate', kindLabel: '州連合' });
  expect(parent?.parentId).toBe(under === null ? undefined : fid(under));
  const merged = recorded.filter(f => f.parentId === parent?.id);
  expect(merged).toHaveLength(1);
  expect(merged[0]?.kind).toBe('leaf');
  expect(recorded.find(f => f.id === fid('C'))?.parentId).toBe(fid('P'));
  if (under === 'C') {
    expect(recorded.find(f => f.id === fid('C'))?.kind).toBe('aggregate');
    expect(recorded.filter(f => f.parentId === fid('C') && f.directDomain)).toHaveLength(1);
  }
  if (under === 'H') expect(featuresAt(after, Y(1000)).some(f => f.id === fid('H'))).toBe(true);
  await expectKept(app, before);
});
