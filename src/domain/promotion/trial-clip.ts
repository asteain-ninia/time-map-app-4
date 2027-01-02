// 引けるか断られるかだけを調べる「試し引き」で、引く側の遠い頂点を省く（B454）。
//
// 置き換える前と後の頂点は、どちらも引かれる側の経度の範囲の外にある。範囲の中の点から南北に
// 引いた線は置き換えた辺に当たらないので、範囲の中の内外は変わらない。結果の形は本番と違いうる
// ので、確定する引き算には使わない。
import type { WorldCoordinate } from '../coordinate';
import { alignMultiPolygon, anchorLonToRef, LONGITUDE_PERIOD, referenceLonForMultiPolygon } from '../geo/seam';
import { SEGMENT_RELATION, segmentsIntersect, type GeoMultiPolygon } from '../geometry/index';

/** 引かれる側の範囲に足す余裕（度）。丸めで動いた角が範囲へ入らないようにする。 */
const LON_SLACK = 1e-4;

/** 試し引き専用の簡約で使う、単一リングの `clip` の展開済み情報。 */
interface TrialClipInfo {
  readonly center0: number;
  readonly ring: readonly WorldCoordinate[];
  readonly minLon: number;
  readonly maxLon: number;
}
const trialClipInfoCache = new WeakMap<GeoMultiPolygon, TrialClipInfo | null>();

function trialClipInfoOf(clip: GeoMultiPolygon): TrialClipInfo | null {
  const cached = trialClipInfoCache.get(clip);
  if (cached !== undefined) return cached;
  if (clip.length !== 1 || clip[0]!.length !== 1 || clip[0]![0]!.length < 8) {
    trialClipInfoCache.set(clip, null);
    return null;
  }
  const center0 = referenceLonForMultiPolygon(clip);
  const ring = alignMultiPolygon(clip, center0)[0]?.[0];
  if (ring === undefined || ring.length < 8) {
    trialClipInfoCache.set(clip, null);
    return null;
  }
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of ring) {
    if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) {
      trialClipInfoCache.set(clip, null);
      return null;
    }
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }
  const info: TrialClipInfo = { center0, ring, minLon, maxLon };
  trialClipInfoCache.set(clip, info);
  return info;
}

/**
 * 試し引き専用: `subject` の外接矩形より西か東にまとまって離れている `clip` の頂点の続きを、
 * 両端を結ぶ 1 本の辺に置き換える。置き換えた辺がほかの辺と交わるときは簡約しない。
 */
export function simplifyClipForTrial(subject: GeoMultiPolygon, clip: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const cInfo = trialClipInfoOf(clip);
  if (cInfo === null) return undefined;
  const sRef = referenceLonForMultiPolygon(subject);
  // 基準経度の差で周回がずれるときは簡約しない。
  if (Math.round((anchorLonToRef(cInfo.center0, sRef) - cInfo.center0) / LONGITUDE_PERIOD) !== 0) {
    return undefined;
  }
  const alignedSubject = alignMultiPolygon(subject, sRef);
  let sMinLon = Infinity;
  let sMaxLon = -Infinity;
  for (const poly of alignedSubject) {
    for (const ring of poly) {
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return undefined;
        if (c.lon < sMinLon) sMinLon = c.lon;
        if (c.lon > sMaxLon) sMaxLon = c.lon;
      }
    }
  }
  if (!Number.isFinite(sMinLon)) return undefined;
  if (cInfo.maxLon - LONGITUDE_PERIOD >= sMinLon - LON_SLACK) return undefined;
  if (cInfo.minLon + LONGITUDE_PERIOD <= sMaxLon + LON_SLACK) return undefined;

  const westLimit = sMinLon - LON_SLACK;
  const eastLimit = sMaxLon + LON_SLACK;
  const { ring } = cInfo;
  const n = ring.length;
  const sides = new Int8Array(n);
  let firstDiff = -1;
  for (let i = 0; i < n; i += 1) {
    const lon = ring[i]!.lon;
    const s = lon < westLimit ? -1 : lon > eastLimit ? 1 : 0;
    sides[i] = s;
    if (firstDiff === -1 && i > 0 && s !== sides[0]) firstDiff = i;
  }
  if (firstDiff === -1) return undefined;

  const kept: WorldCoordinate[] = [];
  const chordIndices: number[] = [];
  let i = 0;
  while (i < n) {
    const idx = (firstDiff + i) % n;
    const s = sides[idx]!;
    if (s === 0) {
      kept.push(ring[idx]!);
      i += 1;
      continue;
    }
    let len = 1;
    while (i + len < n && sides[(firstDiff + i + len) % n] === s) len += 1;
    if (len >= 3) {
      chordIndices.push(kept.length);
      kept.push(ring[idx]!, ring[(firstDiff + i + len - 1) % n]!);
    } else {
      for (let k = 0; k < len; k += 1) kept.push(ring[(firstDiff + i + k) % n]!);
    }
    i += len;
  }
  if (chordIndices.length === 0 || kept.length < 3) return undefined;

  const m = kept.length;
  for (const ci of chordIndices) {
    const a = kept[ci]!;
    const b = kept[(ci + 1) % m]!;
    const cMinX = Math.min(a.lon, b.lon);
    const cMaxX = Math.max(a.lon, b.lon);
    const cMinY = Math.min(a.lat, b.lat);
    const cMaxY = Math.max(a.lat, b.lat);
    for (let e = 0; e < m; e += 1) {
      if (e === ci) continue;
      const u = kept[e]!;
      const v = kept[(e + 1) % m]!;
      if (Math.max(u.lon, v.lon) < cMinX || Math.min(u.lon, v.lon) > cMaxX) continue;
      if (Math.max(u.lat, v.lat) < cMinY || Math.min(u.lat, v.lat) > cMaxY) continue;
      const rel = segmentsIntersect(a, b, u, v).relation;
      const adjacent = (e + 1) % m === ci || (ci + 1) % m === e;
      if (adjacent ? rel !== SEGMENT_RELATION.Endpoint : rel !== SEGMENT_RELATION.Disjoint) {
        return undefined;
      }
    }
  }
  return [[kept]];
}
