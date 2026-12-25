// U22 選択処理。層をまたぐ契約型（教訓 5.33、5.34）。
//
// これらの型は、ドメイン層の選択処理と依存先との API を定める。
//
// - U24（編集ツール基盤）: ポインター操作で生じた当たり判定の結果（地物・頂点・空白のいずれに
//   当たったか）と、選択処理が同時移動のために返す頂点移動の仕様。
//   選択処理は当たり判定や座標の更新自体を再実装せず、当たり判定の結果を選択状態へ写し、
//   「選択セット × 1 つの移動ベクトル」という移動の意図を組み立てる（仕様書のスコープ
//   「やらないこと」、教訓 5.30）。
// - U20（モード管理）: 選択処理が動作する編集モード。選択処理は編集中のみ動作し、
//   モードが切り替わるとリセットされる（リデューサーのリセット経路で消費する）。
// - 所有者の参照: 表示中の地物データから「この頂点を所有する地物」を解決する単一の真実源。
//   選択処理自身はデータ全体を走査しない（教訓 5.3、5.4）。
//   代わりに注入されたこのポートを呼び出し、呼び出し側は U24・U03 の地物ストアでこれを実装する。
//
// これらの型はすべてドメイン層のブランド付き ID で表現する（教訓 5.19）。
// 層をまたいだ ID の取り違えをコンパイルエラーとして検出できる。
// 双方のテストがこの型を使うことで、偶然の構造一致に依存しないようにする。

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId, RingId, VertexId } from '../ids';

// --- 当たり判定の結果（U24 が生成し、ここで消費する） -----------------------

export const HIT_KIND = {
  /** ポインターが地物の本体に当たった状態。その地物をアクティブ地物として選択する（FR-79）。 */
  FeatureBody: 'featureBody',
  /** ポインターが頂点ハンドルに当たった状態。頂点選択セットの操作に使う（FR-80）。 */
  Vertex: 'vertex',
  /**
   * ポインターがアクティブ地物のエッジ中点ハンドルに当たった状態。
   * 新しい頂点を追加する操作を開始する（FR-87）。頂点や本体への当たりとは異なり、
   * 選択セットは変更しない。ハンドルをドラッグまたはクリックしたときに U24 が新しい頂点を挿入する
   * エッジを指定するだけである（edit-session-adapter から `EDIT_TOOL.EdgeAdd` へ渡される）。
   */
  Edge: 'edge',
  /** ポインターが選択可能なものに当たらなかった状態。空白であり、選択を解除する。 */
  Empty: 'empty',
} as const;

/**
 * ポインターの当たり判定の結果（FR-79、FR-80）。判別可能な共用体として定義し、
 * 地物本体と頂点の当たりを取り違えないようにする。また「何にも当たらない」ことを `null` ではなく
 * 明示的な値で表す（教訓 5.18: 空であることを有効な値として扱う）。
 *
 * 教訓 5.9: 地物本体と頂点が重なる位置は、選択処理に届く前に U24 が 1 つの当たり判定の結果へ
 * 解決する。優先順位は当たり判定の時点で 1 度だけ決定し、選択リデューサーでは再判定しない。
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

/**
 * エッジ中点の当たり判定の結果（FR-87）。アクティブ地物の `startVertexId` から `endVertexId` までの
 * エッジを表す。末端地物の場合は `ringId` でリングを指定する。
 * U24 はこれを {@link EDIT_TOOL.EdgeAdd} のドラッグへ変換し、そのエッジ上に新しい頂点を挿入する。
 * `ringId` が未定義の場合（線情報のエッジ）はプロパティ自体を省き、ブランド付きの省略可能
 * フィールドの型を厳密に保つ。
 */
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

// --- 所有者の参照（コンテキスト分析の単一の真実源） -------------------------

/**
 * 現在表示中の地物データから、頂点を所有する地物を解決する（単一の真実源、教訓 5.3）。
 * 所有者を解決できない場合（参照先のない頂点や不明な頂点）は `null` を返す。
 * この `null` が「unknown」コンテキスト分類の根拠となる（受け入れ基準 5）。
 * 呼び出し側は U03・U24 の地物ストアでこれを実装し、選択処理自身は地物を走査しない。
 */
export interface VertexOwnerLookup {
  ownerOf(vertexId: VertexId): FeatureId | null;
}

/** 通常の `Map` から所有者の参照を作成する。テストや薄いアダプターで使用する。 */
export function ownerLookupFromMap(
  owners: ReadonlyMap<VertexId, FeatureId>,
): VertexOwnerLookup {
  return {
    ownerOf: (vertexId) => owners.get(vertexId) ?? null,
  };
}

// --- 移動ベクトル -----------------------------------------------------------

/**
 * 世界座標の移動ベクトル（Δlon、Δlat）。選択リデューサーはクリックとドラッグを区別するために使い、
 * U24 の移動操作（`domain/editing/move.ts`）は移動対象の全頂点を同じベクトルだけ動かす（FR-80、
 * FR-94）。
 */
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
