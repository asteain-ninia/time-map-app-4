// 選択処理と、当たり判定・編集ツールとの間の型。選択処理は当たり判定を行わず、受け取った結果を
// 選択に反映する。

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId, RingId, VertexId } from '../ids';

export const HIT_KIND = {
  /** 地物の本体。その地物をアクティブ地物にする。 */
  FeatureBody: 'featureBody',
  /** ポインターが頂点ハンドルに当たった状態。頂点選択セットの操作に使う。 */
  Vertex: 'vertex',
  /** アクティブ地物の辺の中点ハンドル。頂点の追加を始める。選択は変えない。 */
  Edge: 'edge',
  /** ポインターが選択可能なものに当たらなかった状態。空白であり、選択を解除する。 */
  Empty: 'empty',
} as const;

/**
 * 押した所の当たり判定の結果。地物と頂点が重なる位置は、当たり判定がどちらか1 つに決めてから
 * 渡す。
 */
export type HitResult =
  | { readonly kind: typeof HIT_KIND.FeatureBody; readonly featureId: FeatureId }
  | {
      readonly kind: typeof HIT_KIND.Vertex;
      readonly featureId: FeatureId;
      readonly vertexId: VertexId;
    }
  | {
      readonly kind: typeof HIT_KIND.Edge;
      readonly featureId: FeatureId;
      /** エッジが属するリング（末端地物の場合のみ）。線情報のエッジでは省略される。 */
      readonly ringId?: RingId;
      /** 新しい頂点を間に挿入するエッジの両端の頂点 ID。 */
      readonly startVertexId: VertexId;
      readonly endVertexId: VertexId;
    }
  | { readonly kind: typeof HIT_KIND.Empty };

export function featureBodyHit(featureId: FeatureId): HitResult {
  return { kind: HIT_KIND.FeatureBody, featureId };
}

export function vertexHit(featureId: FeatureId, vertexId: VertexId): HitResult {
  return { kind: HIT_KIND.Vertex, featureId, vertexId };
}

/** 辺の中点の当たり。末端地物なら `ringId` で輪を指す。線情報の辺では `ringId` を省く。 */
export function edgeHit(
  featureId: FeatureId,
  startVertexId: VertexId,
  endVertexId: VertexId,
  ringId?: RingId,
): HitResult {
  return ringId === undefined
    ? { kind: HIT_KIND.Edge, featureId, startVertexId, endVertexId }
    : { kind: HIT_KIND.Edge, featureId, ringId, startVertexId, endVertexId };
}

export const EMPTY_HIT: HitResult = { kind: HIT_KIND.Empty };

/** 頂点を持つ地物を引くインタフェース。引けなければ `null` を返し、選択の分類は「不明」になる。 */
export interface VertexOwnerLookup {
  ownerOf(vertexId: VertexId): FeatureId | null;
  /** 共有頂点も含め、全頂点を持つ地物がちょうど1件なら返す。無いか複数なら null。 */
  uniqueCommonOwnerOf?(vertexIds: ReadonlySet<VertexId>): FeatureId | null;
}

/** 通常の `Map` から所有者の参照を作成する。テストや薄いアダプターで使用する。 */
export function ownerLookupFromMap(
  owners: ReadonlyMap<VertexId, FeatureId>,
): VertexOwnerLookup {
  return {
    ownerOf: (vertexId) => owners.get(vertexId) ?? null,
  };
}

/** 移動量（経度と緯度の差）。クリックとドラッグの区別と、選択中の頂点をまとめて動かすときの移動量に使う。 */
export interface VertexMoveDelta {
  readonly dLon: number;
  readonly dLat: number;
}

/** ドラッグ開始座標から現在座標までの差分（Δ）。 */
export function deltaBetween(
  from: WorldCoordinate,
  to: WorldCoordinate,
): VertexMoveDelta {
  return { dLon: to.lon - from.lon, dLat: to.lat - from.lat };
}

/** 移動ベクトルが完全にゼロベクトル（移動なし）であるときに真を返す。 */
export function isZeroDelta(delta: VertexMoveDelta): boolean {
  return delta.dLon === 0 && delta.dLat === 0;
}
