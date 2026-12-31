// U30 — 合体 (結合) の不変条件プロパティテスト (受け入れ基準 7, fast-check)。
//
// ランダム生成した面情報集合 (末端・集約・混在) に対し、種別ごとの規則を生成入力で検証する。

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { createBasicAttributes } from '../attributes';
import { type Feature } from '../feature';
import { type FeatureId } from '../ids';
import { createVertexStore, type Vertex } from '../vertex';
import { buildForest, hasChildren } from '../hierarchy/forest';
import {
  MERGE_KIND,
  MERGE_STATUS,
  buildMergeProposal,
} from './proposal';
import { agg, COLOR, makeIdPorts, rectLeaf, storeOf } from './fixtures';
import { parentNone, propertyNew } from './decision';

/** 西から `i` 番目に置く 10 度角の末端。隣とは離れている。 */
const tileAt = (id: string, i: number, south = 0, parentId?: FeatureId) =>
  rectLeaf(id, i * 20, south, i * 20 + 10, south + 10, 0, 100, parentId);

describe('受け入れ基準 7: プロパティ (末端のみ結合)', () => {
  it('成功時、結果は常に 1 件・新規 ID・末端、元末端は全件消滅', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5 }), (n) => {
        const leaves = Array.from({ length: n }, (_, i) => tileAt(`L${i}`, i));
        const features = leaves.map((l) => l.feature);
        const vertices = storeOf(...leaves);
        const targetIds = features.map((f) => f.id);
        const r = buildMergeProposal({
          features,
          vertices,
          targetIds,
          parentDecision: parentNone,
          propertyDecision: propertyNew({
            attributes: createBasicAttributes('m', 0, 100),
            color: COLOR,
          }),
          ids: makeIdPorts(`p${n}`),
        });
        expect(r.status).toBe(MERGE_STATUS.Proposal);
        if (r.status !== MERGE_STATUS.Proposal) return;
        const p = r.proposal;
        expect(p.mergeKind).toBe(MERGE_KIND.LeafOnly);
        // 結果地物 1 件・新規。
        const result = p.nextFeatures.filter((f) => f.id === p.resultFeatureId);
        expect(result.length).toBe(1);
        expect(result[0]?.kind).toBe('leaf');
        expect(targetIds).not.toContain(p.resultFeatureId);
        // 元末端は全件消滅。
        for (const id of targetIds) {
          expect(p.nextFeatures.find((f) => f.id === id)).toBeUndefined();
        }
        expect(new Set(p.deletedIds)).toEqual(new Set(targetIds));
      }),
    );
  });
});

describe('受け入れ基準 7: プロパティ (集約のみ結合)', () => {
  it('成功時、結果は形状属性を持たない 1 集約、下位は平坦化統合され同一性保持', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 4 }), (n) => {
        const aggregates: Feature[] = [];
        const childLeaves: ReturnType<typeof tileAt>[] = [];
        const aggIds: FeatureId[] = [];
        for (let i = 0; i < n; i += 1) {
          const aggregate = agg(`A${i}`);
          aggIds.push(aggregate.id);
          childLeaves.push(tileAt(`c${i}`, i, 0, aggregate.id));
          aggregates.push(aggregate);
        }
        const features = [...childLeaves.map((c) => c.feature), ...aggregates];
        const vertices = storeOf(...childLeaves);
        const r = buildMergeProposal({
          features,
          vertices,
          targetIds: aggIds,
          parentDecision: parentNone,
          propertyDecision: propertyNew({
            attributes: createBasicAttributes('agg', 0, 100),
            color: COLOR,
          }),
          ids: makeIdPorts(`a${n}`),
        });
        expect(r.status).toBe(MERGE_STATUS.Proposal);
        if (r.status !== MERGE_STATUS.Proposal) return;
        const p = r.proposal;
        expect(p.mergeKind).toBe(MERGE_KIND.AggregateOnly);
        const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
        expect(result?.kind).toBe('aggregate');
        expect(result).not.toHaveProperty('shape');
        // 結果集約は下位を持つ (forest 結果状態)。
        const forest = buildForest(p.nextFeatures);
        expect(hasChildren(forest, p.resultFeatureId)).toBe(true);
        // 元集約は消滅。
        for (const id of aggIds) {
          expect(p.nextFeatures.find((f) => f.id === id)).toBeUndefined();
        }
        // 全下位は同一性保持・結果集約が親。
        for (const c of childLeaves) {
          const next = p.nextFeatures.find((f) => f.id === c.feature.id);
          expect(next).toBeDefined();
          expect(next?.parentId).toBe(p.resultFeatureId);
        }
      }),
    );
  });
});

describe('受け入れ基準 7: プロパティ (混在結合は下位に末端を含む)', () => {
  it('成功時、結果集約の下位に末端対象が含まれ末端は同一性保持', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), (numAgg, numLeaf) => {
        const features: Feature[] = [];
        const allVerts: Vertex[] = [];
        const targetIds: FeatureId[] = [];
        const leafTargetIds: FeatureId[] = [];
        for (let i = 0; i < numAgg; i += 1) {
          const aggregate = agg(`A${i}`);
          targetIds.push(aggregate.id);
          const child = tileAt(`ac${i}`, i, 50, aggregate.id);
          features.push(child.feature, aggregate);
          allVerts.push(...child.vertices);
        }
        for (let i = 0; i < numLeaf; i += 1) {
          const leaf = tileAt(`L${i}`, i);
          features.push(leaf.feature);
          allVerts.push(...leaf.vertices);
          targetIds.push(leaf.feature.id);
          leafTargetIds.push(leaf.feature.id);
        }
        const vertices = createVertexStore(allVerts);
        const r = buildMergeProposal({
          features,
          vertices,
          targetIds,
          parentDecision: parentNone,
          propertyDecision: propertyNew({
            attributes: createBasicAttributes('mixed', 0, 100),
            color: COLOR,
          }),
          ids: makeIdPorts(`x${numAgg}-${numLeaf}`),
        });
        expect(r.status).toBe(MERGE_STATUS.Proposal);
        if (r.status !== MERGE_STATUS.Proposal) return;
        const p = r.proposal;
        expect(p.mergeKind).toBe(MERGE_KIND.Mixed);
        // 末端対象は同一性保持・結果集約が親 (下位として継続)。
        for (const id of leafTargetIds) {
          const next = p.nextFeatures.find((f) => f.id === id);
          expect(next).toBeDefined();
          expect(next?.parentId).toBe(p.resultFeatureId);
        }
      }),
    );
  });
});
