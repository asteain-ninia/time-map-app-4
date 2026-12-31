// 追加した地物の編集案を組み立てる。形・属性・色・上位領域・頂点を、1 つの歴史の錨の値にまとめる。
// 歴史の錨の始まりは、画面で見ている時点をそのまま使う。

import { ADD_TOOL_KIND } from './session';
import { pointLineColorOf } from '../attributes';
import {
  createEditProposal,
  type EditProposal,
} from '../consistency/types';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  newFeatureOptional,
  type Feature,
  type NewFeatureProperties,
} from '../feature';
import { storedCoordinate } from '../geo/seam';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring, type Shape } from '../ring';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { WorldCoordinate } from '../coordinate';

import {
  PARENT_SELECTION_KIND,
  type ParentSelection,
} from './session';
import { draftCoordinates, type DraftHole, type ShapeDraft } from './shape-draft';

/**
 * 追加した地物の、最初の歴史の錨の中身。`vertices` は、地物が使う頂点の全部（共有する頂点も
 * 含む）。
 */
export interface AddSnapshot {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
  /**
   * 既存の頂点へ吸着した頂点の id と、その頂点を持っていた地物の id。共有した数を画面に出すのに
   * 使う。
   */
  readonly sharedCandidateIds: ReadonlyMap<VertexId, FeatureId>;
  /** 面の端をつないで一周の輪郭に書き直したか。確定した後に知らせる。 */
  readonly endsJoined?: true;
  /** 両極を結ぶ広い側の輪をつないだ。確定後の知らせで区別する。 */
  readonly poleSpanJoined?: true;
  /** 上位領域の土地だけに切り取ったことを確定後に知らせる。 */
  readonly cropped?: true;
}

export type AddProposal = EditProposal<AddSnapshot>;

/** 新しい id を付ける関数。 */
export interface AddIdPorts {
  readonly nextFeatureId: () => FeatureId;
  readonly nextVertexId: () => VertexId;
}

/**
 * 上位領域の選択から `parentId` を決める。最上位と未選択は、どちらも `parentId`無し
 * （最上位）になる。
 */
export function resolveParentId(parent: ParentSelection): FeatureId | undefined {
  return parent.kind === PARENT_SELECTION_KIND.Parent ? parent.parentId : undefined;
}

interface BuiltGeometry {
  readonly vertices: Vertex[];
  readonly vertexIds: VertexId[];
  readonly sharedCandidateIds: Map<VertexId, FeatureId>;
}

/**
 * 置いた 1 点が使う頂点（id と座標）。地物の追加と、穴・飛び地の
 * 追加（`ring-edit/commands.ts`）で使う。
 *
 * - 既存の頂点へ吸着した点は、その id を使う。2 つの地物が同じ id を使うことが、
 *   頂点を共有するということである。座標も、吸着先に保存されているものをそのまま使う。同じ
 *   id で座標が違うと、読み込みの検査で誤りになる
 * - 吸着していない点は、新しい id を付け、保存の形の経度に直す。輪は隣り合う頂点を
 *   短いほうでつなぐので、経度の周が違う頂点が混ざっても形は変わらない
 */
export function vertexOfPlacement(
  coordinate: WorldCoordinate,
  sharedVertexId: VertexId | null | undefined,
  sharedVertexCoordinate: WorldCoordinate | null | undefined,
  nextVertexId: () => VertexId,
): Vertex {
  const id = sharedVertexId != null ? sharedVertexId : nextVertexId();
  return createVertex(id, sharedVertexCoordinate ?? storedCoordinate(coordinate));
}

function buildGeometry(draft: ShapeDraft, ids: AddIdPorts): BuiltGeometry {
  const coords = draftCoordinates(draft);
  const vertices: Vertex[] = [];
  const vertexIds: VertexId[] = [];
  const sharedCandidateIds = new Map<VertexId, FeatureId>();
  draft.vertices.forEach((placed, index) => {
    const coordinate = coords[index];
    // ここには来ない。型を満たすために書く。
    if (coordinate === undefined) return;
    const shared = placed.sharedCandidateId;
    // 吸着した頂点は既存の id と体を使い回す（＝共有になる）。していなければ採番する。
    const vertex = vertexOfPlacement(coordinate, placed.sharedVertexId, placed.sharedVertexCoordinate, ids.nextVertexId);
    vertices.push(vertex);
    vertexIds.push(vertex.id);
    if (shared != null) {
      sharedCandidateIds.set(vertex.id, shared);
    }
  });
  return { vertices, vertexIds, sharedCandidateIds };
}

