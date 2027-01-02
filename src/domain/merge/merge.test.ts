// U30 — 合体 (結合) 機能の単体テスト (受け入れ基準 1〜6)。

import { describe, expect, it } from 'vitest';

import { buildForest, hasChildren } from '../hierarchy/forest';
import { asFeatureId, asRingId, type VertexId } from '../ids';
import { createVertex, createVertexStore, getVertex } from '../vertex';
import { createCoordinate } from '../coordinate';
import {
  MERGE_KIND,
  MERGE_STATUS,
  buildMergeProposal,
  classifyMerge,
  mergeEndingTargets,
  mergeGainingParentId,
  toMergeEditProposal,
  type MergeProposal,
} from './proposal';
import { timePointYear } from '../time/time-point';
import { createLeafFeature, createLineFeature, createPointFeature, type Feature } from '../feature';
import { createShape, createTerritoryRing } from '../ring';
import {
  MERGE_REJECT,
  validateMergePreconditions,
} from './precondition';
import {
  allowedMergeParentCandidates,
  propertyInheritCandidates,
} from './candidates';
import {
  parentExisting,
  parentNone,
  parentCreate,
  propertyInherit,
  propertyNew,
} from './decision';
import {
  MSG_MERGE_INHERIT_SOURCE,
  MSG_MERGE_LONG_EDGE,
  MSG_MERGE_NOT_AREA,
  MSG_MERGE_NOT_PRESENT,
  MSG_MERGE_TOO_FEW,
  MSG_MERGE_UNION_REJECTED,
} from './messages';
import { agg, fid, makeIdPorts, rectLeaf, storeOf, featuresOf, COLOR } from './fixtures';
import { createBasicAttributes, pointLineColorOf } from '../attributes';
import { childIdsIn } from '../hierarchy/fixtures-existence';

function proposalOf(r: ReturnType<typeof buildMergeProposal>): MergeProposal {
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`expected proposal, got ${JSON.stringify(r)}`);
  return r.proposal;
}

describe('U30 種別判定 (FR-51, 教訓 5.6)', () => {
  it('下位領域の有無 (結果状態) で末端/集約を判定する', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const child = rectLeaf('child', 0, 0, 5, 5, 0, 100, fid('agg1'));
    const aggregate = agg('agg1');
    const features = featuresOf([a, b, child], [aggregate]);
    const forest = buildForest(features);

    expect(classifyMerge(forest, [fid('a'), fid('b')])).toBe(MERGE_KIND.LeafOnly);
    expect(classifyMerge(forest, [fid('agg1')])).toBe(MERGE_KIND.AggregateOnly);
    expect(classifyMerge(forest, [fid('a'), fid('agg1')])).toBe(MERGE_KIND.Mixed);
  });
});

describe('受け入れ基準 1: 末端のみ結合', () => {
  it('隣接 2 末端を結合すると論理和の 1 末端が新規生成され元末端は同一性終了', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const features = featuresOf([a, b]);
    const vertices = storeOf(a, b);
    const r = buildMergeProposal({
      features,
      vertices,
      targetIds: [fid('a'), fid('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('merged', 0, 100),
        color: COLOR,
      }),
      ids: makeIdPorts(),
    });
    const p = proposalOf(r);
    expect(p.mergeKind).toBe(MERGE_KIND.LeafOnly);
    // 元末端は消える。
    expect(p.nextFeatures.find((f) => f.id === fid('a'))).toBeUndefined();
    expect(p.nextFeatures.find((f) => f.id === fid('b'))).toBeUndefined();
    expect([...p.deletedIds].sort()).toEqual([fid('a'), fid('b')].sort());
    // 結果地物は新規 ID で 1 件。
    const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
    expect(result).toBeDefined();
    expect(result?.kind).toBe('leaf');
    expect(p.resultFeatureId).not.toBe(fid('a'));
    expect(p.resultFeatureId).not.toBe(fid('b'));
    expect(p.createdIds).toContain(p.resultFeatureId);
  });
});

