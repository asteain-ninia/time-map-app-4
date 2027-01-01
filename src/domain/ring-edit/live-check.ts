// 描いている途中の穴・飛び地が、FR-25 の制約（穴は親の中に収まる・同じ親を持つ輪どうしは
// 交わらない・飛び地はほかの外周と重ならない）に反しているかを調べる。
//
// 閉じた形の答えは、確定と同じ {@link addDraftedRing} で出す。確定できる点数の形では、
// 確定が断る形にだけ知らせが出る。
//
// どの線が反しているかは、置いた線を 1 本ずつ、つぶれた輪として {@link validateGeometry} に渡して
// 調べる。線が親の外かほかの輪の中を通るなら、この後どう点を置いても制約に反する。まだ閉じられない
// 1〜2 点の間は、これが言えるときだけ知らせる。閉じる線だけが反している形は、点を足せば直せるので、
// 区別して返す。
//
// 極に置いた点につながる線は、ほかの点の並びで通り道が変わるので、線ごとには調べない。

import type { WorldCoordinate } from '../coordinate';
import type { LeafFeature } from '../feature';
import { hasLongEdge, placedShortWay } from '../geo/long-edge';
import { asRingId, asVertexId, type RingId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring } from '../ring';
import { validateGeometry, type RingViolationKind } from '../ring-hierarchy';
import { createVertex, setVertices, type Vertex, type VertexStore } from '../vertex';
import { isPole } from '../world-ring/pole-corner';
import { RING_ADD_MODE } from './auto-mode';
import { addRing, RING_COMMAND_STATUS, RING_REJECT, ringParentAt, type RingCommandResult, type RingIdPorts } from './commands';
import { canConfirm, drawnRing, readRingCircling, type RingAddDraft } from './draft';

/** 下書きのとおりに穴・飛び地を足した形。確定と、描いている途中の検証が使う。 */
export function addDraftedRing(
  feature: LeafFeature,
  draft: RingAddDraft,
  store: VertexStore,
  ids: RingIdPorts,
): RingCommandResult {
  if (draft.mode === null) return { status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.TooFewVertices };
  const circling = readRingCircling(draft);
  const drawn = drawnRing(draft);
  const { vertices, shares } = circling ?? { vertices: drawn.map((p) => p.coordinate), shares: drawn.map((p) => p.share) };
  return addRing(feature, draft.mode, vertices, store, ids, shares, circling?.ring.poleSide);
}

/** 描いている輪の線 1 本。経度は続いている（短いほうでつなぐ）。 */
export type DraftEdge = readonly [WorldCoordinate, WorldCoordinate];

export interface RingDraftBreak {
  /** 反している制約。新しい違反を特定できない場合は null。 */
  readonly kind: RingViolationKind | null;
  /** 置いた線は反しておらず、最後の点と最初の点をつないで閉じると反する。 */
  readonly closingOnly: boolean;
  /** 反している線。 */
  readonly edges: readonly DraftEdge[];
}

/** 保存しない id の頭。{@link validateGeometry} と試しの確定の中だけで使う。 */
const TRIAL_ID = 'ring-live-check';

/** 読み込んだファイルの id は何でもありうるので、`feature` と `store` にある id は飛ばす。 */
function trialIds(feature: LeafFeature, store: VertexStore): RingIdPorts {
  let n = 0;
  const next = (): string => `${TRIAL_ID}-${String((n += 1))}`;
  return {
    nextRingId: () => {
      let id = asRingId(next());
      while (feature.shape.rings.some((ring) => ring.id === id)) id = asRingId(next());
      return id;
    },
    nextVertexId: () => {
      let id = asVertexId(next());
      while (store.byId.has(id)) id = asVertexId(next());
      return id;
    },
  };
}

/**
 * 描いている途中の輪が FR-25 の制約に反しているなら、その内容。反していないか、
 * まだ決まらなければ null。
 */
