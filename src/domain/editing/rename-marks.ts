// 同じ角の頂点の番号を替えた確定（頂点を動かす確定・結合）が残す書き置き。1 つの処理で追加し、確定の年より新しい書き
// 置きを替えた後の番号へ揃え、同じ年の中で途中だけ現れた番号をまとめる。読む側は `vertex-track-follow.ts` の
// `vertexTracksAfter`。純粋関数。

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
  /** 記録の呼び名が `from` へ戻る年（引き継ぎが本当に動く記録で止まる年）。戻らなければ undefined。 */
  readonly until: TimePoint | undefined;
  /** 戻った後でまた `to` になる年。 */
  readonly resumeAt: TimePoint | undefined;
}

/**
 * 頂点の番号を付け替えた確定の記録を残したルートを返す（`domain/snap-mark.ts`）。付け替えごとに、確定の年に
 * 旧番号から新番号への記録を残す（同じ角の番号の変更なので `trackedBefore: null`）。引き継ぎが実際に動く記録で
 * 止まる年（`until`）には新番号から旧番号へ、再開する年（`resumeAt`）には旧番号から新番号への記録も残す。その
 * 年から先は記録の番号がこのように戻る・進むため、より古い年でこの角へ吸着・追加・結合した面の後追い処理
 * （`vertexTracksAfter`）が同じ番号と座標を参照する。残さないと、より新しい年に動かした角へより古い
 * 年でつないだ面が取り残され、操作の順で記録が変わってしまう。結合で作り直した角も同じで、残さないと、結合の
 * 結果をさらに結合したときに、作り直した角だけがより新しい年の動きから外れて輪郭が崩れる。付け替えが
 * 何千件もある集約地物の移動でも遅くならないよう、まとめて追加する関数（`appendSnapMarks`）を使う。付け
 * 替えのない確定ではルートをそのまま返す。純粋関数。
 */
export function withVertexRenameMarks(
  root: DomainProject,
  renames: readonly VertexRename[],
  anchorTime: TimePoint,
  calendar: Calendar,
  historiesAfter: readonly FeatureHistory[],
): DomainProject {
  const marks: SnapMark[] = [];
  // 確定の年より新しい書き置きが旧番号を指しているなら、新しい番号へ揃える（先読み審査・止める指摘
  // 1）。より新しい年を先に動かしてからより古い年を動かすと、書き置きが [1000 旧→新1] [3000 旧→新
  // 2] となって対応が切れ、間の年で新1へつないだ面情報が 3000 年の動きに追従しない。揃えると [3000
  // 新1→新2] になる。引き継ぎが止まる年（until）から再開する年（resumeAt）までの区間は旧番号へ
  // 戻っているため、その区間の書き置きは揃えない。再開が無ければ止まる年以降はすべてその区間として
  // 扱う。付け替え処理は、旧番号→付け替えの表を先に作って書き置きの列を 1 回だけ走査する。付け替え
  // 1 件ごとに列全体を走査すると、大きな面情報を 2 回目以降に動かす確定が「付け替え件数×書き置き
  // 件数」で遅くなる。旧番号が重複する形や、付け替え先が別の旧番号と重複する形（新しい番号の
  // 採番では起きない）では、1 件ずつ順に適用する従来の走査方式に切り替える（先の付け替えで生まれた
  // 番号へ次の付け替えが適用される順序を保つため）。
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
  // 止まる年から再開する年までの区間（呼び名が旧番号へ戻っている区間）では揃えない。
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
    // 結合が 2 つの番号を 1 つにすると、揃えた後の書き置きが、ほかの揃えた書き置きや、揃える前から同じ番号を
    // 指していた書き置き（結合が片方の番号を使い回したとき）と重複することがある。重複した場合は 1 つだけ残す。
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
 * 同じ年の番号変更 a→b→c で、b をどの錨の地物も参照していなければ a→c にまとめる（先読み審査・止める指摘5）。
 * まとめないと、同じ年に何度も動かすたびに書き置きが頂点数ぶん増え続け、保存ファイルが膨らむ。b を指すほかの書き
 * 置き（止まる年・再開する年の分を含む）は、その年以降の分を a へ揃える。a と c が同じなら両方とも削除する。b へ
 * 替わる番号が同じ年に 2 つ以上ある（結合で同じ点の 2 つの角を 1 つにした）ときは、連鎖の起点が 1 つに
 * 決まらないためまとめない。まとめられる連鎖が無くなれば、渡された配列をそのまま返す。純粋関数。
 */
function foldSameYearRenameChains(
  marks: readonly SnapMark[],
  historiesAfter: readonly FeatureHistory[],
  calendar: Calendar,
): readonly SnapMark[] {
  // 同じ確定の何千件もが同じ年を参照する。年の文字列を頂点ごと・辿るたびに
  // 作らず、年ごとの索引に番号だけを入れる。年の同一性は従来のJSON表現のまま。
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