describe('受け入れ基準 1: 集約のみ結合', () => {
  it('2 集約を結合すると下位平坦化統合した 1 集約が新規生成、下位は同一性保持・上位付け替え、元集約は同一性終了', () => {
    const c1 = rectLeaf('c1', 0, 0, 5, 5, 0, 100, fid('A'));
    const c2 = rectLeaf('c2', 5, 0, 10, 5, 0, 100, fid('B'));
    const A = agg('A');
    const B = agg('B');
    const features = featuresOf([c1, c2], [A, B]);
    const vertices = storeOf(c1, c2);
    const r = buildMergeProposal({
      features,
      vertices,
      targetIds: [fid('A'), fid('B')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('union-agg', 0, 100),
        color: COLOR,
      }),
      ids: makeIdPorts(),
    });
    const p = proposalOf(r);
    expect(p.mergeKind).toBe(MERGE_KIND.AggregateOnly);
    // 元集約は消える。
    expect(p.nextFeatures.find((f) => f.id === fid('A'))).toBeUndefined();
    expect(p.nextFeatures.find((f) => f.id === fid('B'))).toBeUndefined();
    expect([...p.deletedIds].sort()).toEqual([fid('A'), fid('B')].sort());
    // 結果集約は新規・形状属性なし。
    const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
    expect(result?.kind).toBe('aggregate');
    expect(result).not.toHaveProperty('shape');
    // 下位 c1/c2 は同一性保持・親が結果集約へ付け替え。
    const c1Next = p.nextFeatures.find((f) => f.id === fid('c1'));
    const c2Next = p.nextFeatures.find((f) => f.id === fid('c2'));
    expect(c1Next?.parentId).toBe(p.resultFeatureId);
    expect(c2Next?.parentId).toBe(p.resultFeatureId);
    expect(p.survivedTouchedIds).toContain(fid('c1'));
    expect(p.survivedTouchedIds).toContain(fid('c2'));
    expect(childIdsIn(p.nextFeatures, p.resultFeatureId)).toEqual([fid('c1'), fid('c2')]);
  });
});

describe('受け入れ基準 1: 混在結合', () => {
  it('末端+集約を結合すると集約の下位に末端を加えた 1 集約が新規生成、加えた末端は同一性継続', () => {
    const child = rectLeaf('child', 0, 0, 5, 5, 0, 100, fid('A'));
    const leaf = rectLeaf('leaf', 5, 0, 10, 5);
    const A = agg('A');
    const features = featuresOf([child, leaf], [A]);
    const vertices = storeOf(child, leaf);
    const r = buildMergeProposal({
      features,
      vertices,
      targetIds: [fid('A'), fid('leaf')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('mixed-agg', 0, 100),
        color: COLOR,
      }),
      ids: makeIdPorts(),
    });
    const p = proposalOf(r);
    expect(p.mergeKind).toBe(MERGE_KIND.Mixed);
    // 元集約 A は消える。末端 leaf は継続。
    expect(p.nextFeatures.find((f) => f.id === fid('A'))).toBeUndefined();
    expect(p.deletedIds).toEqual([fid('A')]);
    const leafNext = p.nextFeatures.find((f) => f.id === fid('leaf'));
    expect(leafNext).toBeDefined();
    expect(leafNext?.kind).toBe('leaf');
    expect(leafNext?.parentId).toBe(p.resultFeatureId);
    // child も継続し結果集約へ付け替え。
    const childNext = p.nextFeatures.find((f) => f.id === fid('child'));
    expect(childNext?.parentId).toBe(p.resultFeatureId);
    expect(childIdsIn(p.nextFeatures, p.resultFeatureId)).toEqual([fid('child'), fid('leaf')]);
  });
});

