// 共有頂点。1 つの頂点の id を 2 か所以上の形が参照していることを「共有」と呼ぶ。
//
// 共有の組は保存せず、いつも {@link buildReverseIndex} で頂点の参照から導く。別に持つと、形の参照と
// 食い違う。
//
// ここが扱うのは、ある年の断面の上の導出と共有解除だけである。吸着・共有頂点の連動した移動・
// 分割と合体での共有の引き継ぎは、`editing/` の確定の処理がプロジェクトの歴史の上で行う。

import { samePointAcrossSeam } from './geo/seam';
import { nextRawId, type IdGeneratorState, type TimeSource } from './id-generator';
import { asVertexId, stringTupleKey, type FeatureId, type VertexId } from './ids';
import { createVertex, getVertex, setVertex, type VertexStore } from './vertex';

/** 頂点の列を持つもの。末端地物の輪 1 つか、線情報の線。 */
export type ShapeContainer =
  | { readonly kind: 'ring'; readonly featureId: FeatureId; readonly ringId: string }
  | { readonly kind: 'line'; readonly featureId: FeatureId };

/** 頂点の参照 1 か所。 */
export interface ShapeReference {
  readonly container: ShapeContainer;
  /** 輪か線の、頂点の列での位置。 */
  readonly position: number;
}

export function containerKey(container: ShapeContainer): string {
  return container.kind === 'ring'
    ? stringTupleKey(['ring', container.featureId, container.ringId])
    : stringTupleKey(['line', container.featureId]);
}

/** ある年の断面の頂点と、それを参照する輪と線。ここの関数は渡された値を書き換えず、新しい値を返す。 */
export interface SharedVertexState {
  readonly vertices: VertexStore;
  /** キーは {@link containerKey}。 */
  readonly containers: ReadonlyMap<string, ContainerEntry>;
}

export interface ContainerEntry {
  readonly container: ShapeContainer;
  readonly vertexIds: readonly VertexId[];
}

export function createSharedVertexState(
  vertices: VertexStore,
  containers: readonly ContainerEntry[],
): SharedVertexState {
  const map = new Map<string, ContainerEntry>();
  for (const entry of containers) {
    map.set(containerKey(entry.container), entry);
  }
  return { vertices, containers: map };
}

function withContainers(
  state: SharedVertexState,
  containers: ReadonlyMap<string, ContainerEntry>,
): SharedVertexState {
  return { vertices: state.vertices, containers };
}

function withVertices(state: SharedVertexState, vertices: VertexStore): SharedVertexState {
  return { vertices, containers: state.containers };
}

/**
 * 頂点の id から、それを参照する所の全部を引く索引を作る。参照は、輪と線を渡した順、その中の
 * 位置の順に並ぶ。`onlyVertices` は集める頂点だけを絞り、参照の順は変えない。
 */
export function buildReverseIndex(
  state: SharedVertexState,
  onlyVertices?: ReadonlySet<VertexId>,
): ReadonlyMap<VertexId, readonly ShapeReference[]> {
  const index = new Map<VertexId, ShapeReference[]>();
  for (const entry of state.containers.values()) {
    for (let position = 0; position < entry.vertexIds.length; position += 1) {
      const vid = entry.vertexIds[position];
      if (vid === undefined || (onlyVertices !== undefined && !onlyVertices.has(vid))) continue;
      const ref: ShapeReference = { container: entry.container, position };
      const list = index.get(vid);
      if (list === undefined) index.set(vid, [ref]);
      else list.push(ref);
    }
  }
  return index;
}

/**
 * 頂点を参照する所の全部。`index` を省くと、呼ぶたびに全部の輪と線を走査する。同じ `state` の
 * 多くの頂点を調べるときは、{@link buildReverseIndex} の結果を 1 回だけ作って渡す。別の `state` から
 * 作った索引を渡してはいけない。
 */
export function referencesOf(
  state: SharedVertexState,
  vertexId: VertexId,
  index?: ReadonlyMap<VertexId, readonly ShapeReference[]>,
): readonly ShapeReference[] {
  return (index ?? buildReverseIndex(state)).get(vertexId) ?? [];
}

/** 同じ id または経度の継ぎ目と量子化を考慮して同じ点なら、辺の長さは 0。 */
export function isZeroLengthVertexEdge(store: VertexStore, a: VertexId, b: VertexId): boolean {
  if (a === b) return true;
  const va = getVertex(store, a);
  const vb = getVertex(store, b);
  return va !== undefined && vb !== undefined && samePointAcrossSeam(va.coordinate, vb.coordinate);
}

export const SHARED_VERTEX_OUTCOME = {
  Applied: 'applied',
  Rejected: 'rejected',
} as const;

