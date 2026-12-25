// 末端地物が下位領域を得て集約地物になるとき（FR-35 / FR-36 / FR-37 / FR-41）の単体テスト。
//
// アプリが通る入口は所属変更の編集案（`buildAffiliationProposalForTargets`）なので、末端地物 P の下へ地物を移す形を
// そこへ渡し、「同じ id のまま集約地物になる・元の形 − 下位領域の和が直轄領になる・空になった集約地物が消える」を
// 「入力 → 編集案 → 期待する結果」で確かめる。切り替えの部品（`promoteFeature`）と直轄領の名前の決まり
// （`directDomainName`）は直接呼んで確かめる。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import {
  buildAffiliationProposalForTargets,
  type AffiliationProposal,
  type BuildProposalOptions,
} from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  FEATURE_KIND,
  createAggregateFeature,
  createLeafFeature,
  isDirectDomainLeaf,
  withDetailDocument,
  type AggregateFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import type { GeoMultiPolygon } from '../geometry/index';
import { createShape, createTerritoryRing, RING_KIND } from '../ring';
import { createVertex, createVertexStore, type VertexStore } from '../vertex';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { createIdGeneratorState } from '../id-generator';
import { absentAggregates } from '../hierarchy/existence';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { resolveLeafShape, resolveFeatureArea } from '../hierarchy/resolve-shape';
import { areasEqualWithinTolerance } from '../hierarchy/fixtures-area-equality';
import { validateHierarchy } from '../hierarchy/validate';

import { promoteFeature } from './promote';
import { defaultDirectDomainName, directDomainName } from './direct-domain';

// --- factories --------------------------------------------------------------

const COLOR: ColorInfo = createColorInfo(true, '#112233', '#445566', '#778899');
const COLOR2: ColorInfo = createColorInfo(false, '#abcdef', '#000000', '#ffffff');
const NOW = () => 1000;
const P = asFeatureId('P');

let vSeq = 0;
function vid(): VertexId {
  vSeq += 1;
  return asVertexId(`tv-${vSeq}`);
}

interface BoxSpec {
  readonly lon0: number;
  readonly lat0: number;
  readonly lon1: number;
  readonly lat1: number;
}

/** A rectangle leaf with one territory ring; returns the leaf + its 4 vertices. */
function rectLeaf(
  id: string,
  box: BoxSpec,
  attrsName: string,
  color: ColorInfo = COLOR,
  parentId?: string,
): { leaf: LeafFeature; vertices: ReturnType<typeof createVertex>[] } {
  const corners: WorldCoordinate[] = [
    createCoordinate(box.lon0, box.lat0),
    createCoordinate(box.lon1, box.lat0),
    createCoordinate(box.lon1, box.lat1),
    createCoordinate(box.lon0, box.lat1),
  ];
  const vs = corners.map((c) => createVertex(vid(), c));
  const ring = createTerritoryRing(
    asRingId(`r-${id}`),
    vs.map((v) => v.id),
  );
  const optional = parentId !== undefined ? { parentId: asFeatureId(parentId) } : {};
  const leaf = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(attrsName, 0, 100),
    color,
    createShape([ring]),
    optional,
  );
  return { leaf, vertices: vs };
}

function storeOf(...groups: ReturnType<typeof createVertex>[][]): VertexStore {
  return createVertexStore(groups.flat());
}

/** 所属変更の編集案と、その結果を読むための物。 */
interface Affiliated {
  readonly proposal: AffiliationProposal;
  /** 元の頂点に、直轄領の新しい頂点を足した頂点ストア。 */
  readonly vertices: VertexStore;
  /** 生まれた直轄領（生まれなければ undefined）。 */
  readonly directDomain: LeafFeature | undefined;
}

