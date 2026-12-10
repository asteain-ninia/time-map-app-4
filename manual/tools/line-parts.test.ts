import { describe, expect, it } from 'vitest';

import { FEATURE_KIND } from '../../src/domain/feature';
import { serialize } from '../../src/domain/persistence/index';
import { buildTmap } from '../../src/shell/io/tmap';

import { buildSampleProject, chainLineParts, SampleBuildError } from './build';
import { parseSampleDefinition } from './definition';
import type { GeoJsonCollection } from './geojson';
import { verifySampleBytes } from './verify';

/** 見出しだけの 2:1 の PNG（アプリの下絵の関門は見出しの寸法だけを見る）。 */
function tinyPng(): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.set([0, 0, 0, 4, 0, 0, 0, 2, 8, 2, 0, 0, 0], 16);
  return b;
}

type P = [number, number][];
const lines = (...features: { name: string; parts: P[] }[]): GeoJsonCollection => ({
  type: 'FeatureCollection',
  features: features.map((f) => ({
    type: 'Feature',
    properties: { NAME: f.name },
    geometry: f.parts.length === 1 ? { type: 'LineString', coordinates: f.parts[0]! } : { type: 'MultiLineString', coordinates: f.parts },
  })),
});

function def(features: unknown[]) {
  return parseSampleDefinition({
    id: 't',
    title: 't',
    projectName: 't',
    timeline: { min: 1900, max: 2000 },
    sources: { s: 'ne_10m_admin_0_boundary_lines_land' },
    features,
  });
}

describe('元データの線から線情報を作る', () => {
  it('向きのそろわない部品を端どうしでつなぎ、1 本の道にする（連続する同じ点は落とす）', () => {
    const path = chainLineParts(
      [
        [
          [2, 0],
          [3, 0],
        ],
        [
          [1, 0],
          [0, 0],
        ],
        [
          [1, 0],
          [2, 0],
          [2, 0],
        ],
      ],
      't',
    );
    // 道は、部品の並びで先に出る端（1 つ目の部品の末尾 (3,0)）から始まる。
    expect(path).toEqual([
      [3, 0],
      [2, 0],
      [1, 0],
      [0, 0],
    ]);
  });

  it('離れた部品・枝分かれ・輪は断る', () => {
    const seg = (a: number, b: number): P => [
      [a, 0],
      [b, 0],
    ];
    expect(() => chainLineParts([seg(0, 1), seg(2, 3)], 't')).toThrow(SampleBuildError);
    expect(() =>
      chainLineParts(
        [
          seg(0, 1),
          seg(1, 2),
          [
            [1, 0],
            [1, 1],
          ],
        ],
        't',
      ),
    ).toThrow(/枝分かれ/);
    expect(() =>
      chainLineParts(
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
          [
            [1, 1],
            [0, 0],
          ],
        ],
        't',
      ),
    ).toThrow(/輪/);
  });

  it('複数の地物の部品を 1 つの線情報にし、読み直しても食い違い 0・揃え直し 0', () => {
    const c = lines(
      {
        name: 'A',
        parts: [
          [
            [10, 30],
            [11, 31],
          ],
          [
            [12, 32],
            [11, 31],
          ],
        ],
      },
      {
        name: 'B',
        parts: [
          [
            [12, 32],
            [13, 32],
          ],
        ],
      },
    );
    const d = def([{ kind: 'line', id: 'l', name: '線', from: 1950, kindLabel: '停戦線', parts: [{ source: 's', where: { NAME: ['A', 'B'] } }] }]);
    const { project } = buildSampleProject(d, { s: c });
    const feature = project.histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(feature.kind).toBe(FEATURE_KIND.Line);
    expect(feature.kindLabel).toBe('停戦線');
    if (feature.kind !== FEATURE_KIND.Line) throw new Error('not line');
    expect(feature.vertexIds).toHaveLength(4);
    const report = verifySampleBytes(buildTmap({ manifest: serialize(project), baseMapImage: tinyPng() }), project);
    expect(report.ok).toBe(true);
  });

  it('線に path と parts の両方、またはどちらも無いと定義の誤り', () => {
    expect(() => def([{ kind: 'line', id: 'l', name: '線', from: 1950 }])).toThrow(/どちらか一方/);
    expect(() =>
      def([
        {
          kind: 'line',
          id: 'l',
          name: '線',
          from: 1950,
          path: [
            [0, 0],
            [1, 1],
          ],
          parts: [{ source: 's', where: { NAME: 'A' } }],
        },
      ]),
    ).toThrow(/どちらか一方/);
  });
});
