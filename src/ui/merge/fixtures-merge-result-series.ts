// 単体の部品: 合体（結合）の結果地物の歴史を確かめる単体（`merge-result-series.test.tsx` と、その性質テスト）が使う、
// 記録の組み立て・本物の確定（移動、辺に頂点を足す、この年で終了する、所属変更、合体）・見比べる形。
// 合体は画面と同じ束ね（関門と重なりの検出）を通す。

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { editFeatureInterval } from '../../domain/affiliation/interval-edit';
import { endRunAt } from '../../domain/affiliation/series-intervals';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createAnchorEntry, effectiveEnd, resolveAt, type AnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { createEditProposal } from '../../domain/consistency/types';
import { createCoordinate } from '../../domain/coordinate';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { referencedVertexIds, withLeafShape, type Feature, type LeafFeature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts, type VertexId } from '../../domain/ids';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { buildMergeProposal, MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { collectRawIds, effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { createHoleRing, createShape, createTerritoryRing, withRingVertexIds, type PoleSide } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { createMergeVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveMergeBinding } from '../consistency-binding';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

export const calendar = getCalendar('gregorian');

/** 年だけの数か、月日つきの時点。 */
export type When = number | TimePoint;
export const timeOf = (when: When): TimePoint => (typeof when === 'number' ? timePointYear(when) : when);

/** 地物の形と、その頂点。 */
export interface Drawn {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
/** 歴史の錨 1 本 `[始まり, 形（null は中身の無い錨）, 明示の終わり]`。 */
export type Record1 = readonly [When, Drawn | null, When?];
/** 名前つきの角 `[頂点の番号, 経度, 緯度]`。同じ番号を書けば共有頂点になる。 */
export type Corner = readonly [string, number, number];

/** 角の並びから末端地物を作る（`holes` は 1 つ目の外周の穴）。 */
export function area(id: string, outers: readonly (readonly Corner[])[], holes: readonly (readonly Corner[])[] = [], name = id): Drawn {
  const base = leafTile(id, 0, 0, 1, 1).feature as LeafFeature;
  const ids = (ring: readonly Corner[]): VertexId[] => ring.map((c) => asVertexId(c[0]));
  const territories = outers.map((ring, i) => createTerritoryRing(asRingId(`r-${id}-${String(i)}`), ids(ring)));
  const holeRings = holes.map((ring, i) => createHoleRing(asRingId(`h-${id}-${String(i)}`), ids(ring), territories[0]!.id));
  const bodies = new Map([...outers, ...holes].flat().map((c) => [c[0], createVertex(asVertexId(c[0]), createCoordinate(c[1], c[2]))]));
  return {
    feature: { ...withLeafShape(base, createShape([...territories, ...holeRings])), attributes: createBasicAttributes(name, 0, 1) },
    vertices: [...bodies.values()],
  };
}

/** 外周を、`side` の極の側へ広がる、世界を一周する輪にする。 */
export function circling(drawn: Drawn, side: PoleSide): Drawn {
  const feature = drawn.feature as LeafFeature;
  const [outer, ...rest] = feature.shape.rings;
  const around = createTerritoryRing(outer!.id, outer!.vertexIds, undefined, side);
  return { ...drawn, feature: withLeafShape(feature, createShape([around, ...rest])) };
}

/** 四角 `[x, x+w] × [y, y+10]`。角の番号は座標から決まるので、隣り合う四角は角を共有する（`own` を渡すと共有しない）。 */
export function box(id: string, x: number, w = 10, y = 0, own = '', name = id): Drawn {
  const at = (lon: number, lat: number): Corner => [`${own}p${String(lon)}_${String(lat)}`, lon, lat];
  return area(id, [[at(x, y), at(x + w, y), at(x + w, y + 10), at(x, y + 10)]], [], name);
}

export function hist(id: string, records: readonly Record1[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, drawn, end], i) =>
        createAnchorEntry(
          anchorOf(`anc-${id}-${String(i)}`, drawn === null ? [] : [drawn.feature], drawn === null ? [] : drawn.vertices),
          timeOf(start),
          end === undefined ? null : timeOf(end),
        ),
      ),
    },
  };
}

export function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** `at` に効いている `id` 自身の歴史の錨と、その地物。 */
export function recordAt(root: DomainProject, id: string, when: When): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const history = root.histories.find((h) => String(h.featureId) === id);
  if (history === undefined) return undefined;
  const resolved = resolveAt(history.series, timeOf(when), calendar);
  if (resolved.kind !== 'present') return undefined;
  const feature = resolved.entry.anchor.snapshot.features.find((f) => String(f.id) === id);
  return feature === undefined ? undefined : { entry: resolved.entry, feature };
}

