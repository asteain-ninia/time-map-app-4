// B739: 同じ競合行の先の削りで補点を見送った、新しく採番した角だけを扱う。
// 後の削りで同じ境の同じ角が別の番号で採番されたら、全部の削りが終わった形を見て番号を揃える。
// 土地や錨を変えず、横切り防止の関門もそのまま。座標だけで全地物を溶接しない。

import { effectiveEnd, resolveAt, type AnchorEntry } from '../anchor-series';
import { coordinatesEqual } from '../coordinate';
import { renameVertexAtSamePoint } from './shape-neutral-vertex';
import { isAreaFeature } from './vertex-remap-snap';
import { referencedVertexIds, type LeafFeature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence';
import { renameInSnapMarks } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare as compareTime, intervalsOverlap } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';
import { samePointAcrossSeam } from '../geo/seam';

export interface MissedTrimCorner {
  readonly id: VertexId;
  readonly at: TimePoint;
}

interface Span {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}
interface Citation extends Span {
  readonly entry: AnchorEntry;
  readonly feature: LeafFeature;
}

const reaches = (end: TimePoint | null, until: TimePoint | null, calendar: Calendar): boolean =>
  end === null || (until !== null && compareTime(end, until, calendar) >= 0);

/**
 * 境の証拠は、同じ点の角から同じ番号・座標の隣の頂点へ向かう、長さのある共通辺。
 * 1 点だけ触れる面は選ばない。一周の輪では両端が同じでも進む向きが違いうるため、この証拠は普通の輪に限る。
 */
function sharesEdge(
  adjust: Citation,
  priority: AnchorEntry,
  kept: LeafFeature,
  from: Vertex,
  to: Vertex,
): boolean {
  const theirs = priority.anchor.snapshot.vertices.byId;
  const ours = adjust.entry.anchor.snapshot.vertices.byId;
  const ends = new Set<VertexId>();
  for (const ring of kept.shape.rings) {
    if (ring.circlingSide !== undefined) continue;
    const ids = ring.vertexIds;
    ids.forEach((id, i) => {
      if (id !== to.id) return;
      ends.add(ids[(i - 1 + ids.length) % ids.length]!);
      ends.add(ids[(i + 1) % ids.length]!);
    });
  }
  const sharedEnd = (id: VertexId): boolean => {
    const a = ours.get(id), b = theirs.get(id);
    return ends.has(id) && a !== undefined && b !== undefined &&
      coordinatesEqual(a.coordinate, b.coordinate) && !samePointAcrossSeam(a.coordinate, from.coordinate);
  };
  let found = false;
  for (const ring of adjust.feature.shape.rings) {
    const ids = ring.vertexIds;
    const i = ids.indexOf(from.id);
    if (i < 0) continue;
    if (ring.circlingSide !== undefined || ids.lastIndexOf(from.id) !== i || ids.includes(to.id)) return false;
    if (!sharedEnd(ids[(i - 1 + ids.length) % ids.length]!) && !sharedEnd(ids[(i + 1) % ids.length]!)) return false;
    found = true;
  }
  return found;
}

/** 錨を割らずに付け替えるので、削った面で from を使う期間全体に、その境の証拠があることを確かめる。 */
function provenThroughout(
  adjust: Citation, priority: FeatureHistory, from: Vertex, to: Vertex, calendar: Calendar,
): boolean {
  let cursor = adjust.start;
  const entries = priority.series.entries;
  for (const [i, entry] of entries.entries()) {
    const end = effectiveEnd(entries, i, calendar);
    if (!intervalsOverlap(cursor, adjust.end, entry.start, end, calendar)) continue;
    if (compareTime(entry.start, cursor, calendar) > 0) return false; // 時間的飛び地
    const other = entry.anchor.snapshot.features.find(f => f.id === priority.featureId);
    const body = entry.anchor.snapshot.vertices.byId.get(to.id);
    if (other?.kind !== 'leaf' || body === undefined || !coordinatesEqual(body.coordinate, to.coordinate) ||
        !sharesEdge(adjust, entry, other, from, to)) return false;
    if (reaches(end, adjust.end, calendar)) return true;
    cursor = end!;
  }
  return false;
}

/** 既に from を共有する別の面も、削った面で根拠を確かめた期間の外へは付け替えを広げない。 */
function coveredBy(spans: readonly Span[], span: Span, calendar: Calendar): boolean {
  let cursor = span.start;
  for (const s of spans) {
    if (!intervalsOverlap(cursor, span.end, s.start, s.end, calendar)) continue;
    if (compareTime(s.start, cursor, calendar) > 0) return false;
    if (reaches(s.end, span.end, calendar)) return true;
    cursor = s.end!;
  }
  return false;
}

