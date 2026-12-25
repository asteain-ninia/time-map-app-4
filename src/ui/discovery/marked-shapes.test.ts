// チェックを付けた線情報の強調に渡す折れ線（B653）。

import { describe, expect, it } from 'vitest';

import type { AddSnapshot } from '../../domain/add/index';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal } from '../../domain/consistency/index';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createLineFeature } from '../../domain/feature';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { buildEmptyProject } from '../file-ops/save-context';
import { clearLiveLookupCache } from '../live-lookup';

import { markedDrawInputs } from './marked-shapes';

const T = timePointYear(1000);

function projectWithLine(coords: readonly (readonly [number, number])[]) {
  const vertices = coords.map(([lon, lat], i) => createVertex(asVertexId(`v${i}`), { lon, lat }));
  const feature = createLineFeature(
    asFeatureId('line'),
    createBasicAttributes('line', 1000, 1100),
    createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1'),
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