function mustRecord(root: DomainProject, id: string, when: When): { readonly entry: AnchorEntry; readonly feature: Feature } {
  const record = recordAt(root, id, when);
  if (record === undefined) throw new Error(`${id} がその年に居ない`);
  return record;
}

/** `id` が `(lon, lat)` で引く頂点の番号（引いていなければ undefined）。 */
export function vertexAt(root: DomainProject, id: string, when: When, lon: number, lat: number): string | undefined {
  const record = recordAt(root, id, when);
  if (record === undefined) return undefined;
  const hit = referencedVertexIds(record.feature).find((v) => {
    const c = record.entry.anchor.snapshot.vertices.byId.get(v)?.coordinate;
    return c?.lon === lon && c.lat === lat;
  });
  return hit === undefined ? undefined : String(hit);
}

function mustVertex(root: DomainProject, id: string, when: When, lon: number, lat: number): VertexId {
  const hit = vertexAt(root, id, when, lon, lat);
  if (hit === undefined) throw new Error(`${id} に角 (${String(lon)},${String(lat)}) が無い`);
  return asVertexId(hit);
}

let minted = 0;
const nextNumber = (): string => String((minted += 1));

/** 頂点の移動の確定（`[元の座標, 行き先]`。動かした角は新しい番号になる）。 */
export function move(
  root: DomainProject,
  id: string,
  when: When,
  pairs: readonly (readonly [readonly [number, number], readonly [number, number]])[],
): DomainProject {
  const { feature } = mustRecord(root, id, when);
  const renames = new Map<VertexId, VertexId>();
  const vertices = pairs.map(([[fx, fy], [tx, ty]]) => {
    const next = asVertexId(`mv${nextNumber()}`);
    renames.set(mustVertex(root, id, when, fx, fy), next);
    return createVertex(next, createCoordinate(tx, ty));
  });
  return applyEditProposal(root, createEditProposal(fid(id), timeOf(when), { feature, vertices, movedVertexRenames: renames }), calendar);
}

/** `id` の角 `from` を、`other` の角 `to` へ吸着する確定（`to` の頂点を共有する）。 */
export function snap(
  root: DomainProject,
  id: string,
  when: When,
  from: readonly [number, number],
  other: string,
  to: readonly [number, number],
): DomainProject {
  const dragged = mustVertex(root, id, when, from[0], from[1]);
  return applyEditProposal(
    root,
    createEditProposal(fid(id), timeOf(when), {
      feature: mustRecord(root, id, when).feature,
      vertices: [createVertex(dragged, createCoordinate(to[0], to[1]))],
      sharePair: { dragged, target: mustVertex(root, other, when, to[0], to[1]) },
    }),
    calendar,
  );
}

/** 辺 `a`→`b` の途中に頂点 `at` を足す確定（共有の辺なら、隣にも入る）。 */
export function insertVertex(
  root: DomainProject,
  id: string,
  when: When,
  a: readonly [number, number],
  b: readonly [number, number],
  at: readonly [number, number],
): DomainProject {
  const feature = mustRecord(root, id, when).feature as LeafFeature;
  const start = mustVertex(root, id, when, a[0], a[1]);
  const end = mustVertex(root, id, when, b[0], b[1]);
  const added = createVertex(asVertexId(`iv${nextNumber()}`), createCoordinate(at[0], at[1]));
  const rings = feature.shape.rings.map((ring) =>
    withRingVertexIds(
      ring,
      ring.vertexIds.flatMap((v, i) => {
        const next = ring.vertexIds[(i + 1) % ring.vertexIds.length];
        return (v === start && next === end) || (v === end && next === start) ? [v, added.id] : [v];
      }),
    ),
  );
  return applyEditProposal(
    root,
    createEditProposal(fid(id), timeOf(when), {
      feature: withLeafShape(feature, createShape(rings)),
      vertices: [added],
      edgeInsert: { startVertexId: start, endVertexId: end, vertexId: added.id },
    }),
    calendar,
  );
}

/** 「この年で終了する」。 */
export function endAt(root: DomainProject, id: string, when: When): DomainProject {
  const { entry } = mustRecord(root, id, when);
  const ended = editFeatureInterval(
    root.histories,
    fid(id),
    (series) => endRunAt(series, fid(id), entry.anchor.id, timeOf(when), calendar),
    calendar,
  );
  if (!ended.ok) throw new Error(`${id} を終わらせられない`);
  return { ...root, histories: ended.histories };
}

/** `targets` を既にある `parent` の下へ移す（行き先が末端地物なら、集約地物と直轄領に作り替わる）。 */
export function reparent(root: DomainProject, when: When, targets: readonly string[], parent: string): DomainProject {
  const { features, store } = effectiveStateAt(root, timeOf(when), calendar);
  const built = buildAffiliationProposalForTargets(features, targets.map(fid), parentExisting(fid(parent)), {
    idState: createIdGeneratorState(),
    now: () => 0,
    reservedIds: collectRawIds(root),
    vertexStore: store,
  });
  if (built.status !== 'proposal') throw new Error(`所属変更が断られた: ${JSON.stringify(built).slice(0, 200)}`);
  return applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, timeOf(when)), calendar);
}

