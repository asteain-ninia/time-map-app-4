// U39 ui-settings bridge tests — FR-13 gridVisible persistence.
//
// The bridge is the ONLY store<->persisted mapping for the full UI settings surface
// (FR-109 / FR-110). These pin the FR-13 gridVisible discipline:
//   (a) round-trip store→persisted→store preserves gridVisible (true AND false);
//   (b) WRITE always outputs gridVisible (常時書き, from the store value).
// A `ui` block WITHOUT gridVisible is rejected at the parse boundary (schema.test.ts);
// there is no back-compat fill.

import { describe, expect, it } from 'vitest';

import { DEFAULT_APP_SETTINGS, DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { fromPersistedUiSettings, toPersistedUiSettings } from './ui-settings-bridge';

describe('ui-settings bridge — gridVisible persistence (FR-13)', () => {
  it('WRITE always outputs gridVisible (from the store value)', () => {
    const off = toPersistedUiSettings({ ...DEFAULT_PROJECT_SETTINGS, gridVisible: false });
    expect(off.project.gridVisible).toBe(false);

    const on = toPersistedUiSettings({ ...DEFAULT_PROJECT_SETTINGS, gridVisible: true });
    expect(on.project.gridVisible).toBe(true);
  });

  it('round-trips gridVisible store→persisted→store (true and false)', () => {
    for (const gridVisible of [true, false]) {
      const persisted = toPersistedUiSettings({ ...DEFAULT_PROJECT_SETTINGS, gridVisible });
      const live = fromPersistedUiSettings(persisted);
      expect(live.gridVisible).toBe(gridVisible);
    }
  });
});

// バグ狩り 2026-11-08-3 の 1-3: アプリ全体設定はプロジェクトのファイルに写さない。
describe('ui-settings bridge — アプリ全体設定は写さない（1-3）', () => {
  it('書き出す UiSettings は project だけ', () => {
    const persisted = toPersistedUiSettings(DEFAULT_PROJECT_SETTINGS);
    expect(Object.keys(persisted)).toEqual(['project']);
    expect(Object.keys(persisted.project)).not.toContain('snapDistancePx');
    expect(DEFAULT_APP_SETTINGS.snapDistancePx).toBe(50); // 店の既定はそのまま
  });
});
