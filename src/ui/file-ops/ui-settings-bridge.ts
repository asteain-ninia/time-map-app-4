// ストアのプロジェクトの設定と、ファイルに保存する `UiSettings` を、互いに直す。欄を
// 1 つずつ書いてあるので、片方だけに欄を足すと型検査が止まる。
//
// アプリ全体の設定（`AppSettings`）はここを通らない。アプリの設定ファイルに置く
// （`ui/settings/app-settings-sync.ts`）。

import type { DomainProject, UiSettings } from '../../domain/persistence/index';
import type { ProjectSettings } from '../state/settings';

/** ストアの設定を、保存する形に直す。値は写しを作る。 */
export function toPersistedUiSettings(p: ProjectSettings): UiSettings {
  return {
    project: {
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
      gridEmphasisColor: p.gridEmphasisColor,
      gridEmphasisOpacity: p.gridEmphasisOpacity,
      baseMapId: p.baseMapId,
      areaLabelOccupancyThreshold: p.areaLabelOccupancyThreshold,
      newAreaAutoColorDefault: p.newAreaAutoColorDefault,
      customPalette: [...p.customPalette],
      zoomMin: p.zoomMin,
      zoomMax: p.zoomMax,
    },
  };
}

/** 保存した形を、ストアの設定に直す。値は写しを作る。 */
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
    gridEmphasisColor: p.gridEmphasisColor,
    gridEmphasisOpacity: p.gridEmphasisOpacity,
    baseMapId: p.baseMapId,
    areaLabelOccupancyThreshold: p.areaLabelOccupancyThreshold,
    newAreaAutoColorDefault: p.newAreaAutoColorDefault,
    customPalette: [...p.customPalette],
    zoomMin: p.zoomMin,
    zoomMax: p.zoomMax,
  };
}

/** プロジェクトが持つ設定。確定・取り消し・やり直しのたびに、ストアがこれで設定を合わせる。 */
export function projectSettingsOfRoot(root: Pick<DomainProject, 'uiSettings'>): ProjectSettings {
  return fromPersistedUiSettings(root.uiSettings);
}
