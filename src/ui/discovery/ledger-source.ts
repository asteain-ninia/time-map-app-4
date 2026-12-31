// 地物一覧の材料を、いまのドメインから組み立てる。
//
// 代表点は同名の地物だけ計算する。全件だと、行を組み立てるたびにすべての頂点を走る。

import { FEATURE_KIND, featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { shortestLonDeltaDeg, unwrapClosedLonSequence, unwrapLonSequence, wrapLonDeg } from '../../domain/geo/longitude';
import { commonLonFrameForSpans } from '../../domain/geo/seam';
import type { DomainProject } from '../../domain/persistence/index';
import { getVertex, type VertexStore } from '../../domain/vertex';

import type { DomainFeatureKind } from './axes';
import type { LedgerFeature } from './ledger';
import type { HiddenReason } from './visibility';

/** 錨の本数を地物ごとに数える（自分の歴史の錨の本数）。 */
export function anchorCountsOf(root: DomainProject): Map<FeatureId, number> {
  const out = new Map<FeatureId, number>();
  for (const history of root.histories) {
    out.set(history.featureId, history.series.entries.length);
  }
  return out;
}

/**
 * 渡された地物はすべて行になる。隠れているものは `hiddenReasons`（`hiddenReasonsUnderFilter` の
 * 結果）で分かる。
 */
export function buildLedgerFeatures(input: {
  readonly features: readonly Feature[];
  readonly anchorCounts: ReadonlyMap<FeatureId, number>;
  readonly hiddenReasons: ReadonlyMap<FeatureId, HiddenReason>;
  readonly points: ReadonlyMap<FeatureId, { readonly lon: number; readonly lat: number }>;
}): LedgerFeature[] {
  const { features, anchorCounts, hiddenReasons, points } = input;
  const out: LedgerFeature[] = [];
  for (const f of features) {
    const reason = hiddenReasons.get(f.id) ?? null;
    out.push({
      id: f.id,
      name: featureDisplayName(f),
      kind: f.kind as DomainFeatureKind,
      kindLabel: f.kindLabel ?? '',
      workingMemo: f.detailDocument ?? '',
      parentId: f.parentId ?? null,
      color: f.color.fillColor,
      anchorCount: anchorCounts.get(f.id) ?? 0,
      hidden: reason !== null,
      hiddenReason: reason,
      point: points.get(f.id) ?? null,
    });
  }
  return out;
}

/** 表示名が 2 件以上ある名前を持つ地物の id（重複名の見分けが要るものだけ）。 */
export function duplicateNamedIds(features: readonly Feature[]): Set<FeatureId> {
  const counts = new Map<string, number>();
  for (const f of features) {
    const name = featureDisplayName(f);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const out = new Set<FeatureId>();
  for (const f of features) {
    if ((counts.get(featureDisplayName(f)) ?? 0) >= 2) out.add(f.id);
  }
  return out;
}

/**
 * 地物の代表点。線と面は頂点の平均、集約地物は子の代表点の平均（子が無ければ null）。
 *
 * 同名を見分ける目安なので、正確な重心ではない。測量には `domain/survey` を使う。
 * 経度は同じ周へ揃えて平均する。線・輪は頂点のつながり、集約は点が覆わない最大の経度の隙間を使う。
 */
export function representativePoints(
  features: readonly Feature[],
  vertices: VertexStore,
  targets: ReadonlySet<FeatureId>,
): Map<FeatureId, { lon: number; lat: number }> {
  const byId = new Map<FeatureId, Feature>();
  for (const f of features) byId.set(f.id, f);
  const childrenOf = new Map<FeatureId, FeatureId[]>();
  for (const f of features) {
    const parentId = f.parentId;
    if (parentId === undefined) continue;
    const bucket = childrenOf.get(parentId);
    if (bucket === undefined) childrenOf.set(parentId, [f.id]);
    else bucket.push(f.id);
  }

  const memo = new Map<FeatureId, { lon: number; lat: number } | null>();

  const resolve = (
    id: FeatureId,
    seen: Set<FeatureId>,
  ): { lon: number; lat: number } | null => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    // 循環しても止まる。
    if (seen.has(id)) return null;
    seen.add(id);
    const feature = byId.get(id);
    if (feature === undefined) {
      memo.set(id, null);
      return null;
    }
    let point: { lon: number; lat: number } | null = null;
    switch (feature.kind) {
      case FEATURE_KIND.Point: {
        const v = getVertex(vertices, feature.vertexId);
        point = v === undefined ? null : { lon: v.coordinate.lon, lat: v.coordinate.lat };
        break;
      }
      case FEATURE_KIND.Line:
        point = averageOf(
          feature.vertexIds.map((vid) => getVertex(vertices, vid)?.coordinate ?? null),
          'line',
        );
        break;
      case FEATURE_KIND.Leaf: {
        const ring = feature.shape.rings[0];
        point =
          ring === undefined
            ? null
            : averageOf(
                ring.vertexIds.map((vid) => getVertex(vertices, vid)?.coordinate ?? null),
                'ring',
              );
        break;
      }
      case FEATURE_KIND.Aggregate:
        point = averageOf(
          (childrenOf.get(id) ?? []).map((child) => resolve(child, seen)),
        );
        break;
    }
    memo.set(id, point);
    return point;
  };

  const out = new Map<FeatureId, { lon: number; lat: number }>();
  for (const id of targets) {
    const point = resolve(id, new Set());
    if (point !== null) out.set(id, point);
  }
  return out;
}

/** 平均（null は飛ばす。1 つも無ければ null）。 */
function averageOf(
  points: readonly ({ readonly lon: number; readonly lat: number } | null)[],
  ordered?: 'line' | 'ring',
): { lon: number; lat: number } | null {
  let lon = 0;
  let lat = 0;
  let west = Infinity;
  let east = -Infinity;
  const longitudes: number[] = [];
  for (const p of points) {
    if (p === null) continue;
    if (!Number.isFinite(p.lon) || !Number.isFinite(p.lat)) continue;
    lon += p.lon;
    lat += p.lat;
    west = Math.min(west, p.lon);
    east = Math.max(east, p.lon);
    longitudes.push(p.lon);
  }
  const n = longitudes.length;
  if (n === 0) return null;
  // すでに一つの半周に収まる場合は今までの平均をそのまま使う。
  if (east - west > 180) {
    if (ordered !== undefined) {
      const continuous = ordered === 'line' ? unwrapLonSequence(longitudes) : unwrapClosedLonSequence(longitudes);
      lon = continuous.reduce((sum, x) => sum + x, 0);
    } else {
      const { ref } = commonLonFrameForSpans(longitudes.map((x) => ({ minLon: x, maxLon: x })));
      lon = longitudes.reduce((sum, x) => sum + ref + shortestLonDeltaDeg(ref, x), 0);
    }
  }
  const mean = lon / n;
  return { lon: mean >= -180 && mean < 180 ? mean : wrapLonDeg(mean), lat: lat / n };

}
