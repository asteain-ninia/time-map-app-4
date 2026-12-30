// 同じ角の頂点の番号を替えた確定（頂点の移動・結合）が残す、付け替えの記録。読む側は
// `vertex-track-follow.ts` の `vertexTracksAfter`。

import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { VertexId } from '../ids';
import { referencedVertexIds } from '../feature';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMarks, sameSnapMark, type SnapMark } from '../snap-mark';

/** 同じ角の番号の付け替え 1 つ（確定の年から `from` を `to` と呼ぶ）。 */
export interface VertexRename {
  readonly from: VertexId;
  readonly to: VertexId;
  /** 番号が `from` へ戻る年（引き継ぎが、頂点の動く記録で止まる年）。戻らなければ undefined。 */
  readonly until: TimePoint | undefined;
  /** 戻った後でまた `to` になる年。 */
  readonly resumeAt: TimePoint | undefined;
}

/**
 * 頂点の番号を付け替えた記録を残した根を返す（`domain/snap-mark.ts`）。
 *
 * 付け替えごとに、確定の年に、元の番号から新しい番号への記録を残す（同じ角なので
 * `trackedBefore: null`）。引き継ぎが止まる年（`until`）には逆向きの、
 * 再開する年（`resumeAt`）にはもう一度同じ向きの記録も残す。
 *
 * 残さないと、より古い年でこの角へつないだ面が、より新しい年の動きに付いて行けず、
 * 操作の順で記録が変わる。付け替えが何千件もある集約地物の移動でも遅くならないよう、まとめて足す
 * （`appendSnapMarks`）。付け替えが無ければ根をそのまま返す。
 */
export function withVertexRenameMarks(
  root: DomainProject,
  renames: readonly VertexRename[],
  anchorTime: TimePoint,
  calendar: Calendar,
  historiesAfter: readonly FeatureHistory[],
): DomainProject {
  const marks: SnapMark[] = [];
  // 確定の年より新しい記録が元の番号を指していたら、新しい番号へそろえる。より新しい年を先に
  // 動かすと、記録が [1000 旧→新1]、[3000 旧→新2] となって対応が切れ、間の年でつないだ面が 3000
  // 年の動きに付いて行かない。そろえると [3000 新1→新2] になる。
  //
  // 引き継ぎが止まる年から再開する年までは、番号が元に戻っているので、そろえない。
  //
  // 付け替えの表を先に作り、記録の列を 1 回だけ走査する。1 件ごとに走査すると、件数の掛け算で
  // 遅くなる。元の番号が重複するか、付け替え先が別の元の番号と同じときだけは、1 件ずつ順に当てる。
  const renameByOldId = new Map<VertexId, VertexRename>();
  let sequential = false;
  for (const rename of renames) {
    const { from, to, until, resumeAt } = rename;
    if (renameByOldId.has(from)) sequential = true;
    renameByOldId.set(from, rename);
    marks.push({ at: anchorTime, from, to, trackedBefore: null });
    if (until !== undefined) marks.push({ at: until, from: to, to: from, trackedBefore: null });
    if (resumeAt !== undefined) marks.push({ at: resumeAt, from, to, trackedBefore: null });
  }
  if (marks.length === 0) return root;
  if (!sequential) {
    for (const rename of renameByOldId.values()) {
      if (renameByOldId.has(rename.to)) {
        sequential = true;
        break;
      }
    }
  }
  // 止まる年から再開する年までは、番号が元に戻っている。
  const inRevertedSpan = (rename: VertexRename, at: TimePoint): boolean =>
    rename.until !== undefined &&
    compareTime(at, rename.until, calendar) >= 0 &&
    (rename.resumeAt === undefined || compareTime(at, rename.resumeAt, calendar) < 0);
  let existing: readonly SnapMark[] = root.snapMarks ?? [];
  if (existing.length > 0 && sequential) {
    for (const rename of renames) {
      existing = existing.map((mark) => {
        if (compareTime(mark.at, anchorTime, calendar) <= 0) return mark;
        if (mark.from !== rename.from && mark.to !== rename.from) return mark;
        if (inRevertedSpan(rename, mark.at)) return mark;
        return {
          ...mark,
          from: mark.from === rename.from ? rename.to : mark.from,
          to: mark.to === rename.from ? rename.to : mark.to,
        };
      });
    }
  } else if (existing.length > 0) {
    const alignedId = (id: VertexId, at: TimePoint): VertexId => {
      const rename = renameByOldId.get(id);
      return rename === undefined || inRevertedSpan(rename, at) ? id : rename.to;
    };
    // 結合が 2 つの番号を 1 つにすると、そろえた後の記録が重複することがある。1 つだけ残す。
    const laterByFrom = new Map<VertexId, SnapMark[]>();
    existing = existing.flatMap((mark) => {
      if (compareTime(mark.at, anchorTime, calendar) <= 0) return [mark];
      const from = alignedId(mark.from, mark.at);
      const to = alignedId(mark.to, mark.at);
      const next: SnapMark = from === mark.from && to === mark.to ? mark : { ...mark, from, to };
      const known = laterByFrom.get(from);
      if (known === undefined) laterByFrom.set(from, [next]);
      else if (known.some((m) => sameSnapMark(m, next, calendar))) return [];
      else known.push(next);
      return [next];
    });
  }
  return { ...root, snapMarks: foldSameYearRenameChains(appendSnapMarks(existing, marks, calendar), historiesAfter, calendar) };
}

