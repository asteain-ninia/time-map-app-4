import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { history, leafTile } from '../../domain/deletion/fixtures';
import { ANCHOR_EDIT_ITEM } from '../../domain/editing/anchor-edit';
import { createPointFeature, type Feature } from '../../domain/feature';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import type { Vertex } from '../../domain/vertex';

import { anchorEditValueText } from './anchor-edit-values';

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1', 'default', 0.7);

function colorText(feature: Feature, vertices: readonly Vertex[]): string {
  const entry = history(feature.id, [{ year: 1000, features: [feature], vertices: [...vertices] }]).series.entries[0]!;
  return anchorEditValueText({ entry, feature }, ANCHOR_EDIT_ITEM.Color, {
    histories: [], calendar: getCalendar('gregorian'), geoParams: { equatorKm: 40_075, flattening: 0 },
  });
}

describe('ほかの錨から写す表の「色」の値（B586）', () => {
  it('点情報には自動配色が効かないので、不透明度だけを言う', () => {
    const point = createPointFeature(asFeatureId('p'), createBasicAttributes('港', 0, 0), COLOR, asVertexId('v'));
    expect(colorText(point, [])).toBe('不透明度 0.7');
  });

  it('面情報では、自動配色か手動かも言う', () => {
    const face = leafTile('f', 0, 0, 10, 10);
    expect(colorText({ ...face.feature, color: COLOR }, face.vertices)).toMatch(/^自動配色.*不透明度 0\.7$/);
  });
});