describe('受け入れ基準 2: 上位領域・プロパティ決定 (FR-52)', () => {
  it('上位領域 3 択 (既存/新規/親なし) を受理する', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const top = agg('top', 0, 100);
    const features = featuresOf([a, b], [top]);
    const vertices = storeOf(a, b);
    const base = {
      features,
      vertices,
      targetIds: [fid('a'), fid('b')],
      atTime: 50,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('m', 0, 100),
        color: COLOR,
      }),
    };

    const existing = proposalOf(
      buildMergeProposal({ ...base, parentDecision: parentExisting(fid('top')), ids: makeIdPorts('e') }),
    );
    expect(existing.nextFeatures.find((f) => f.id === existing.resultFeatureId)?.parentId).toBe(fid('top'));

    const none = proposalOf(
      buildMergeProposal({ ...base, parentDecision: parentNone, ids: makeIdPorts('n') }),
    );
    expect(none.nextFeatures.find((f) => f.id === none.resultFeatureId)).toBeDefined();
    expect(none.nextFeatures.find((f) => f.id === none.resultFeatureId)?.parentId).toBeUndefined();

    const created = proposalOf(
      buildMergeProposal({
        ...base,
        parentDecision: parentCreate({ name: 'new-top' }, parentNone),
        ids: makeIdPorts('c'),
      }),
    );
    const resultParent = created.nextFeatures.find((f) => f.id === created.resultFeatureId)?.parentId;
    expect(resultParent).toBeDefined();
    expect(created.createdIds).toContain(resultParent!);
    // 新規上位領域が地物集合に存在し最上位 (親なし)。
    const newTop = created.nextFeatures.find((f) => f.id === resultParent);
    expect(newTop?.kind).toBe('aggregate');
    expect(newTop?.parentId).toBeUndefined();
  });

  it('プロパティ 2 択 (引き継ぎ/新規) を受理する', () => {
    const a = rectLeaf('a', 0, 0, 10, 10, 0, 100);
    const b = rectLeaf('b', 10, 0, 20, 10, 0, 100);
    const features = featuresOf([a, b]);
    const vertices = storeOf(a, b);

    const inherited = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyInherit(fid('a')),
        ids: makeIdPorts('i'),
      }),
    );
    const inResult = inherited.nextFeatures.find((f) => f.id === inherited.resultFeatureId);
    expect(inResult?.attributes.name).toBe('a');

    const fresh = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyNew({
          attributes: createBasicAttributes('brand-new', 0, 100),
          color: COLOR,
        }),
        ids: makeIdPorts('f'),
      }),
    );
    expect(fresh.nextFeatures.find((f) => f.id === fresh.resultFeatureId)?.attributes.name).toBe('brand-new');
  });

  it('親候補列挙は結合対象とその下位を除外し、切り口に居る候補を飾りの年で隠さない', () => {
    const child = rectLeaf('child', 0, 0, 5, 5, 0, 100, fid('A'));
    const A = agg('A');
    const b = rectLeaf('b', 10, 0, 20, 10, 0, 100);
    const top = agg('top', 0, 100);
    // 飾りの開始年／終了年が結合対象と重ならない集約地物。その時点の切り口 (features) に
    // 含まれているので存在する。候補から除外してはいけない (B135: 飾りの年は参照しない)。
    const odd = agg('odd', -500, -400);
    const features = featuresOf([child, b], [A, top, odd]);

    const candidates = allowedMergeParentCandidates(features, [fid('A'), fid('b')]);
    const ids = candidates.map((c) => c.featureId);
    expect(ids).toContain(fid('top'));
    expect(ids).toContain(fid('odd')); // 飾りの年が外れていても、切り口に居れば候補。
    expect(ids).not.toContain(fid('A')); // 結合対象。
    expect(ids).not.toContain(fid('child')); // 結合対象の下位。
    expect(ids).not.toContain(fid('b')); // 結合対象。
  });

  it('プロパティ引き継ぎ元候補は結合対象を列挙する', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const features = featuresOf([a, b]);
    const cands = propertyInheritCandidates(features, [fid('a'), fid('b')]);
    expect(cands.map((c) => c.featureId).sort()).toEqual([fid('a'), fid('b')].sort());
  });
});