/** `childIds` を末端地物 P の下へ移す所属変更の編集案を作る（確定の前の検査まで通ったもの）。 */
function affiliate(
  features: readonly Feature[],
  vertices: VertexStore,
  childIds: readonly string[],
  extra: Partial<BuildProposalOptions> = {},
): Affiliated {
  const r = buildAffiliationProposalForTargets(features, childIds.map(asFeatureId), parentExisting(P), {
    idState: createIdGeneratorState(),
    now: NOW,
    vertexStore: vertices,
    ...extra,
  });
  if (r.status !== 'proposal') throw new Error(`編集案にならない: ${JSON.stringify(r)}`);
  const directDomains = r.proposal.nextFeatures.filter(
    (f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && isDirectDomainLeaf(f),
  );
  expect(directDomains.length).toBeLessThanOrEqual(1);
  return {
    proposal: r.proposal,
    vertices: createVertexStore([...vertices.byId.values(), ...r.proposal.newVertices]),
    directDomain: directDomains[0],
  };
}

function feat(features: readonly Feature[], id: string): Feature {
  const f = features.find((x) => x.id === (id as unknown as FeatureId));
  if (f === undefined) throw new Error(`feature ${id} not found`);
  return f;
}

/** 編集案を当てた後の、集約地物 P の形（下位領域の和）。 */
function areaOfP(a: Affiliated): GeoMultiPolygon {
  const area = resolveFeatureArea(buildForest(a.proposal.nextFeatures), a.vertices, P);
  if (area.status !== 'ok') throw new Error(`P の形が解けない: ${area.status}`);
  return area.area;
}

/** 矩形の面の形（期待値を手で組む）。 */
function boxArea(box: BoxSpec): GeoMultiPolygon {
  const r = rectLeaf('expected', box, 'expected');
  return resolveLeafShape(r.leaf.shape, storeOf(r.vertices))!;
}

// ===========================================================================
// 基準 1: 末端→集約遷移と元プロパティ引き継ぎ・形状属性破棄 (FR-36)
// ===========================================================================

describe('基準1 末端→集約遷移・属性引き継ぎ・形状破棄 (FR-36)', () => {
  it('同一 ID で集約へ遷移し、名称・種別・属性・色を引き継ぎ、形状を破棄する', () => {
    // 親 P (0..10) と、その中の C (0..5)。C を P の下へ移すと、P は集約地物になる。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'パルティア', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, '子', COLOR2);
    // P に種別ラベルを付ける。
    const parentLeaf: LeafFeature = { ...parent.leaf, kindLabel: '王国' };

    const a = affiliate([parentLeaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);

    const promoted = feat(a.proposal.nextFeatures, 'P');
    expect(promoted.kind).toBe(FEATURE_KIND.Aggregate);
    expect(promoted.id).toBe(P); // 同一性保持。
    // 引き継ぎ。
    expect(promoted.attributes).toEqual(parentLeaf.attributes);
    expect(promoted.kindLabel).toBe('王国');
    expect(promoted.color).toEqual(COLOR);
    // 形状属性破棄: AggregateFeature に shape フィールドは存在しない (型レベル) かつ
    // 実体にも残らない。
    expect((promoted as unknown as { shape?: unknown }).shape).toBeUndefined();
    // 変わって残った地物として、P と移した C が知らされる。
    expect(a.proposal.survivedTouchedIds).toEqual(expect.arrayContaining([P, asFeatureId('C')]));
  });

  it('promoteFeature は同一 ID・属性・色・親・種別を保ち shape を持たない集約を返す', () => {
    const { leaf } = rectLeaf('X', { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }, '名', COLOR, 'PARENT');
    const withLabel: LeafFeature = { ...leaf, kindLabel: 'ラベル' };
    const agg: AggregateFeature = promoteFeature(withLabel, [asFeatureId('c1')]);
    expect(agg.kind).toBe(FEATURE_KIND.Aggregate);
    expect(agg.id).toBe(asFeatureId('X'));
    expect(agg.parentId).toBe(asFeatureId('PARENT'));
    expect(agg.kindLabel).toBe('ラベル');
    expect(agg.attributes).toEqual(withLabel.attributes);
    expect(agg.childIds).toEqual([asFeatureId('c1')]);
    expect('shape' in agg).toBe(false);
  });

  it('promoteFeature は詳細文書 (FR-98) を昇格後も保持する (確定ドロップ地点の回帰)', () => {
    // 昇格 (identity 保存の constructor 再構築) は kindLabel/parentId と同じ任意共有
    // フィールド運搬規律に乗らなければならない。文書を持つ leaf を昇格しても文書が
    // 消えないこと (教訓 5.7/5.17: サイレントなデータ損失の禁止)。
    const doc = '# 元末端の詳細文書\n\n昇格後も残る。';
    const { leaf } = rectLeaf('X', { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }, '名', COLOR);
    const withDoc = withDetailDocument(leaf, doc);
    const agg = promoteFeature(withDoc, [asFeatureId('c1')]);
    expect(agg.detailDocument).toBe(doc);
  });

  it('所属変更の編集案でも、集約地物になった地物の詳細文書が保持される (FR-98)', () => {
    const doc = '**パルティア**の詳細。';
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'パルティア', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, '子', COLOR2);
    const parentLeaf = withDetailDocument(parent.leaf, doc);
    const a = affiliate([parentLeaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    const promoted = feat(a.proposal.nextFeatures, 'P');
    expect(promoted.kind).toBe(FEATURE_KIND.Aggregate);
    expect(promoted.detailDocument).toBe(doc);
    // 新しく作った直轄領には文書は付かない (absent が正しい)。
    expect(a.directDomain).toBeDefined();
    expect('detailDocument' in a.directDomain!).toBe(false);
  });
});

// ===========================================================================
// 基準 3: 差分から直轄領を自動生成・差分空なら生成しない (FR-37)
// ===========================================================================

describe('基準3 直轄領の差分算出・自動生成 (FR-37)', () => {
  it('元形状が下位領域より広いと直轄領を1つ生成し、全下位領域の和=元形状になる', () => {
    // P: 0..10、子 C: 0..5 (左半分)。差分 = 右半分 5..10 → 直轄領。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '帝国', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, '州', COLOR2);
    const vertices = storeOf(parent.vertices, child.vertices);
    const originalMp = resolveLeafShape(parent.leaf.shape, vertices)!;

    const a = affiliate([parent.leaf, child.leaf], vertices, ['C']);

    const dd = a.directDomain;
    if (dd === undefined) throw new Error('直轄領が無い');
    expect(dd.parentId).toBe(P); // 直轄領は P の下の末端地物 (形状保持)。
    expect(a.proposal.createdIds).toEqual([dd.id]);

    // 全下位領域の和 = 元形状 (FR-39 隙間なし)。
    expect(areasEqualWithinTolerance(areaOfP(a), originalMp)).toBe(true);
    // U08 検証: 隙間なし。
    expect(validateHierarchy(a.proposal.nextFeatures, { vertexStore: a.vertices }).ok).toBe(true);
  });

  it('元形状と下位領域の和が一致すれば直轄領を生成しない', () => {
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '元', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '子', COLOR2);
    const a = affiliate([parent.leaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    expect(a.directDomain).toBeUndefined();
    expect(a.proposal.createdIds).toEqual([]);
    expect(feat(a.proposal.nextFeatures, 'P').kind).toBe(FEATURE_KIND.Aggregate);
    // 下位領域は移した分のみ。
    const forest = buildForest(a.proposal.nextFeatures);
    expect(directChildIds(forest, P)).toEqual([asFeatureId('C')]);
  });

  it('微小スリバー(トレランス内面積ゼロ)は直轄領化しない', () => {
    // 子をごく僅かだけ小さくする。U06 量子化トレランスで差分が消える。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '元', COLOR);
    // 1e-9 のずれは quantize で吸収される想定。
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 10 - 1e-9, lat1: 10 }, '子', COLOR2);
    const a = affiliate([parent.leaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    expect(a.directDomain).toBeUndefined();
  });

  it('複数下位領域の和を対象にする(片落としなし 教訓5.1): 2子の和との差分が直轄領になる', () => {
    // P: 0..10。子 C1: 0..3, C2: 3..6。差分 = 6..10。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '元', COLOR);
    const c1 = rectLeaf('C1', { lon0: 0, lat0: 0, lon1: 3, lat1: 10 }, 'a', COLOR2);
    const c2 = rectLeaf('C2', { lon0: 3, lat0: 0, lon1: 6, lat1: 10 }, 'b', COLOR2);
    const vertices = storeOf(parent.vertices, c1.vertices, c2.vertices);
    const originalMp = resolveLeafShape(parent.leaf.shape, vertices)!;
    const a = affiliate([parent.leaf, c1.leaf, c2.leaf], vertices, ['C1', 'C2']);
    const dd = a.directDomain;
    if (dd === undefined) throw new Error('直轄領が無い');
    expect(
      areasEqualWithinTolerance(
        resolveLeafShape(dd.shape, a.vertices)!,
        boxArea({ lon0: 6, lat0: 0, lon1: 10, lat1: 10 }),
      ),
    ).toBe(true);
    expect(areasEqualWithinTolerance(areaOfP(a), originalMp)).toBe(true);
  });
});

// ===========================================================================
// 基準 4: 地理的分離時の複数領土リング表現 (FR-37 / 教訓5.1)
// ===========================================================================

describe('基準4 地理的分離 → 1直轄領の複数領土リング (飛び地)', () => {
  it('差分が2片に割れても1つの直轄領末端地物の複数領土リングになる', () => {
    // P: 0..10。中央の子 C: 3..7。差分 = 左 0..3 と 右 7..10 の2片。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, '元', COLOR);
    const child = rectLeaf('C', { lon0: 3, lat0: 0, lon1: 7, lat1: 10 }, '中', COLOR2);
    const a = affiliate([parent.leaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    // 別々の地物ではなく1つの直轄領（2 つ以上なら affiliate が落とす）。
    const dd = a.directDomain;
    if (dd === undefined) throw new Error('直轄領が無い');
    const territories = dd.shape.rings.filter((rg) => rg.kind === RING_KIND.Territory);
    expect(territories.length).toBe(2); // 飛び地 = 2 領土リング。
  });
});

// ===========================================================================
// 基準 5: 直轄領の既定名称とダイアログ上書き (FR-37)
// ===========================================================================

describe('基準5 直轄領の既定名称・上書き (FR-37)', () => {
  function romaAndProvince() {
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'ローマ', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, '州', COLOR2);
    return { features: [parent.leaf, child.leaf], vertices: storeOf(parent.vertices, child.vertices) };
  }

  it('上書きなしなら「<元名> 直轄領」', () => {
    const { features, vertices } = romaAndProvince();
    const a = affiliate(features, vertices, ['C']);
    expect(a.directDomain?.attributes.name).toBe('ローマ 直轄領');
    expect(a.proposal.directDomainNameOverride).toBeUndefined();
  });

  it('上書き値があればそれを採る', () => {
    const { features, vertices } = romaAndProvince();
    const a = affiliate(features, vertices, ['C'], { directDomainNameOverride: 'イタリア本土' });
    expect(a.directDomain?.attributes.name).toBe('イタリア本土');
  });

  it('既定名称の生成規約は単一実装で元名に連動する', () => {
    expect(defaultDirectDomainName('A')).toBe('A 直轄領');
    expect(defaultDirectDomainName('別')).toBe('別 直轄領');
    expect(directDomainName('A', undefined)).toBe('A 直轄領');
    expect(directDomainName('A', '')).toBe('A 直轄領'); // 空文字は上書きとみなさない。
    expect(directDomainName('A', '上書き')).toBe('上書き');
  });
});

// ===========================================================================
// 基準 6: 集約地物の全下位領域喪失による自動消滅 (FR-35 / FR-41)
// ===========================================================================

describe('基準6 全下位領域喪失による自動消滅 (FR-35/FR-41, 教訓5.6)', () => {
  const aggregateOf = (id: string, childIds: readonly string[]): AggregateFeature =>
    createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 0, 100), COLOR, childIds.map(asFeatureId));

  it('ただ 1 つの下位領域を P に取られた集約地物は、記録に残り、その年に存在しない', () => {
    // 集約地物 G のただ 1 つの下位領域 C を、末端地物 P の下へ移す。P は集約地物になり、G は下位領域が居なくなる。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, 'C', COLOR2, 'G');
    const a = affiliate(
      [parent.leaf, child.leaf, aggregateOf('G', ['C'])],
      storeOf(parent.vertices, child.vertices),
      ['C'],
    );
    expect(absentAggregates(a.proposal.nextFeatures).map((f) => f.id)).toEqual([asFeatureId('G')]);
    const g = feat(a.proposal.nextFeatures, 'G');
    expect(g.kind === FEATURE_KIND.Aggregate ? g.childIds : undefined).toEqual([]);
    expect(feat(a.proposal.nextFeatures, 'P').kind).toBe(FEATURE_KIND.Aggregate);
    expect(a.directDomain).toBeDefined();
  });

  it('下位領域が1個でも残る集約は消滅しない (過剰消滅防止)', () => {
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'C', COLOR2, 'G2');
    // C を取られても、G2 には K が残る。
    const k = rectLeaf('K', { lon0: 20, lat0: 0, lon1: 30, lat1: 10 }, 'K', COLOR2, 'G2');
    const a = affiliate(
      [parent.leaf, child.leaf, aggregateOf('G2', ['C', 'K']), k.leaf],
      storeOf(parent.vertices, child.vertices, k.vertices),
      ['C'],
    );
    expect(absentAggregates(a.proposal.nextFeatures)).toEqual([]);
    const g2 = feat(a.proposal.nextFeatures, 'G2');
    expect(g2.kind === FEATURE_KIND.Aggregate ? g2.childIds : undefined).toEqual([asFeatureId('K')]);
  });
});

// ===========================================================================
// 基準 8: 不可分性と構造化結果 (FR-94 / 教訓5.11 / 5.20)
// ===========================================================================

describe('基準8 不可分性・構造化結果・再do の ID 一致', () => {
  function input() {
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, 'C', COLOR2);
    return { features: [parent.leaf, child.leaf] as Feature[], vertices: storeOf(parent.vertices, child.vertices) };
  }

  it('集約地物への切り替えと直轄領の生成が 1 つの編集案で返り、作った地物に直轄領の ID が含まれる', () => {
    const { features, vertices } = input();
    const a = affiliate(features, vertices, ['C']);
    expect(a.directDomain).toBeDefined();
    // 直轄領が実際に状態へ含まれる (部分確定でない)。
    expect(a.proposal.createdIds).toEqual([a.directDomain!.id]);
    expect(feat(a.proposal.nextFeatures, 'P').kind).toBe(FEATURE_KIND.Aggregate);
    expect(directChildIds(buildForest(a.proposal.nextFeatures), P)).toEqual([asFeatureId('C'), a.directDomain!.id]);
  });

  it('同一入力 (同一 idState/now) で再実行すると直轄領 ID が初回と一致する (採番し直さない)', () => {
    const first = input();
    const second = input();
    const a = affiliate(first.features, first.vertices, ['C']);
    const b = affiliate(second.features, second.vertices, ['C']);
    expect(a.directDomain).toBeDefined();
    expect(b.directDomain?.id).toBe(a.directDomain?.id);
  });
});

// ===========================================================================
// 下位領域が上位領域の外にはみ出す形（B193。所有者の裁定で受け入れた動き）
// ===========================================================================

describe('下位領域が P の外にはみ出しても断らない（P の土地が広がる）', () => {
  it('P を覆い尽くしてはみ出す下位領域: 直轄領は無く、P の形は下位領域の形になる', () => {
    // P: 0..10、C: 0..15。P − C は空。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 15, lat1: 10 }, 'C', COLOR2);
    const a = affiliate([parent.leaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    expect(a.directDomain).toBeUndefined();
    expect(areasEqualWithinTolerance(areaOfP(a), boxArea({ lon0: 0, lat0: 0, lon1: 15, lat1: 10 }))).toBe(true);
  });

  it('P の一部に重なってはみ出す下位領域: 直轄領は P の中の残りだけで、P の形は元の形と下位領域の和になる', () => {
    // P: 0..10、C: 5..15。直轄領 = 0..5。P の形 = 0..15。
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 5, lat0: 0, lon1: 15, lat1: 10 }, 'C', COLOR2);
    const a = affiliate([parent.leaf, child.leaf], storeOf(parent.vertices, child.vertices), ['C']);
    const dd = a.directDomain;
    if (dd === undefined) throw new Error('直轄領が無い');
    expect(
      areasEqualWithinTolerance(
        resolveLeafShape(dd.shape, a.vertices)!,
        boxArea({ lon0: 0, lat0: 0, lon1: 5, lat1: 10 }),
      ),
    ).toBe(true);
    expect(areasEqualWithinTolerance(areaOfP(a), boxArea({ lon0: 0, lat0: 0, lon1: 15, lat1: 10 }))).toBe(true);
  });
});

// ===========================================================================
// 世界端ラップ (技術方針 R3)
// ===========================================================================

describe('世界端ラップ整合 (R3)', () => {
  it('経度 ±180 をまたぐ元形状でも差分・直轄領が分断・片落としを起こさない', () => {
    // P: 経度 170..190（= 170..-170）を 1 本の輪で持つ末端地物。C: 経度 170..180 の西半分で、東の辺が
    // ちょうど継ぎ目に乗る。直轄領は継ぎ目の東側 180..190（= -180..-170）。
    const ringLeaf = (id: string, lons: readonly [number, number], color: ColorInfo) => {
      const vs = [
        createCoordinate(lons[0], 0),
        createCoordinate(lons[1], 0),
        createCoordinate(lons[1], 10),
        createCoordinate(lons[0], 10),
      ].map((c) => createVertex(vid(), c));
      const ring = createTerritoryRing(asRingId(`r-${id}`), vs.map((v) => v.id));
      const leaf = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 100), color, createShape([ring]));
      return { leaf, vertices: vs };
    };
    const parent = ringLeaf('P', [170, -170], COLOR);
    const child = ringLeaf('C', [170, 180], COLOR2);
    const vertices = storeOf(parent.vertices, child.vertices);
    const originalMp = resolveLeafShape(parent.leaf.shape, vertices)!;

    // 継ぎ目をまたぐ正当な形は断られず、直轄領ができる。
    const a = affiliate([parent.leaf, child.leaf], vertices, ['C']);
    const dd = a.directDomain;
    if (dd === undefined) throw new Error('直轄領が無い');
    expect(dd.shape.rings.filter((rg) => rg.kind === RING_KIND.Territory)).toHaveLength(1);
    expect(
      areasEqualWithinTolerance(
        resolveLeafShape(dd.shape, a.vertices)!,
        boxArea({ lon0: -180, lat0: 0, lon1: -170, lat1: 10 }),
      ),
    ).toBe(true);

    // 下位領域と直轄領の和 = 元の P の形（継ぎ目で別の片に分かれていても、周を揃えて比べる）。
    expect(areasEqualWithinTolerance(areaOfP(a), originalMp)).toBe(true);
    expect(validateHierarchy(a.proposal.nextFeatures, { vertexStore: a.vertices }).ok).toBe(true);
  });
});