export const REJECT_REASON = {
  /** 指定の頂点か、それを参照する所が無い。 */
  NotFound: 'not-found',
} as const;

export type RejectReasonKind = (typeof REJECT_REASON)[keyof typeof REJECT_REASON];

/** 操作で変わった頂点と地物。 */
export interface SharedVertexChange {
  readonly touchedVertexIds: ReadonlySet<VertexId>;
  readonly touchedFeatureIds: ReadonlySet<FeatureId>;
  readonly createdVertexIds: ReadonlySet<VertexId>;
  readonly deletedVertexIds: ReadonlySet<VertexId>;
}

export type SharedVertexResult =
  | {
      readonly status: typeof SHARED_VERTEX_OUTCOME.Applied;
      readonly state: SharedVertexState;
      readonly change: SharedVertexChange;
    }
  | {
      readonly status: typeof SHARED_VERTEX_OUTCOME.Rejected;
      readonly reason: RejectReasonKind;
      readonly message: string;
    };

function rejected(reason: RejectReasonKind, message: string): SharedVertexResult {
  return { status: SHARED_VERTEX_OUTCOME.Rejected, reason, message };
}

function featureIdOf(container: ShapeContainer): FeatureId {
  return container.featureId;
}

function replaceIdInContainer(
  entry: ContainerEntry,
  position: number,
  newId: VertexId,
): ContainerEntry {
  const next = entry.vertexIds.slice();
  next[position] = newId;
  return { container: entry.container, vertexIds: next };
}

export interface UnshareOptions {
  /**
   * 新しい頂点に付けない id。`state` にはその年の断面の頂点しか無いので、プロジェクトに対して使う
   * ときは、プロジェクト全体の id を渡す。渡さないと、ほかの年の id と重なることがある。
   */
  readonly reservedIds?: ReadonlySet<string>;
}

export interface UnshareResult {
  readonly result: SharedVertexResult;
  /** 新しく作った頂点の id。断られたときは無い。 */
  readonly newVertexId?: VertexId;
  /** 次の採番に渡す状態。 */
  readonly idState: IdGeneratorState;
}

/**
 * 共有頂点の参照 1 か所を、同じ座標の新しい頂点に替える（共有解除）。ほかの参照は元の頂点のまま
 * 残る。座標が同じなので、形は変わらない。
 */
export function unshareReference(
  state: SharedVertexState,
  vertexId: VertexId,
  reference: ShapeReference,
  idState: IdGeneratorState,
  now: TimeSource,
  options: UnshareOptions = {},
): UnshareResult {
  const original = getVertex(state.vertices, vertexId);
  if (original === undefined) {
    return {
      result: rejected(REJECT_REASON.NotFound, `unshare target ${vertexId} not in store`),
      idState,
    };
  }
  const key = containerKey(reference.container);
  const entry = state.containers.get(key);
  if (entry === undefined || entry.vertexIds[reference.position] !== vertexId) {
    return {
      result: rejected(
        REJECT_REASON.NotFound,
        `reference ${key}#${reference.position} does not cite ${vertexId}`,
      ),
      idState,
    };
  }

  const existing = new Set<string>();
  for (const id of state.vertices.byId.keys()) existing.add(id);
  if (options.reservedIds !== undefined) {
    for (const id of options.reservedIds) existing.add(id);
  }
  const generated = nextRawId('v', idState, now, existing);
  const newId = asVertexId(generated.value);
  const newVertex = createVertex(newId, original.coordinate);

  let next = withVertices(state, setVertex(state.vertices, newVertex));
  const containers = new Map(next.containers);
  containers.set(key, replaceIdInContainer(entry, reference.position, newId));
  next = withContainers(next, containers);

  return {
    result: {
      status: SHARED_VERTEX_OUTCOME.Applied,
      state: next,
      change: {
        touchedVertexIds: new Set([vertexId, newId]),
        touchedFeatureIds: new Set([featureIdOf(reference.container)]),
        createdVertexIds: new Set([newId]),
        deletedVertexIds: new Set(),
      },
    },
    newVertexId: newId,
    idState: generated.state,
  };
}

/**
 * 共有解除した頂点を、また吸着できるようにしてよいか。解除した直後に元の相手へ吸着し直さないよう、
 * 吸着の距離の外へ一度離れるまで抑える。2 つの距離は同じ単位で渡す。
 */
export function shouldLiftSuppression(
  movedDistance: number,
  snapDistance: number,
): boolean {
  return movedDistance > snapDistance;
}

/** 分割・合体などで頂点の id を替えるときの、古い id から新しい id への対応。 */
export type VertexRemap = ReadonlyMap<VertexId, VertexId>;