function shapeOfFace(
  vertexIds: readonly VertexId[],
  nextRingId: () => RingId,
  circlingSide: PoleSide | undefined,
  holes: readonly DraftHole[],
): Shape {
  const outerId = nextRingId();
  let from = vertexIds.length - holes.reduce((sum, { vertexCount }) => sum + vertexCount, 0);
  const rings: Ring[] = [createTerritoryRing(outerId, vertexIds.slice(0, from), undefined, circlingSide)];
  for (const hole of holes) {
    rings.push(createHoleRing(nextRingId(), vertexIds.slice(from, from + hole.vertexCount), outerId, hole.circlingSide));
    from += hole.vertexCount;
  }
  return createShape(rings);
}

/**
 * 左右の端がつながって一周の輪郭に書き直された面の、記録される形と頂点。書き直していなければ
 * undefined。保存の前に上位領域の既定値を決めるため、土地を測るのに使う。id は仮のもの。
 */
export function joinedFaceShape(draft: ShapeDraft): { readonly shape: Shape; readonly vertices: VertexStore } | undefined {
  if (draft.kind !== ADD_TOOL_KIND.Face || draft.joinedHoles === undefined) return undefined;
  let n = 0;
  const { vertices, vertexIds } = buildGeometry(draft, {
    nextFeatureId: () => asFeatureId('drawn'),
    nextVertexId: () => asVertexId(`drawn-v${String((n += 1))}`),
  });
  const shape = shapeOfFace(vertexIds, () => asRingId(`drawn-r${String((n += 1))}`), draft.circlingSide, draft.joinedHoles);
  return { shape, vertices: createVertexStore(vertices) };
}

export interface AssembleProposalInput {
  readonly draft: ShapeDraft;
  readonly properties: NewFeatureProperties;
  readonly parent: ParentSelection;
  /** 画面で見ている歴上点。歴史の錨の始まりになる。 */
  readonly currentTime: TimePoint;
  readonly ids: AddIdPorts;
  /** 新しい輪の id を付ける関数。面を追加するときだけ要る。 */
  readonly nextRingId?: () => RingId;
}

/**
 * 追加の編集案を組み立てる。結果の `featureId` は新しい地物の id で、確定の後にその地物を選び
 * 直すのに使う。面なのに `nextRingId` が無ければ例外を投げる。
 */
export function assembleAddProposal(input: AssembleProposalInput): AddProposal {
  const { draft, properties, parent, currentTime, ids } = input;
  const geometry = buildGeometry(draft, ids);
  const featureId = ids.nextFeatureId();

  const feature = buildFeature(
    draft,
    featureId,
    properties,
    geometry.vertexIds,
    parent,
    input.nextRingId,
  );

  const snapshot: AddSnapshot = {
    feature,
    vertices: geometry.vertices,
    sharedCandidateIds: geometry.sharedCandidateIds,
    ...(draft.kind === ADD_TOOL_KIND.Face && draft.joinedHoles !== undefined ? { endsJoined: true } : {}),
    ...(draft.kind === ADD_TOOL_KIND.Face && draft.poleSpanJoined ? { poleSpanJoined: true } : {}),
  };
  return createEditProposal(featureId, currentTime, snapshot);
}

function buildFeature(
  draft: ShapeDraft,
  featureId: FeatureId,
  properties: NewFeatureProperties,
  vertexIds: readonly VertexId[],
  parent: ParentSelection,
  nextRingId: (() => RingId) | undefined,
): Feature {
  // 上位領域を持つのは面情報だけ。
  const pointLineOptional = newFeatureOptional(undefined, properties.kindLabel);
  const pointLineColor = pointLineColorOf(properties.color);
  switch (draft.kind) {
    case ADD_TOOL_KIND.Point: {
      const vid = vertexIds[0];
      if (vid === undefined) {
        throw new Error('U23: point proposal has no vertex (internal inconsistency)');
      }
      return createPointFeature(featureId, properties.attributes, pointLineColor, vid, pointLineOptional);
    }
    case ADD_TOOL_KIND.Line:
      return createLineFeature(
        featureId,
        properties.attributes,
        pointLineColor,
        vertexIds,
        pointLineOptional,
      );
    case ADD_TOOL_KIND.Face: {
      if (nextRingId === undefined) {
        throw new Error('U23: face proposal requires a ring-id port (internal inconsistency)');
      }
      const shape = shapeOfFace(vertexIds, nextRingId, draft.circlingSide, draft.joinedHoles ?? []);
      return createLeafFeature(
        featureId,
        properties.attributes,
        properties.color,
        shape,
        newFeatureOptional(resolveParentId(parent), properties.kindLabel),
      );
    }
  }
}