describe('受け入れ基準 3: 事前条件 (開始前・確定前 同一述語)', () => {
  it('1 件以下は TooFew で拒否 (開始前検証)', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const features = featuresOf([a]);
    const v = validateMergePreconditions(features, [fid('a')]);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toBe(MERGE_REJECT.TooFew);
  });

  it('対象時間の切り口に居ない対象は NotPresentAtTime で拒否', () => {
    const a = rectLeaf('a', 0, 0, 10, 10, 0, 100);
    // 切り口 (その時間に存在する地物の集合) に b が居ない ＝ b はその時間に存在しない。
    const features = featuresOf([a]);
    const v = validateMergePreconditions(features, [fid('a'), fid('b')]);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.reason).toBe(MERGE_REJECT.NotPresentAtTime);
      expect(v.featureIds).toEqual([fid('b')]);
    }
  });

  it('飾りの開始年／終了年は読まない: 切り口に居る対象は年の値に関わらず通る (B135)', () => {
    // 分割してできた片は、飾りの年が「切った年 / 切った年」(例 3000 / 3000) になる。切った年より
    // 新しい年の切り口に含まれているなら、歴史の錨が有効なため結合できなければならない。
    const a = rectLeaf('a', 0, 0, 10, 10, 0, 9999);
    const b = rectLeaf('b', 10, 0, 20, 10, 3000, 3000);
    const features = featuresOf([a, b]);
    expect(validateMergePreconditions(features, [fid('a'), fid('b')])).toEqual({ ok: true });
  });

  it('縦方向 (上位下位) 関係にある対象は VerticalRelation で拒否', () => {
    const child = rectLeaf('child', 0, 0, 5, 5, 0, 100, fid('A'));
    const A = agg('A');
    const features = featuresOf([child], [A]);
    const v = validateMergePreconditions(features, [fid('A'), fid('child')]);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toBe(MERGE_REJECT.VerticalRelation);
  });

  it.each([
    ['末端地物', [fid('a')]],
    ['集約地物', [fid('A')]],
  ] as const)('点情報・線情報は %s と一緒に選んでも結合できず、理由を返す（FR-50）', (_name, area) => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const child = rectLeaf('child', 20, 0, 30, 10, 0, 100, fid('A'));
    const corner = (i: number): VertexId => child.vertices[i]!.id;
    const point = createPointFeature(fid('p'), createBasicAttributes('p', 0, 100), pointLineColorOf(COLOR), corner(0));
    const line = createLineFeature(fid('l'), createBasicAttributes('l', 0, 100), pointLineColorOf(COLOR), [corner(0), corner(1)]);
    const features = [...featuresOf([a, child], [agg('A')]), point, line];
    for (const other of [point.id, line.id]) {
      const r = buildMergeProposal({
        features,
        vertices: storeOf(a, child),
        targetIds: [...area, other],
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
        ids: makeIdPorts(),
      });
      expect(r).toMatchObject({
        status: MERGE_STATUS.Rejected,
        kind: MERGE_REJECT.NotArea,
        message: MSG_MERGE_NOT_AREA,
      });
    }
  });

  it('確定前検証も同一述語で走り、UI を経由しない直接 buildMergeProposal でも拒否し状態不変', () => {
    const a = rectLeaf('a', 0, 0, 10, 10, 0, 100);
    const b = rectLeaf('b', 10, 0, 20, 10, 0, 100);
    const features = featuresOf([a]); // b は切り口に居ない。
    const vertices = storeOf(a, b);
    const r = buildMergeProposal({
      features,
      vertices,
      targetIds: [fid('a'), fid('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe(MERGE_REJECT.NotPresentAtTime);
      expect(r.message).toBe(MSG_MERGE_NOT_PRESENT);
    }
    // 状態 (入力) は不変。
    expect(features.length).toBe(1);
  });

  it('拒否理由は日本語メッセージと機械可読フィールドの両方を返す', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const features = featuresOf([a]);
    const r = buildMergeProposal({
      features,
      vertices: storeOf(a),
      targetIds: [fid('a')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe(MERGE_REJECT.TooFew);
      expect(r.message).toBe(MSG_MERGE_TOO_FEW);
    } else {
      throw new Error('expected rejection');
    }
  });

  it('縦方向関係判定は循環参照を含む壊れたデータでも有限終了する (教訓 5.28)', () => {
    // A→B→A の循環 (parentId が相互参照)。
    const A = agg('A', 0, 100, fid('B'));
    const B = agg('B', 0, 100, fid('A'));
    const c = rectLeaf('c', 0, 0, 5, 5);
    const features = featuresOf([c], [A, B]);
    // 無限ループせず判定が返ること (結果値は問わない)。
    const v = validateMergePreconditions(features, [fid('A'), fid('c')]);
    expect(typeof v.ok).toBe('boolean');
  });
});

describe('受け入れ基準 4: 非隣接末端は飛び地を持つ単一末端 (FR-51, 教訓 5.1)', () => {
  it('分離した 2 末端の和が複数領土リングの 1 末端になり片落としが起きない', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 100, 100, 110, 110); // 完全に分離。
    const features = featuresOf([a, b]);
    const vertices = storeOf(a, b);
    const p = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
        ids: makeIdPorts(),
      }),
    );
    const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
    expect(result?.kind).toBe('leaf');
    if (result?.kind === 'leaf') {
      const territoryRings = result.shape.rings.filter((r) => r.kind === 'territory');
      // 2 つの分離領土リング (飛び地)。
      expect(territoryRings.length).toBe(2);
    }
  });
});