export function ringDraftBreak(feature: LeafFeature, draft: RingAddDraft, store: VertexStore): RingDraftBreak | null {
  if (draft.mode === null || draft.vertices.length === 0) return null;
  const closed = canConfirm(draft) ? addDraftedRing(feature, draft, store, trialIds(feature, store)) : null;
  if (closed?.status === RING_COMMAND_STATUS.Ok) return null;
  const closedBreaks = closed?.reason === RING_REJECT.HierarchyInvalid;

  const circling = readRingCircling(draft);
  const points = circling?.vertices ?? drawnRing(draft).map((p) => p.coordinate);
  const placed = points.slice(1).map((to, i): DraftEdge => [points[i]!, to]);
  const last = points.at(-1)!;
  const closing: readonly DraftEdge[] = closedBreaks && points.length > 2 ? [[last, placedShortWay(last, points[0]!)]] : [];
  const paths: readonly TrialPath[] = [
    ...[...placed, ...closing].map((edge) => ({ points: judgeable(edge) ? asFlatRing(edge) : [] })),
    ...(closedBreaks ? [{ points, circlingSide: circling?.ring.poleSide }] : []),
  ];
  const kinds = violationsOf(feature, draft.mode === RING_ADD_MODE.Hole, points[0]!, store, paths);
  const settled = kinds.slice(0, placed.length).find((kind) => kind !== null);
  if (settled === undefined && !closedBreaks) return null;
  return {
    kind: settled ?? (closedBreaks ? kinds.at(-1) ?? closed.validation?.violations[0]?.kind ?? null : null),
    closingOnly: settled === undefined && circling === null,
    edges: [...placed, ...closing].filter((_, i) => kinds[i] !== null),
  };
}

/**
 * 線を行って戻るだけの輪。一周の輪と比べる計算は 3 点に満たない輪を扱えないので、終わりの点を
 * 2 度入れる。
 */
const asFlatRing = ([a, b]: DraftEdge): readonly WorldCoordinate[] => [a, b, b];

/**
 * 線だけで判定できるか。長さ 0 の線と、どちら回りか決まらない半周以上の線、極につながる線は
 * 判定しない。
 */
function judgeable([a, b]: DraftEdge): boolean {
  return !isPole(a) && !isPole(b) && !hasLongEdge([a, b], false) && (a.lon !== b.lon || a.lat !== b.lat);
}

interface TrialPath {
  /** 空なら調べない。 */
  readonly points: readonly WorldCoordinate[];
  readonly circlingSide?: PoleSide | undefined;
}

/**
 * `paths` のそれぞれを、最初の点が `first` の穴（`hole` が偽なら飛び地）として足したときの違反。
 * 無ければ null。
 */
function violationsOf(
  feature: LeafFeature,
  hole: boolean,
  first: WorldCoordinate,
  store: VertexStore,
  paths: readonly TrialPath[],
): readonly (RingViolationKind | null)[] {
  const parent = ringParentAt(feature.shape, hole ? RING_ADD_MODE.Hole : RING_ADD_MODE.Enclave, store, first);
  if (hole && parent === undefined) return paths.map(() => null);
  const ids = trialIds(feature, store);
  const vertices: Vertex[] = [];
  const rings = paths.map(({ points, circlingSide }): Ring | null => {
    if (points.length === 0) return null;
    const vertexIds = points.map((point) => {
      const id = ids.nextVertexId();
      vertices.push(createVertex(id, point));
      return id;
    });
    return hole
      ? createHoleRing(ids.nextRingId(), vertexIds, parent!.id, circlingSide)
      : createTerritoryRing(ids.nextRingId(), vertexIds, parent?.id, circlingSide);
  });
  const added = rings.filter((ring) => ring !== null);
  if (added.length === 0) return paths.map(() => null);
  const kinds = new Map<RingId | undefined, RingViolationKind>();
  const only = new Set(added.map((ring) => ring.id));
  const { violations } = validateGeometry(createShape([...feature.shape.rings, ...added]), setVertices(store, vertices), { only });
  for (const v of violations) {
    const id = only.has(v.ringId) ? v.ringId : v.relatedRingId;
    if (!kinds.has(id)) kinds.set(id, v.kind);
  }
  return rings.map((ring) => (ring === null ? null : (kinds.get(ring.id) ?? null)));
}