/**
 * 同じ年の番号の変更 a→b→c で、b をどの地物も引いていなければ、a→c にまとめる。まとめないと、
 * 同じ年に動かすたびに記録が頂点の数だけ増え、ファイルが大きくなる。
 *
 * b を指すほかの記録は、その年より後の分を a へそろえる。a と c が同じなら両方とも消す。
 * b へ替わる番号が同じ年に 2 つ以上あれば、始まりが 1 つに決まらないので、まとめない。
 * まとめるものが無ければ、渡された配列をそのまま返す。
 */
function foldSameYearRenameChains(
  marks: readonly SnapMark[],
  historiesAfter: readonly FeatureHistory[],
  calendar: Calendar,
): readonly SnapMark[] {
  // 何千件もが同じ年を指すので、年の文字列を頂点ごとに作らず、年ごとの索引に番号だけを入れる。
  type YearMarks = { readonly from: Map<VertexId, SnapMark>; readonly to: Map<VertexId, SnapMark>; readonly joined: Set<VertexId> };
  const byYear = new Map<string, YearMarks>();
  const byPoint = new Map<TimePoint, YearMarks>();
  const yearOf = (at: TimePoint): YearMarks => {
    const held = byPoint.get(at);
    if (held !== undefined) return held;
    const key = JSON.stringify(at);
    let group = byYear.get(key);
    if (group === undefined) {
      group = { from: new Map(), to: new Map(), joined: new Set() };
      byYear.set(key, group);
    }
    byPoint.set(at, group);
    return group;
  };
  for (const mark of marks) {
    if (mark.trackedBefore !== null) continue;
    const group = yearOf(mark.at);
    group.from.set(mark.from, mark);
    if (group.to.has(mark.to)) group.joined.add(mark.to);
    group.to.set(mark.to, mark);
  }
  const candidates = new Set<VertexId>();
  for (const mark of marks) {
    if (mark.trackedBefore === null && yearOf(mark.at).from.has(mark.to)) candidates.add(mark.to);
  }
  if (candidates.size === 0) return marks;
  const cited = new Set<VertexId>();
  for (const history of historiesAfter) {
    for (const entry of history.series.entries) {
      for (const feature of entry.anchor.snapshot.features) {
        for (const id of referencedVertexIds(feature)) {
          if (candidates.has(id)) cited.add(id);
        }
      }
    }
  }
  // 畳める中間の番号 → 鎖の始まりの番号と、鎖の年。
  const middles = new Map<VertexId, { readonly origin: VertexId; readonly at: TimePoint }>();
  for (const mark of marks) {
    if (mark.trackedBefore !== null || cited.has(mark.to)) continue;
    const group = yearOf(mark.at);
    if (!group.from.has(mark.to) || group.joined.has(mark.to)) continue;
    let origin = mark.from;
    let cursor: SnapMark = mark;
    for (;;) {
      const prev = group.to.get(cursor.from);
      if (prev === undefined || cited.has(cursor.from) || group.joined.has(cursor.from)) break;
      origin = prev.from;
      cursor = prev;
    }
    middles.set(mark.to, { origin, at: mark.at });
  }
  if (middles.size === 0) return marks;
  const out: SnapMark[] = [];
  for (const mark of marks) {
    if (mark.trackedBefore === null && middles.has(mark.to)) continue;
    const fromMiddle = middles.get(mark.from);
    const toMiddle = middles.get(mark.to);
    const from =
      fromMiddle !== undefined && (mark.at === fromMiddle.at || compareTime(mark.at, fromMiddle.at, calendar) >= 0) ? fromMiddle.origin : mark.from;
    const to = toMiddle !== undefined && (mark.at === toMiddle.at || compareTime(mark.at, toMiddle.at, calendar) >= 0) ? toMiddle.origin : mark.to;
    if (mark.trackedBefore === null && from === to) continue;
    out.push(from === mark.from && to === mark.to ? mark : { ...mark, from, to });
  }
  return out;
}