describe('受け入れ基準 5: 不可分 1 アンドゥ・共有頂点継続', () => {
  it('角で接する共有頂点は、結合後も元の id のまま結果地物が引き、remap は空 (FR-95 / B136)', () => {
    // 末端 a (正方形 [0,0]-[10,10]) と末端 b (正方形 [10,10]-[20,20]) が角 (10,10) で接する。
    // 両末端の領土リングは共有頂点 sc (10,10) を「同一 VertexId」で参照する (真に共有)。
    // 角接合のため和の外周角として残る。座標の変わらない頂点は、結果地物が元の id と体のまま
    // 参照する (B136) ため、remap は空になる。
    const sc = 'shared-corner' as unknown as VertexId; // (10,10)
    const va0 = createVertex('a-v0' as unknown as VertexId, createCoordinate(0, 0));
    const va1 = createVertex('a-v1' as unknown as VertexId, createCoordinate(10, 0));
    const va3 = createVertex('a-v3' as unknown as VertexId, createCoordinate(0, 10));
    const vsc = createVertex(sc, createCoordinate(10, 10));
    const vb1 = createVertex('b-v1' as unknown as VertexId, createCoordinate(20, 10));
    const vb2 = createVertex('b-v2' as unknown as VertexId, createCoordinate(20, 20));
    const vb3 = createVertex('b-v3' as unknown as VertexId, createCoordinate(10, 20));
    const store = createVertexStore([va0, va1, va3, vsc, vb1, vb2, vb3]);

    const aRing = createTerritoryRing(asRingId('a-r0'), [va0.id, va1.id, sc, va3.id]);
    const bRing = createTerritoryRing(asRingId('b-r0'), [sc, vb1.id, vb2.id, vb3.id]);
    const a = createLeafFeature(
      asFeatureId('a'),
      createBasicAttributes('a', 0, 100),
      COLOR,
      createShape([aRing]),
    );
    const b = createLeafFeature(
      asFeatureId('b'),
      createBasicAttributes('b', 0, 100),
      COLOR,
      createShape([bRing]),
    );
    const features: Feature[] = [a, b];

    // 実際の結合編集案を組み、その vertexRemap を取り出す (手書きしない)。
    const p = proposalOf(
      buildMergeProposal({
        features,
        vertices: store,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
        ids: makeIdPorts(),
      }),
    );
    // 旧共有頂点 sc は和の角として残り、元の id のまま結果地物が引く (U06 後の量子化座標照合)。
    expect(p.vertexRemap.size).toBe(0);
    const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
    if (result?.kind !== 'leaf') throw new Error('結果は末端');
    expect(result.shape.rings.flatMap((r) => r.vertexIds)).toContain(sc);
    expect(getVertex(p.nextVertices, sc)).toBe(vsc);
  });
});

