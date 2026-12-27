// UI layer (U39): the conversion seam between the LIVE U16 store settings and the
// PERSISTED `UiSettings` shape carried in the domain project (FR-109).
//
// ROOT FIX for the二重真実源 (store.projectSettings vs. domain.settings): the user
// settings panel writes the rich U16 `ProjectSettings`, but the only thing
// persistence used to serialize was the narrow `domain.settings`, and a load never
// hydrated the store. This module is the single, typed place that maps the live
// store slice INTO the persisted `UiSettings` (on save) and back OUT (on load), so a
// save round-trips every project setting and a load reflects them into the UI.
//
// **アプリ全体設定（`AppSettings`）はここを通らない**（バグ狩り 2026-11-08-3 の 1-3）。以前は
// プロジェクトのファイルの `ui.app` に写していたので、新規・別のファイル・起動し直しで黙って
// 変わった。置き場はアプリ側の設定ファイルで、読み書きは `ui/settings/app-settings-sync.ts`。
//
// The two shapes are structurally identical PLAIN data by contract (the persisted
// `UiSettings` schema is kept in lock-step with `ui/state/settings.ts`); this
// module makes the copy explicit (fresh palette array) and the contract enforced
// at the type level, so a future field added to one side fails to compile here
// until added to the other (教訓 5.36 境界を先に固定する).

import type { DomainProject, UiSettings } from '../../domain/persistence/index';
import { DEFAULT_PROJECT_SETTINGS, type ProjectSettings } from '../state/settings';

/**
 * Map the live store project settings into the persisted `UiSettings` shape (SAVE
 * path). Builds fresh objects + a fresh palette array so the manifest never aliases
 * the live store value. The field list is explicit so the persisted shape and the UI
 * shape can never silently drift (a missing/extra field is a compile error).
 */
export function toPersistedUiSettings(p: ProjectSettings): UiSettings {
  return {
    project: {
      projectName: p.projectName,
      projectDescription: p.projectDescription,
      equatorLengthKm: p.equatorLengthKm,
      flattening: p.flattening,
      timelineMinYear: p.timelineMinYear,
      timelineMaxYear: p.timelineMaxYear,
      // FR-13: WRITE the grid-visibility flag ALWAYS (the store value is always
      // present); the READ side requires it (WRITE⊆READ, no back-compat fill).
      gridVisible: p.gridVisible,
      gridSpacingDeg: p.gridSpacingDeg,
      gridColor: p.gridColor,
      gridOpacity: p.gridOpacity,
      baseMapId: p.baseMapId,
      areaLabelOccupancyThreshold: p.areaLabelOccupancyThreshold,
      newAreaAutoColorDefault: p.newAreaAutoColorDefault,
      defaultPaletteTheme: p.defaultPaletteTheme,
      customPalette: [...p.customPalette],
      zoomMin: p.zoomMin,
      zoomMax: p.zoomMax,
    },
  };
}

/**
 * Map a persisted `UiSettings` back into the live store project settings (LOAD
 * path). Fresh objects + palette array so the store never aliases the (frozen)
 * manifest value.
 */
export function fromPersistedUiSettings(ui: UiSettings): ProjectSettings {
  const p = ui.project;
  return {
    projectName: p.projectName,
    projectDescription: p.projectDescription,
    equatorLengthKm: p.equatorLengthKm,
    flattening: p.flattening,
    timelineMinYear: p.timelineMinYear,
    timelineMaxYear: p.timelineMaxYear,
    gridVisible: p.gridVisible,
    gridSpacingDeg: p.gridSpacingDeg,
    gridColor: p.gridColor,
    gridOpacity: p.gridOpacity,
    baseMapId: p.baseMapId,
    areaLabelOccupancyThreshold: p.areaLabelOccupancyThreshold,
    newAreaAutoColorDefault: p.newAreaAutoColorDefault,
    defaultPaletteTheme: p.defaultPaletteTheme,
    customPalette: [...p.customPalette],
    zoomMin: p.zoomMin,
    zoomMax: p.zoomMax,
  };
}

/**
 * ルート（記録データ）が表すプロジェクト設定。**ui の節を持たない根は既定の設定**（読み込み時に
 * ストアへ設定する規則と同じ。ここが唯一の定義箇所）。ストアがコマンドの確定・取り消し・やり
 * 直しのたびに設定を反映する際もこの関数を通る。そのため、ui の項目を持たないプロジェクトで設定を
 * 変更して取り消すと、ルートは元の形（ui の項目なし）に戻り、ストアも既定の設定に戻る（GPT の審査。
 * 以前は取り消しの戻り先に ui の項目を追加していたため、保存した内容と一致せず未保存の印が
 * 残っていた）。
 */
export function projectSettingsOfRoot(root: Pick<DomainProject, 'uiSettings'>): ProjectSettings {
  return root.uiSettings === undefined ? DEFAULT_PROJECT_SETTINGS : fromPersistedUiSettings(root.uiSettings);
}