function ports(prefix: string): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`${prefix}${String((n += 1))}`),
    nextVertexId: () => asVertexId(`gv${nextNumber()}`),
    nextRingId: () => asRingId(`gr${nextNumber()}`),
  };
}

/**
 * `targets` を合体した結果（画面と同じ束ね）。結果地物の id は `${prefix}1`。プロパティは `inheritFrom` から引き継ぐ
 * （無ければ名前 `prefix` を新しく入力する）。
 */
export function tryMerge(
  root: DomainProject,
  when: When,
  targets: readonly string[],
  prefix = 'RES',
  decision: ParentDecision = parentNone,
  inheritFrom?: string,
): ProcessResult<DomainProject> {
  const at = timeOf(when);
  const { features, store } = effectiveStateAt(root, at, calendar);
  const ids = ports(prefix);
  const built = buildMergeProposal({
    features,
    vertices: store,
    targetIds: targets.map(fid),
    parentDecision: decision,
    propertyDecision:
      inheritFrom === undefined
        ? {
            kind: PROPERTY_DECISION.New,
            properties: { attributes: createBasicAttributes(prefix, 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
          }
        : { kind: PROPERTY_DECISION.Inherit, sourceId: fid(inheritFrom) },
    ids,
    reusable: createMergeVertexReuseCheck(root.histories, at, calendar),
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(built)}`);
  return createLiveMergeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  }).startProcess(toMergeEditProposal(built.proposal, at));
}

/** 合体を確定した結果（確定しなければ投げる）。 */
export function commitMerge(root: DomainProject, when: When, targets: readonly string[], prefix = 'RES') {
  const result = tryMerge(root, when, targets, prefix);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  return result;
}

export function merge(root: DomainProject, when: When, targets: readonly string[], prefix = 'RES'): DomainProject {
  return commitMerge(root, when, targets, prefix).state;
}

const timeText = (t: TimePoint | null): string =>
  t === null ? '∞' : [t.year, ...('month' in t ? [t.month] : []), ...('day' in t ? [t.day] : [])].join('/');

/** 輪の座標の並び（始点は座標の文字列が最も小さい角、向きは隣が小さいほう）。 */
function ringText(points: readonly string[]): string {
  const from = points.reduce((best, p, i) => (p < points[best]! ? i : best), 0);
  const forward = [...points.slice(from), ...points.slice(0, from)];
  const backward = [forward[0]!, ...forward.slice(1).reverse()];
  return forward.join(' ') < backward.join(' ') ? forward.join(' ') : backward.join(' ');
}

/** 地物の歴史（錨ごとに「始まり→終わり [外周] 穴[…]」。集約地物は下位領域の並び）。 */
export function outlines(root: DomainProject, id: string): readonly string[] {
  const history = root.histories.find((h) => String(h.featureId) === id);
  return (history?.series.entries ?? []).map((entry, i, entries) => {
    const { features, vertices } = entry.anchor.snapshot;
    const feature = features.find((f) => String(f.id) === id);
    const body =
      feature === undefined
        ? '(無)'
        : feature.kind === 'leaf'
          ? feature.shape.rings
              .map((ring) => {
                const points = ring.vertexIds.map((v) => {
                  const c = vertices.byId.get(v)!.coordinate;
                  return `${String(c.lon)},${String(c.lat)}`;
                });
                return `${ring.kind === 'hole' ? '穴' : ''}[${ringText(points)}]`;
              })
              .sort()
              .join('')
          : feature.kind;
    return `${timeText(entry.start)}→${timeText(effectiveEnd(entries, i, calendar))} ${body}`;
  });
}

/** データ整合性チェックが言うこと（重なりも言う）。 */
export function problems(root: DomainProject): readonly string[] {
  return checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);
}

/** その年に、同じ点を別々の番号で引いている点（`点: 番号 番号`）。 */
export function unsharedPoints(root: DomainProject, when: When): readonly string[] {
  const at = new Map<string, Set<string>>();
  for (const history of root.histories) {
    const record = recordAt(root, String(history.featureId), when);
    if (record === undefined) continue;
    for (const v of referencedVertexIds(record.feature)) {
      const c = record.entry.anchor.snapshot.vertices.byId.get(v)!.coordinate;
      const key = `${String(c.lon)},${String(c.lat)}`;
      at.set(key, (at.get(key) ?? new Set()).add(String(v)));
    }
  }
  return [...at].filter(([, ids]) => ids.size > 1).map(([key, ids]) => `${key}: ${[...ids].sort().join(' ')}`);
}
