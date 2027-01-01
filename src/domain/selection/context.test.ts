// U22 context-analysis tests — 受け入れ基準 4 (single-owner only) + 5 (raw-set
// 単一/複数/不明/空 4-way exhaustive classification, 教訓 5.10).

import { describe, expect, it } from 'vitest';

import { ownerLookupFromMap } from './contracts';
import { CONTEXT_KIND, EMPTY_CONTEXT, analyzeVertexContext } from './context';
import { fid, owners, vidSet } from './fixtures';

// --- 受け入れ基準 5: the four classifications, each its own test --------------

describe('vertex-context classification (FR-81, 教訓 5.10)', () => {
  it('EMPTY: an empty set short-circuits to Empty (before any lookup)', () => {
    const ctx = analyzeVertexContext(
      vidSet(),
      ownerLookupFromMap(owners()),
    );
    expect(ctx).toEqual(EMPTY_CONTEXT);
    expect(ctx.kind).toBe(CONTEXT_KIND.Empty);
  });

  it('SINGLE: all vertices owned by one feature → that feature is the context', () => {
    const ctx = analyzeVertexContext(
      vidSet('A-v0', 'A-v1', 'A-v2'),
      ownerLookupFromMap(owners(['A-v0', 'A'], ['A-v1', 'A'], ['A-v2', 'A'])),
    );
    expect(ctx.kind).toBe(CONTEXT_KIND.Single);
    if (ctx.kind === CONTEXT_KIND.Single) {
      expect(ctx.ownerFeatureId).toBe(fid('A'));
    }
  });

  it('MULTI: vertices spanning >1 feature → Multi', () => {
    const ctx = analyzeVertexContext(
      vidSet('A-v0', 'B-v0'),
      ownerLookupFromMap(owners(['A-v0', 'A'], ['B-v0', 'B'])),
    );
    expect(ctx.kind).toBe(CONTEXT_KIND.Multi);
  });

  it('UNKNOWN: an unresolved owner forces Unknown, never silently dropped', () => {
    // A-v0 resolves to A, but X-v9 has no owner. 教訓 5.10: this must NOT look
    // like a clean single owner.
    const ctx = analyzeVertexContext(
      vidSet('A-v0', 'X-v9'),
      ownerLookupFromMap(owners(['A-v0', 'A'])),
    );
    expect(ctx.kind).toBe(CONTEXT_KIND.Unknown);
  });

  it('UNKNOWN dominates even when every OTHER vertex shares one owner', () => {
    const ctx = analyzeVertexContext(
      vidSet('A-v0', 'A-v1', 'ghost'),
      ownerLookupFromMap(owners(['A-v0', 'A'], ['A-v1', 'A'])),
    );
    expect(ctx.kind).toBe(CONTEXT_KIND.Unknown);
  });
  it('共有頂点の最初の持ち主が異なっても全頂点を持つ地物が1件だけならそこを返す', () => {
    const lookup = { ...ownerLookupFromMap(owners(['A-v0', 'A'], ['shared', 'B'])),
      uniqueCommonOwnerOf: () => fid('A') };
    expect(analyzeVertexContext(vidSet('A-v0', 'shared'), lookup)).toEqual({
      kind: CONTEXT_KIND.Single, ownerFeatureId: fid('A'),
    });
  });

  it('全部を持つ地物が無いか複数なら従来の複数案内を変えない', () => {
    const lookup = { ...ownerLookupFromMap(owners(['A-v0', 'A'], ['B-v0', 'B'])),
      uniqueCommonOwnerOf: () => null };
    expect(analyzeVertexContext(vidSet('A-v0', 'B-v0'), lookup)).toEqual({kind: CONTEXT_KIND.Multi});
  });

  it('不明や従来の単一判定では共有候補の再検索を行わない', () => {
    const lookup = { ...ownerLookupFromMap(owners(['A-v0', 'A'], ['A-v1', 'A'])),
      uniqueCommonOwnerOf: () => { throw new Error('不要な検索'); } };
    expect(analyzeVertexContext(vidSet('A-v0', 'ghost'), lookup)).toEqual({kind: CONTEXT_KIND.Unknown});
    expect(analyzeVertexContext(vidSet('A-v0', 'A-v1'), lookup)).toEqual({
      kind: CONTEXT_KIND.Single, ownerFeatureId: fid('A'),
    });
  });
});
