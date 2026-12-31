// 分割の編集案を組み立てる。引き継ぎ先の片は、id・上位領域・歴史の錨をそのままに、形だけが変わる。
// ほかの片は、新しい id の末端地物になる。確定と、頂点の付け替えの適用は
// `editing/apply-carve-proposal.ts` が行う。

import { type WorldCoordinate } from '../coordinate';
import { storedCoordinate } from '../geo/index';
import {
  createLeafFeature,
  newFeatureOptional,
  type LeafFeature,
  type NewFeatureProperties,
} from '../feature';
import { createEditProposal, type EditProposal } from '../consistency/index';
import { priorRingsOf } from '../promotion/ring-identity';
import {
  buildPieceShape,
  buildRemap,
  buildWorldPieceShape,
  createCarvePool,
  groupVerticesByKey,
  type BuiltPieceShape,
} from '../piece-vertices';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, RingId, VertexId, ShapeToolIdPorts } from '../ids';
import { isAlternationValid, isWholeWorldOutline, minRingVertexCount, type Shape } from '../ring';
import { type VertexRemap } from '../shared-vertex';
import { type Vertex } from '../vertex';
import { REUSE_ALWAYS, seedFromGroups, type VertexReuseCheck, type VertexSeed } from '../vertex-reuse';
import { arrangeIslands } from './islands';
import type { EdgeCutPoint, SplitResult, SplitSide } from './split-geometry';

/** 元の地物を引き継ぐ片。画面で利用者が選ぶ。 */
export interface InheritanceChoice {
  /** 引き継ぐ片の、`SplitResult.pieces` での番号。 */
  readonly inheritIndex: number;
}

/** 番号から、引き継ぎ先の選択を作る。 */
export function createInheritanceChoiceAt(inheritIndex: number): InheritanceChoice {
  return { inheritIndex };
}

/**
 * 元の地物が使う頂点のうち、片の輪でも使い回すもの。片の輪に同じ座標が出てきたら、新しい
 * id を付けずに元の頂点を使う。
 *
 * 使い回すのは、新しい年の歴史の錨に出てこない頂点だけである（`vertex-reuse.ts`）。
 * 同じ座標に元の頂点が 2 つ以上あれば、その全部が新しい年に出てこないときだけ、先の 1 つを使う。
 * 1 つでも出てくるなら使い回さない。まとめた先が新しい年に動いていると、まとめた元を使う新しい
 * 年の記録が壊れるためである。
 */
function buildExistingSeed(
  target: LeafFeature,
  store: ReadonlyMap<VertexId, Vertex>,
  reusable: VertexReuseCheck,
): VertexSeed {
  return seedFromGroups(groupVerticesByKey(target, store), reusable);
}

/**
 * すべての輪に、必要な頂点があるか（普通の輪は 3、一周の輪は 1、世界の全部を囲む外周は 0）。分割の
 * 計算は外周だけを調べるので、穴もここで確かめる。頂点の足りない穴を通すと、どの領土にも
 * 入らないとみなされて、面積の無い領土になる。
 */
function everyRingHasMinVertices(shape: Shape): boolean {
  for (const ring of shape.rings) {
    if (ring.vertexIds.length < minRingVertexCount(ring) && !isWholeWorldOutline(ring)) return false;
  }
  return true;
}

/**
 * 元の面の辺の途中にできた、切り口の点。同じ辺を共有する隣の地物にも、確定のときに同じ頂点を
 * 入れる。隣の辺は、両端の頂点の id で探す。
 */
export interface SplitSharedEdgeCut {
  /** 切った面。 */
  readonly featureId: FeatureId;
  /** 切った辺がある輪。 */
  readonly ringId: RingId;
  /** 辺の始点の、輪の中での番号。 */
  readonly edgeStartIndex: number;
  /** 辺の両端の頂点。 */
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  /** 切り口の座標。目盛りに丸めてある。 */
  readonly cutCoordinate: WorldCoordinate;
}

/**
 * 分割の編集案。引き継ぎ先の変更・新しい地物・新しい頂点を、1 回で元に戻せる 1 つの
 * 確定としてまとめて適用する。
 */
export interface SplitEditProposal {
  /** 引き継ぎ先の地物。id は変わらない。 */
  readonly inheritorFeatureId: FeatureId;
  /** 引き継ぎ先の新しい形。 */
  readonly inheritorShape: Shape;
  /** 新しい末端地物。上位領域は、元の地物と同じ。 */
  readonly newFeatures: readonly LeafFeature[];
  /** 片が使う新しい頂点の全部。 */
  readonly vertices: readonly Vertex[];
  /** 元の頂点と、分けた後の頂点の対応。 */
  readonly vertexRemap: VertexRemap;
  /** 辺の途中の切り口。無ければ空。 */
  readonly sharedEdgeCuts: readonly SplitSharedEdgeCut[];
  /** 確定で触る地物（引き継ぎ先と新しい地物）。 */
  readonly touchedFeatureIds: readonly FeatureId[];
}

export interface AssembleSplitInput {
  /** 切る前の地物。 */
  readonly target: LeafFeature;
  /** 切る前の頂点の表。 */
  readonly store: ReadonlyMap<VertexId, Vertex>;
  readonly result: SplitResult;
  readonly choice: InheritanceChoice;
  readonly nonInherited: NewFeatureProperties;
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を使い回してよいかの判定（`createVertexReuseCheck`）。省略すると、いつも使い回す。 */
  readonly reusable?: VertexReuseCheck;
}