// ===========================================================================
// 基準 10: 純粋性・種別ラベル非関与
// ===========================================================================

describe('基準10 純粋性・種別ラベル非関与', () => {
  it('入力状態を破壊的に変更しない', () => {
    const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
    const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, 'C', COLOR2);
    const features: Feature[] = [parent.leaf, child.leaf];
    const snapshot = JSON.stringify(features);
    const vertices = storeOf(parent.vertices, child.vertices);
    const vSnapshot = [...vertices.byId.keys()].length;
    const a = affiliate(features, vertices, ['C']);
    expect(a.proposal.newVertices.length).toBeGreaterThan(0); // 直轄領の新しい頂点は編集案が運ぶ。
    expect(JSON.stringify(features)).toBe(snapshot); // 入力配列・地物は不変。
    expect([...vertices.byId.keys()].length).toBe(vSnapshot); // 入力ストア不変。
    // P は依然として末端地物 (元の状態が残る)。
    expect(feat(features, 'P').kind).toBe(FEATURE_KIND.Leaf);
  });

  it('種別ラベルを変えても遷移・直轄領生成の構造結果は変わらない (FR-40)', () => {
    const run = (label?: string) => {
      const parent = rectLeaf('P', { lon0: 0, lat0: 0, lon1: 10, lat1: 10 }, 'P', COLOR);
      const labeled: LeafFeature = label !== undefined ? { ...parent.leaf, kindLabel: label } : parent.leaf;
      const child = rectLeaf('C', { lon0: 0, lat0: 0, lon1: 5, lat1: 10 }, 'C', COLOR2);
      return affiliate([labeled, child.leaf], storeOf(parent.vertices, child.vertices), ['C']).proposal;
    };
    const a = run(undefined);
    const b = run('王国');
    // 構造化結果 (作った ID・変わって残った ID) が一致する。
    expect(a.createdIds).toHaveLength(1);
    expect(a.createdIds).toEqual(b.createdIds);
    expect(a.survivedTouchedIds).toEqual(b.survivedTouchedIds);
  });
});
