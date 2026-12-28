// 保存形式の画面設定の既定値。合成プロジェクトの生成と検査の材料で共有する。
// 検査専用の部品や fast-check には依存しない。

import type { UiSettings } from './serialize';

/**
 * 新しいプロジェクトの既定（`ui/state/settings.ts` の `DEFAULT_PROJECT_SETTINGS`）と
 * 同じ値の画面の設定。ずれると `ui/file-ops/ui-settings-bridge.test.ts` が落ちる（ドメインの層は UI の既定を読めない）。
 */
export const DEFAULT_UI_SETTINGS: UiSettings = {
  project: {
    projectName: '',
    projectDescription: '',
    equatorLengthKm: 40075,
    flattening: 0,
    timelineMinYear: 0,
    timelineMaxYear: 10000,
    gridVisible: true,
    gridSpacingDeg: 10,
    gridColor: '#888888',
    gridOpacity: 0.5,
    baseMapId: '',
    areaLabelOccupancyThreshold: 0.02,
    newAreaAutoColorDefault: true,
    defaultPaletteTheme: 'default',
    customPalette: [],
    zoomMin: 1,
    zoomMax: 50,
  },
};
