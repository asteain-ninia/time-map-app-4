import { describe, expect, it } from 'vitest';

import { colorAtIndex, DEFAULT_PALETTE } from '../../src/domain/coloring/palette';

import { buildSampleProject } from './build';
import { parseSampleDefinition } from './definition';
import type { GeoJsonCollection } from './geojson';

const square = (x0: number, x1: number) => [
  [
    [x0, 0],
    [x1, 0],
    [x1, 10],
    [x0, 10],
    [x0, 0],
  ],
];
const TWO: GeoJsonCollection = {
  type: 'FeatureCollection',
  features: ['A', 'B'].map((name, i) => ({
    type: 'Feature',
    properties: { NAME: name },
    geometry: { type: 'Polygon', coordinates: square(i * 10, i * 10 + 10) },
  })),
};

function build(colorIndex?: number, aggregateColorIndex?: number) {
  const area = (id: string, name: string, parent: string, extra: Record<string, unknown> = {}) => ({
    kind: 'area',
    id,
    name: id,
    parent,
    from: 1950,
    parts: [{ source: 's', where: { NAME: name } }],
    ...extra,
  });
  const d = parseSampleDefinition({
    id: 't',
    title: 't',
    projectName: 't',
    timeline: { min: 1900, max: 2000 },
    sources: { s: 'ne_10m_admin_0_disputed_areas' },
    features: [
      { kind: 'aggregate', id: 'p', name: 'p', from: 1950 },
      { kind: 'aggregate', id: 'q', name: 'q', from: 1950, ...(aggregateColorIndex === undefined ? {} : { colorIndex: aggregateColorIndex }) },
      area('a', 'A', 'p'),
      area('b', 'B', 'q', colorIndex === undefined ? {} : { colorIndex }),
    ],
  });
  const { project } = buildSampleProject(d, { s: TWO });
  const fill = (id: string) =>
    project.histories.find((h) => h.featureId === id)!.series.entries[0]!.anchor.snapshot.features[0]!.color.fillColor;
  return { a: fill('a'), b: fill('b'), p: fill('p'), q: fill('q') };
}

describe('色の名指し（colorIndex）', () => {
  it('上位領域の違う隣は自動配色では同じ色になり、colorIndex でパレットの別の色にできる', () => {
    const auto = build();
    expect(auto.a).toBe(auto.b);
    const named = build(3);
    expect(named.b).toBe(colorAtIndex(DEFAULT_PALETTE, 3));
    expect(named.a).not.toBe(named.b);
  });

  it('集約地物は書かなければ同じ灰色になり、colorIndex でパレットの色にできる', () => {
    const plain = build();
    expect(plain.p).toBe(plain.q);
    const named = build(undefined, 4);
    expect(named.p).toBe(plain.p);
    expect(named.q).toBe(colorAtIndex(DEFAULT_PALETTE, 4));
  });
});