// 結合の編集案は、結果地物に錨を打つ形で整合性維持プロセスへ渡る（確定の経路は
// `ui/consistency-binding.ts` の `createLiveMergeBinding`）。
describe('受け入れ基準 5 (U13 結合): 編集案の写像', () => {
  it('toMergeEditProposal は結果地物に錨を打ち、編集案の結果を中身に載せる。その結果は末端排他・階層整合を保つ', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const features = featuresOf([a, b]);
    const vertices = storeOf(a, b);
    const p = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
        ids: makeIdPorts(),
      }),
    );
    const at = timePointYear(50);
    const editProposal = toMergeEditProposal(p, at);
    expect(editProposal.featureId).toBe(p.resultFeatureId);
    expect(editProposal.anchorTime).toBe(at);
    expect(editProposal.snapshot.nextFeatures).toBe(p.nextFeatures);
    expect(editProposal.snapshot.nextVertices).toBe(p.nextVertices);

    // 適用した結果の不変条件: 元の地物は残らず、結果地物が 1 つ存在して forest として構成でき、
    // 存在しない親を参照しない。末端どうしの結合なので、結果は下位領域を持たない末端地物になる
    // （末端排他）。
    const next = p.nextFeatures;
    const byId = new Map(next.map((f) => [f.id, f] as const));
    for (const id of p.deletedIds) expect(byId.has(id)).toBe(false);
    expect(byId.has(fid('a'))).toBe(false);
    expect(byId.has(fid('b'))).toBe(false);
    const forest = buildForest(next);
    expect(forest.byId.has(p.resultFeatureId)).toBe(true);
    for (const f of next) {
      if (f.parentId !== undefined) expect(byId.has(f.parentId)).toBe(true);
    }
    expect(p.mergeKind).toBe(MERGE_KIND.LeafOnly);
    expect(byId.get(p.resultFeatureId)?.kind).toBe('leaf');
    expect(hasChildren(forest, p.resultFeatureId)).toBe(false);
  });
});

describe('受け入れ基準 6: domain 純粋性・拒否時の状態不変', () => {
  it('拒否時に入力 features / vertices を破壊しない', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    // 結合の年の断面に b が無い。地物の表示用の存続年ではなく、断面の地物で判定する。
    const input = { features: featuresOf([a]), vertices: storeOf(a) };
    const before = structuredClone(input);
    const result = buildMergeProposal({
      ...input,
      targetIds: [fid('a'), fid('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(result).toMatchObject({
      status: MERGE_STATUS.Rejected,
      kind: MERGE_REJECT.NotPresentAtTime,
      detail: { featureIds: [fid('b')] },
    });
    expect(input).toEqual(before);
  });
});

describe('消える主体と置き場の数え方', () => {
  it('末端地物だけの合体では全部、集約地物を含む合体では下位領域を持つものだけが消える', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const child = rectLeaf('child', 0, 0, 5, 5, 0, 100, fid('agg1'));
    const aggregate = agg('agg1');
    const features = featuresOf([a, b, child], [aggregate]);
    expect(mergeEndingTargets(features, [fid('a'), fid('b'), fid('a')])).toEqual([fid('a'), fid('b')]);
    expect(mergeEndingTargets(features, [fid('agg1'), fid('a')])).toEqual([fid('agg1')]);
    expect(mergeEndingTargets(features, [fid('agg1'), fid('agg1')])).toEqual([fid('agg1')]);
  });

  it('結果地物を下位領域に得る地物は、上位領域の決定の置き場を指す', () => {
    expect(mergeGainingParentId(parentNone)).toBeUndefined();
    expect(mergeGainingParentId(parentExisting(fid('top')))).toBe(fid('top'));
    expect(mergeGainingParentId(parentCreate({ name: 'new-top' }, parentExisting(fid('top'))))).toBe(fid('top'));
    expect(mergeGainingParentId(parentCreate({ name: 'new-top' }, parentNone))).toBeUndefined();
  });
});