/** 全ての引用を同じ座標で同時に付け替えられるか調べる。部分的な付け替えを採らない。 */
function citationsOf(
  root: DomainProject, from: Vertex, to: Vertex, calendar: Calendar,
): Citation[] | undefined {
  const out: Citation[] = [];
  for (const history of root.histories) {
    const entries = history.series.entries;
    for (const [i, entry] of entries.entries()) {
      const { features, vertices } = entry.anchor.snapshot;
      const a = vertices.byId.get(from.id), b = vertices.byId.get(to.id);
      // 目盛りで同じになる点でも体が違えば扱わない。座標そのものを変えない。
      if ((a !== undefined && !coordinatesEqual(a.coordinate, from.coordinate)) ||
          (b !== undefined && !coordinatesEqual(b.coordinate, to.coordinate))) return undefined;
      if (a === undefined && b === undefined) continue;
      for (const f of features) {
        const ids = referencedVertexIds(f);
        if (!ids.includes(from.id) && !ids.includes(to.id)) continue;
        if (f.kind !== 'leaf') return undefined;
        if (!ids.includes(from.id)) continue;
        out.push({ entry, feature: f, start: entry.start, end: effectiveEnd(entries, i, calendar) });
      }
    }
  }
  return out;
}

/**
 * 同じ競合行で作った頂点と、実際に輪の守りで補点を見送った記録が揃っているときにだけ呼ぶ。
 * 付け替えられない組はそのままにする。通常の削りには全錨の探索を足さない。
 */
export function* recoverDeferredTrimCorners(
  root: DomainProject, adjustId: FeatureId, priorityId: FeatureId,
  missed: readonly MissedTrimCorner[], mintedAt: ReadonlyMap<VertexId, TimePoint>,
  calendar: Calendar, breaks: (before: DomainProject, after: DomainProject) => boolean,
): Generator<void, DomainProject, void> {
  let work = root;
  for (const { id, at } of missed) {
    const made = mintedAt.get(id);
    if (made === undefined || compareTime(made, at, calendar) !== 0) continue;
    const adjust = work.histories.find(h => h.featureId === adjustId);
    const priority = work.histories.find(h => h.featureId === priorityId);
    if (adjust === undefined || priority === undefined) continue;
    const a = resolveAt(adjust.series, at, calendar), p = resolveAt(priority.series, at, calendar);
    if (a.kind !== 'present' || p.kind !== 'present') continue;
    const own = a.entry.anchor.snapshot.features.find(f => f.id === adjustId);
    const other = p.entry.anchor.snapshot.features.find(f => f.id === priorityId);
    const from = a.entry.anchor.snapshot.vertices.byId.get(id);
    if (own?.kind !== 'leaf' || other?.kind !== 'leaf' || from === undefined ||
        !referencedVertexIds(own).includes(id)) continue;
    const candidates = [...new Set(referencedVertexIds(other))].flatMap(v => {
      const body = p.entry.anchor.snapshot.vertices.byId.get(v);
      return body !== undefined && coordinatesEqual(body.coordinate, from.coordinate) ? [body] : [];
    });
    if (candidates.length !== 1) continue;
    const to = candidates[0]!, born = mintedAt.get(to.id);
    if (to.id === id || born === undefined || compareTime(born, at, calendar) <= 0) continue;
    // ここでまだ選択用の付け替えやその頂点からの吸着に使われる番号なら、無理に揃えない。
    if ((work.selectionRenames ?? []).some(m => m.from === id || m.to === id) ||
        (work.snapMarks ?? []).some(m => m.from === id)) continue;
    yield;
    const refs = citationsOf(work, from, to, calendar);
    if (refs === undefined) continue;
    const ownRefs = refs.filter(r => r.feature.id === adjustId).sort((x, z) => compareTime(x.start, z.start, calendar));
    if (ownRefs.length === 0 || !ownRefs.every(r => provenThroughout(r, priority, from, to, calendar)) ||
        !refs.every(r => coveredBy(ownRefs, r, calendar))) continue;
    const renamed = renameVertexAtSamePoint(work.histories, [{ from: id, to }], at, calendar, isAreaFeature, undefined, true);
    const spans = renamed.spans.get(id);
    if (spans === undefined || spans.length === 0 || spans.some(s => !s.renamed) || renamed.histories === work.histories) continue;
    const marks = work.snapMarks ?? [];
    // 吸着先の名前は既存の付け替え部品で揃える。効く区間以外を指す書き置きはここで解釈を変えない。
    if (marks.some(m => m.to === id && !spans.some(s =>
      compareTime(s.start, m.at, calendar) <= 0 && (s.end === null || compareTime(m.at, s.end, calendar) < 0)))) continue;
    const snapMarks = renameInSnapMarks(marks, { from: id, to: to.id }, spans, at, false, calendar);
    const proposed = { ...work, histories: renamed.histories, ...(snapMarks === marks ? {} : { snapMarks }) };
    if (!breaks(work, proposed)) work = proposed;
  }
  return work;
}
