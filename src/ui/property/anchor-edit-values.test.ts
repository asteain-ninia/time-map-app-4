import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { history, leafTile } from '../../domain/deletion/fixtures';
import { ANCHOR_EDIT_ITEM } from '../../domain/editing/anchor-edit';
import { createLeafFeature, createPointFeature, type Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';

import { anchorEditValueText } from './anchor-edit-values';
import { featureAreaKm2At } from './derived-values';
import { formatAreaKm2 } from './messages';

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1', 0.7);

function colorText(feature: Feature, vertices: readonly Vertex[]): string {
  const entry = history(feature.id, [{ year: 1000, features: [feature], vertices: [...vertices] }]).series.entries[0]!;
  return anchorEditValueText({ entry, feature }, ANCHOR_EDIT_ITEM.Color, {
    histories: [], calendar: getCalendar('gregorian'), geoParams: { equatorKm: 40_075, flattening: 0 },
  });
}

describe('ほかの錨から写す表の「色」の値（B586）', () => {
  it('点情報には自動配色が効かないので、不透明度だけを言う', () => {
    const point = createPointFeature(asFeatureId('p'), createBasicAttributes('港', 0, 0), pointLineColorOf(COLOR), asVertexId('v'));
    expect(colorText(point, [])).toBe('不透明度 0.7');
  });

  it('面情報では、自動配色か手動かも言う', () => {
    const face = leafTile('f', 0, 0, 10, 10);
    expect(colorText({ ...face.feature, color: COLOR }, face.vertices)).toMatch(/^自動配色.*不透明度 0\.7$/);
  });
});

describe('ほかの錨から写す表の「形」の値', () => {
  it('世界を一周する面情報でも、右サイドバーと同じ面積を言う', () => {
    const vertices = [[0, 60], [120, 60], [-120, 60]].map(([lon, lat], i) =>
      createVertex(asVertexId(`v${String(i)}`), { lon: lon!, lat: lat! }));
    const feature = createLeafFeature(asFeatureId('A'), createBasicAttributes('北', 0, 1), COLOR, createShape([
      createTerritoryRing(asRingId('r'), vertices.map((v) => v.id), undefined, 'north'),
    ]));
    const recorded = history('A', [{ year: 1000, features: [feature], vertices }]);
    const geoParams = { equatorKm: 40_075, flattening: 0 };
    const area = featureAreaKm2At(
      { histories: [recorded], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS },
      timePointYear(1000), feature.id, geoParams,
    );
    expect(area).toBeGreaterThan(30_000_000);
    expect(
      anchorEditValueText({ entry: recorded.series.entries[0]!, feature }, ANCHOR_EDIT_ITEM.Shape, {
        histories: [recorded], calendar: getCalendar('gregorian'), geoParams,
      }),
    ).toContain(formatAreaKm2(area!));
  });
});
