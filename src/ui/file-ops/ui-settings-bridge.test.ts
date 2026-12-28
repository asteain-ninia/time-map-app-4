// U39 ui-settings bridge tests — FR-13 gridVisible persistence.
//
// The bridge is the ONLY store<->persisted mapping for the full UI settings surface
// (FR-109 / FR-110). These pin the FR-13 gridVisible discipline:
//   (a) round-trip store→persisted→store preserves gridVisible (true AND false);
//   (b) WRITE always outputs gridVisible (常時書き, from the store value).
// A `ui` block WITHOUT gridVisible is rejected at the parse boundary (schema.test.ts);
// there is no back-compat fill.

import { describe, expect, it } from 'vitest';

import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures-ui-settings';
import type { UiSettings } from '../../domain/persistence/index';
import { DEFAULT_APP_SETTINGS, DEFAULT_PROJECT_SETTINGS, type ProjectSettings } from '../state/settings';

import { fromPersistedUiSettings, toPersistedUiSettings } from './ui-settings-bridge';

it('検査の材料の画面の設定は、新しいプロジェクトの既定と同じ値', () => {
  expect(DEFAULT_UI_SETTINGS).toEqual(toPersistedUiSettings(DEFAULT_PROJECT_SETTINGS));
});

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

// 新しい項目を片方の写しにだけ足すと、型チェックでは検出できないことがある（取り違えも同じ）ため、
// 値で検証する。
describe('ui-settings bridge — プロジェクト設定の全項目が保存と読み込みで変わらない（FR-103・FR-109）', () => {
  const changed: ProjectSettings = {
    projectName: '出界',
    projectDescription: '説明の文',
    equatorLengthKm: 32_000,
    flattening: 0.01,
    timelineMinYear: -500,
    timelineMaxYear: 2_500,
    gridVisible: !DEFAULT_PROJECT_SETTINGS.gridVisible,
    gridSpacingDeg: 7,
    gridColor: '#123456',
    gridOpacity: 0.37,
    baseMapId: 'another-map',
    areaLabelOccupancyThreshold: 0.11,
    newAreaAutoColorDefault: !DEFAULT_PROJECT_SETTINGS.newAreaAutoColorDefault,
    defaultPaletteTheme: 'another-theme',
    customPalette: ['#010203', '#040506'],
    zoomMin: 0.5,
    zoomMax: 900,
  };

  it('どの項目も、既定と違う値がそのまま戻る', () => {
    for (const key of Object.keys(DEFAULT_PROJECT_SETTINGS) as (keyof ProjectSettings)[]) {
      expect(changed[key], key).not.toEqual(DEFAULT_PROJECT_SETTINGS[key]);
    }
    const saved = JSON.parse(JSON.stringify(toPersistedUiSettings(changed))) as UiSettings;
    expect(fromPersistedUiSettings(saved)).toEqual(changed);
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
