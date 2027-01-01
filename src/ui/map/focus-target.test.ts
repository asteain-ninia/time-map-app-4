import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { fid, leafTile } from '../../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../../domain/feature';
import { asVertexId } from '../../domain/ids';

import { resolveFocusTarget } from './focus-target';

describe('resolveFocusTarget（1-9）', () => {
  it('選択なしは「選ぶと使えます」の側', () => {
    expect(resolveFocusTarget(null, [])).toEqual({ label: null, absent: false });
  });
  it('その年に存在しない地物は、id を名前として返さず「存在しない」と言う', () => {
    const r = resolveFocusTarget('area-245', []);
    expect(r.label).toBeNull();
    expect(r.absent).toBe(true);
  });
  it('面だけが深さの対象になる。点と線は不在とは区別する', () => {
    const color = pointLineColorOf(createColorInfo(false, '#102030', '#405060', '#708090'));
    const point = createPointFeature(fid('p'), createBasicAttributes('港', 0, 1), color, asVertexId('p-v'));
    const line = createLineFeature(fid('l'), createBasicAttributes('道', 0, 1), color, [asVertexId('l-0'), asVertexId('l-1')]);
    const area = leafTile('a', 0, 0, 5, 5).feature;
    const features = [point, line, area];
    for (const id of ['p', 'l']) {
      expect(resolveFocusTarget(id, features)).toEqual({ label: null, absent: false, nonArea: true });
      expect(resolveFocusTarget(id, [area])).toEqual({ label: null, absent: true });
    }
    expect(resolveFocusTarget('a', features)).toEqual({ label: area.attributes.name, absent: false });
  });
});
