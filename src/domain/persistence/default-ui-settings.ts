// 保存する画面設定の既定値。測定用のプロジェクトと検査が使う。

import type { UiSettings } from './serialize';

/**
 * `ui/state/settings.ts` の `DEFAULT_PROJECT_SETTINGS` と同じ値にする。ここから UI の値は読み
 * 込めないので、`ui/file-ops/ui-settings-bridge.test.ts` が一致を確かめる。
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
    gridEmphasisColor: '#cc3333',
    gridEmphasisOpacity: 1,
    baseMapId: '',
    areaLabelOccupancyThreshold: 0.02,
    newAreaAutoColorDefault: true,
    customPalette: [],
    zoomMin: 1,
    zoomMax: 50,
  },
};