/**
 * 分割の編集案を組み立てる。`choice.inheritIndex` の片が元の地物を引き継ぎ、ほかの片は新しい
 * 末端地物になる。
 */
export function assembleSplitProposal(input: AssembleSplitInput): SplitEditProposal {
  const { target, store, choice, nonInherited, ids } = input;

  const pieceCount = input.result.pieces.length;
  // 範囲の外の番号は、ここで直してから使う。直さないと、先頭の片が、引き継ぎ先と新しい地物の
  // 両方になる。
  const rawIndex = choice.inheritIndex;
  const inheritIndex = rawIndex >= 0 && rawIndex < pieceCount ? rawIndex : 0;
  // 切らない島は引き継ぎ先に付くので、ここで決めた引き継ぎ先で組み直す。
  const result = arrangeIslands(input.result, inheritIndex);
  const pieces = result.pieces;
  const inheritSide = pieces[inheritIndex]!;
  const newSides = pieces.filter((_, i) => i !== inheritIndex);

  // 全部の片で 1 つの頂点の表を使い、切り口の同じ座標が同じ id になるようにする。座標の変わらない
  // 元の頂点は、そのまま使う。新しい年の歴史の錨に出てくる頂点は除く。
  const pool = createCarvePool(target, store, inheritSide.world !== undefined, result.edgeCuts, input.reusable);
  const existing = buildExistingSeed(target, store, input.reusable ?? REUSE_ALWAYS);
  const build = ({ area, world }: SplitSide, prior?: ReturnType<typeof priorRingsOf>): BuiltPieceShape => {
    if (world === undefined) return buildPieceShape(area, ids, pool, existing, prior);
    const built = buildWorldPieceShape(world, ids, pool, existing, prior);
    if (built === undefined) throw new Error('split produced a circling piece that does not read back as its land');
    return built;
  };
  const builtInherit = build(inheritSide, priorRingsOf(target.shape, store));
  const builtNews = newSides.map((side) => build(side));

  const inheritorShape = builtInherit.shape;

  // 上位領域は、記録の `parentId` をそのまま写す。その年に上位領域が存在しなくても写す。
  // 最上位として書くと、上位領域が戻る年に、片だけが外れる。
  const optional = newFeatureOptional(target.parentId, nonInherited.kindLabel);
  const newFeatures = builtNews.map((built) =>
    createLeafFeature(
      ids.nextFeatureId(),
      nonInherited.attributes,
      nonInherited.color,
      built.shape,
      optional,
    ),
  );

  const targetVertexIds = collectVertexIds(target);
  const vertexRemap = buildRemap(store, targetVertexIds, [
    builtInherit.byCoord,
    ...builtNews.map((b) => b.byCoord),
  ], pool.endRemap);

  // 領土と穴が交互になっているか。
  if (
    !isAlternationValid(inheritorShape) ||
    builtNews.some((b) => !isAlternationValid(b.shape))
  ) {
    throw new Error('split produced an invalid ring hierarchy (FR-24 alternation)');
  }

  // 穴も含めて、すべての輪の頂点の数を確かめる。
  if (
    !everyRingHasMinVertices(inheritorShape) ||
    builtNews.some((b) => !everyRingHasMinVertices(b.shape))
  ) {
    // eslint-disable-next-line no-restricted-syntax -- 内部の不変条件が破れたときの開発者向けの例外（英語。画面の文言ではない）
    throw new Error('split produced a degenerate ring (FR-44 最低3頂点)');
  }

  const sharedEdgeCuts = result.edgeCuts.map((cut) =>
    toSplitSharedEdgeCut(target.id, cut),
  );

  return {
    inheritorFeatureId: target.id,
    inheritorShape,
    newFeatures,
    vertices: pool.vertices,
    vertexRemap,
    sharedEdgeCuts,
    touchedFeatureIds: [target.id, ...newFeatures.map((f) => f.id)],
  };
}

/** 切り口を、編集案に入れる形に直す。穴あけも使う（`drill/proposal.ts`）。 */
export function toSplitSharedEdgeCut(featureId: FeatureId, cut: EdgeCutPoint): SplitSharedEdgeCut {
  return {
    featureId,
    ringId: cut.ringId,
    edgeStartIndex: cut.edgeStartIndex,
    edgeStartVertexId: cut.edgeStartVertexId,
    edgeEndVertexId: cut.edgeEndVertexId,
    // 片の頂点と同じ、保存形式の経度に直す。連続した経度のままでは、日付変更線の向こうの切り口が
    // 片の頂点と一致しない。
    cutCoordinate: storedCoordinate(cut.coordinate),
  };
}

/** 面の輪が使う頂点の id の全部。 */
function collectVertexIds(target: LeafFeature): ReadonlySet<VertexId> {
  const set = new Set<VertexId>();
  for (const ring of target.shape.rings) {
    for (const vid of ring.vertexIds) set.add(vid);
  }
  return set;
}

/** 分割の編集案を、確定の手続きに渡す形に直す。`anchorTime` は、画面で見ている歴上点。 */
export function toEditProposal(
  proposal: SplitEditProposal,
  anchorTime: TimePoint,
): EditProposal<SplitEditProposal> {
  return createEditProposal(proposal.inheritorFeatureId, anchorTime, proposal);
}
