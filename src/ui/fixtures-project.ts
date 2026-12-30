// 歴史の列だけを渡して書類を作る。確定の束ねを読む `fixtures-vanish-shape.ts` から分けてあるのは、軽い検査に
// 画面の部品を読み込ませないため。

import { DEFAULT_UI_SETTINGS } from '../domain/persistence/default-ui-settings';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';

export function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}