describe('提案の付随情報と拒否の種類', () => {
  const twoLeaves = () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    return { features: featuresOf([a, b]), vertices: storeOf(a, b) };
  };

  it('直轄領の名前は前後の空白を落として載せ、空白だけなら載せない。引き継ぎ元も載せる', () => {
    const { features, vertices } = twoLeaves();
    const named = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyInherit(fid('a')),
        ids: makeIdPorts('n'),
        directDomainNameOverride: '  直轄の名  ',
      }),
    );
    expect(named.directDomainNameOverride).toBe('直轄の名');
    expect(named.propertySourceId).toBe(fid('a'));

    const blank = proposalOf(
      buildMergeProposal({
        features,
        vertices,
        targetIds: [fid('a'), fid('b')],
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
        ids: makeIdPorts('b'),
        directDomainNameOverride: '   ',
      }),
    );
    expect(blank.directDomainNameOverride).toBeUndefined();
    expect(blank.propertySourceId).toBeUndefined();
  });

  it('引き継ぎ元が切り口に居なければ、理由と引き継ぎ元を添えて断る', () => {
    const { features, vertices } = twoLeaves();
    const r = buildMergeProposal({
      features,
      vertices,
      targetIds: [fid('a'), fid('b')],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(fid('missing')),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe('inherit-source');
      expect(r.message).toBe(MSG_MERGE_INHERIT_SOURCE);
      expect(r.detail).toEqual({ sourceId: fid('missing') });
    }
  });

  it('B1308: 同じ年に居るが結合対象でない地物を引き継ぎ元に選べない。選べる対象からは引き継げる', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const c = rectLeaf('c', 30, 0, 40, 10);
    const features = featuresOf([a, b, c]);
    const vertices = storeOf(a, b, c);
    const targets = [a.feature.id, b.feature.id];
    const common = { features, vertices, targetIds: targets, parentDecision: parentNone };
    const ids = makeIdPorts();
    const rejected = buildMergeProposal({ ...common, propertyDecision: propertyInherit(c.feature.id), ids });
    expect(rejected).toEqual({
      status: MERGE_STATUS.Rejected, kind: 'inherit-source', message: MSG_MERGE_INHERIT_SOURCE,
      detail: { sourceId: c.feature.id },
    });
    // 断った案が採番も進めないこと。
    expect(ids.nextFeatureId()).toBe(fid('m-f0'));
    const eligible = propertyInheritCandidates(features, targets).map((x) => x.featureId);
    expect(eligible).toEqual(targets);
    for (const source of [a.feature, b.feature]) {
      const p = proposalOf(buildMergeProposal({
        ...common, propertyDecision: propertyInherit(source.id), ids: makeIdPorts(),
      }));
      expect(p.propertySourceId).toBe(source.id);
      expect(p.nextFeatures.find((f) => f.id === p.resultFeatureId)?.attributes.name).toBe(source.attributes.name);
      expect(p.nextFeatures.find((f) => f.id === c.feature.id)).toBe(c.feature);
    }
  });

  it('経度180度以上の辺ができる和は、長い辺として断る', () => {
    const wide = rectLeaf('wide', -170, -80, 10, 80);
    const other = rectLeaf('other', 60, 5, 180, 10);
    const r = buildMergeProposal({
      features: featuresOf([wide, other]),
      vertices: storeOf(wide, other),
      targetIds: [fid('wide'), fid('other')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe('long-edge');
      expect(r.message).toBe(MSG_MERGE_LONG_EDGE);
      expect(r.detail).toEqual({ targetIds: [fid('wide'), fid('other')] });
    }
  });

  it('頂点の体が無い末端地物の和は、和が作れないとして断る', () => {
    const a = rectLeaf('a', 0, 0, 10, 10);
    const b = rectLeaf('b', 10, 0, 20, 10);
    const r = buildMergeProposal({
      features: featuresOf([a, b]),
      vertices: storeOf(a),
      targetIds: [fid('a'), fid('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe('union-rejected');
      expect(r.message).toBe(MSG_MERGE_UNION_REJECTED);
    }
  });

  it('形を持たない集約地物どうしは、和が作れないとして断る', () => {
    const r = buildMergeProposal({
      features: featuresOf([], [agg('A'), agg('B')]),
      vertices: storeOf(),
      targetIds: [fid('A'), fid('B')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('m', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status === MERGE_STATUS.Rejected) {
      expect(r.kind).toBe('union-rejected');
      expect(r.message).toBe(MSG_MERGE_UNION_REJECTED);
    }
  });
});
