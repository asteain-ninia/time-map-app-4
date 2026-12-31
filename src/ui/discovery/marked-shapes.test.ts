// チェックを付けた線情報の強調に渡す折れ線（B653）。

import { describe, expect, it } from 'vitest';

import type { AddSnapshot } from '../../domain/add/index';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createEditProposal } from '../../domain/consistency/index';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createLineFeature } from '../../domain/feature';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { buildEmptyProject } from '../file-ops/save-context';
import { clearLiveLookupCache } from '../live-lookup';

import { buildMarkedHighlight, buildMergeHighlight, buildReparentHighlight } from '../../render/reaffiliation-batch';
import { withLeafShape } from '../../domain/feature';
import { asRingId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { aggOf, hist, leafOf, project, verts } from '../fixtures-vanish-shape';

import { featureShapesAt, markedDrawInputs } from './marked-shapes';

const T = timePointYear(1000);

function projectWithLine(coords: readonly (readonly [number, number])[]) {
  const vertices = coords.map(([lon, lat], i) => createVertex(asVertexId(`v${i}`), { lon, lat }));
  const feature = createLineFeature(
    asFeatureId('line'),
    createBasicAttributes('line', 1000, 1100),
    pointLineColorOf(createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1')),
    vertices.map((v) => v.id),
  );
  const snapshot: AddSnapshot = { feature, vertices, sharedCandidateIds: new Map() };
  return applyAddProposal(buildEmptyProject(), createEditProposal(feature.id, T, snapshot));
}

describe('markedDrawInputs の線情報（B653）', () => {
  it('日付変更線をまたぐ線は、隣の頂点どうしを短いほうでつないだ経度で渡す', () => {
    clearLiveLookupCache();
    const root = projectWithLine([
      [175, 20],
      [-175, 20],
      [-165, 25],
    ]);
    expect(markedDrawInputs(root, T, [asFeatureId('line')]).markedLines).toEqual([
      [
        { lon: 175, lat: 20 },
        { lon: 185, lat: 20 },
        { lon: 195, lat: 25 },
      ],
    ]);
  });

  it('日付変更線をまたがない線は、保存された経度のまま渡す', () => {
    clearLiveLookupCache();
    const root = projectWithLine([
      [155, 20],
      [165, 20],
    ]);
    expect(markedDrawInputs(root, T, [asFeatureId('line')]).markedLines).toEqual([
      [
        { lon: 155, lat: 20 },
        { lon: 165, lat: 20 },
      ],
    ]);
  });
});

describe('世界を一周する輪郭を持つ面の強調', () => {
  const CAP = [['a0', 0, 60], ['a1', 120, 70], ['a2', -120, 60]] as const;
  const BOX = [['b0', 0, 0], ['b1', 10, 0], ['b2', 10, 10], ['b3', 0, 10]] as const;
  const inN = { parent: 'N' };
  const cap = withLeafShape(leafOf('A', CAP.map(([v]) => v), inN), createShape([
    createTerritoryRing(asRingId('r-A'), CAP.map(([v]) => asVertexId(v)), undefined, 'north'),
  ]));
  const root = project([
    hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
    hist('A', [{ year: 1000, features: [cap], vertices: verts(CAP) }]),
    hist('B', [{ year: 1000, features: [leafOf('B', BOX.map(([v]) => v), inN)], vertices: verts(BOX) }]),
  ]);

  it('印・結合・所属変更のどれも、海岸線の 1 周分から極までの帯で描く', () => {
    const shapes = featureShapesAt(root, T, asFeatureId('A'));
    for (const batch of [
      buildMarkedHighlight(markedDrawInputs(root, T, [asFeatureId('A')])),
      buildMergeHighlight({ targetShapes: shapes }),
      buildReparentHighlight({ targetShapes: shapes, newParentShapes: [] }),
      buildReparentHighlight({ targetShapes: [], newParentShapes: shapes }),
    ]) {
      expect(batch).toHaveLength(1);
      const { world } = batch[0] as { world?: { bands: { coast: { lon: number; lat: number }[]; to: unknown }[]; lines: unknown[] } };
      expect(world!.bands).toHaveLength(1);
      expect(world!.bands[0]!.to).toBe(90);
      const coast = world!.bands[0]!.coast;
      expect(coast.at(-1)!.lon - coast[0]!.lon).toBe(360);
      // 極の線も、ふさぐ経線も海岸線に入らない。
      expect(coast.map(({ lat }) => lat).sort()).toEqual([60, 60, 70, 70]);
      expect(world!.lines).toEqual([]);
    }
  });

  it('集約地物を選ぶと、普通の下位領域と一周の下位領域の両方が出る', () => {
    const batch = buildMarkedHighlight(markedDrawInputs(root, T, [asFeatureId('N')]));
    expect(batch.map((p) => 'world' in p)).toEqual([true, false]);
  });
});
