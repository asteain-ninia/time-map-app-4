// 存続期間の編集で延びた期間と、錨編集で形を写す期間で、隣と同じ位置の角を同じ頂点にする。
//
// 頂点の番号は年で変わることがある（分割・穴あけは、より新しい年の錨に出てくる番号を使い
// 回さない）。そのため、錨の期間を延ばすと、同じ角を隣が古い番号で、延ばした地物が新しい番号で
// 引くことになる。
//
// そこで、延びた期間の、同じ座標で番号が違う角の組について、古いほうの番号を新しいほうへ、
// その座標でその番号を引く全部の年の錨で付け替える（`renameVertexAtSamePoint`）。先に延ばしてから
// 分割したときと同じ記録になる（要件定義書 §4.7 の原則 4）。延ばした地物の番号だけを替える案は
// 採らない。延びる前の期間では今の番号で隣と共有しているので、錨を 2 本に分けることになる。
//
// 付け替えるのは面だけ。頂点は足さない。

import { effectiveEnd, resolveAt, type AnchorEntry } from '../anchor-series';
import { FEATURE_KIND, isAreaFeature } from '../feature';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import { samePointKey } from '../geo/seam';
import { toCell } from '../geometry/quantize';
import type { FeatureHistory } from '../persistence/serialize';
import { renameInSnapMarks, type SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare as compareTime, intervalsOverlap } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';
import { renameVertexAtSamePoint } from './shape-neutral-vertex';

/** 歴史の錨の効く期間のうち、編集で新しく効くようになった部分。 */
interface CornerSlice {
  readonly featureId: FeatureId;
  readonly entry: AnchorEntry;
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  /**
   * 延びた向き。`older` は開始をより古い年へ動かした分（この錨の番号のほうが新しい）。
   * `newer` は終了をより新しい年へ延ばした分（この錨の番号のほうが古い）。`copy` は、
   * 錨編集で形を写す期間（`entry` は写し元）。
   */
  readonly side: 'older' | 'newer' | 'copy';
}

/** 付け替え 1 組: `from` を、`at` の年に同じ座標にある `to` へ。 */
interface CornerPair {
  readonly from: VertexId;
  readonly to: Vertex;
  readonly at: TimePoint;
}

const earlier = (a: TimePoint, b: TimePoint, calendar: Calendar): TimePoint => (compareTime(a, b, calendar) <= 0 ? a : b);
const later = (a: TimePoint, b: TimePoint, calendar: Calendar): TimePoint => (compareTime(a, b, calendar) >= 0 ? a : b);

/**
 * 編集の前後で同じ番号の錨の期間を比べ、延びた部分を返す。編集で新しくできた錨と履歴は
 * 対象にしない。
 */
function grownSlices(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly CornerSlice[] {
  const wasOf = new Map<FeatureId, FeatureHistory>(before.map((h) => [h.featureId, h]));
  const out: CornerSlice[] = [];
  after.forEach((now) => {
    const was = wasOf.get(now.featureId);
    if (was === undefined || was === now) return;
    const old = new Map<AnchorId, { readonly start: TimePoint; readonly end: TimePoint | null }>(
      was.series.entries.map((e, i) => [e.anchor.id, { start: e.start, end: effectiveEnd(was.series.entries, i, calendar) }]),
    );
    now.series.entries.forEach((entry, i) => {
      const held = old.get(entry.anchor.id);
      if (held === undefined) return;
      const end = effectiveEnd(now.series.entries, i, calendar);
      if (compareTime(entry.start, held.start, calendar) < 0) {
        const until = end === null ? held.start : earlier(end, held.start, calendar);
        out.push({ featureId: now.featureId, entry, start: entry.start, end: until, side: 'older' });
      }
      if (held.end !== null && (end === null || compareTime(held.end, end, calendar) < 0)) {
        out.push({ featureId: now.featureId, entry, start: later(entry.start, held.end, calendar), end, side: 'newer' });
      }
    });
  });
  return out;
}

/** 錨の面が引く角を、座標（{@link samePointKey}）ごとに集める。 */
function cornersOf(entry: AnchorEntry, featureId?: FeatureId): Map<string, Map<VertexId, Vertex>> {
  const out = new Map<string, Map<VertexId, Vertex>>();
  const { features, vertices } = entry.anchor.snapshot;
  for (const feature of features) {
    if (feature.kind !== FEATURE_KIND.Leaf || (featureId !== undefined && feature.id !== featureId)) continue;
    for (const ring of feature.shape.rings) {
      for (const id of ring.vertexIds) {
        const body = vertices.byId.get(id);
        if (body === undefined) continue;
        const key = samePointKey(body.coordinate);
        const held = out.get(key);
        if (held === undefined) out.set(key, new Map([[id, body]]));
        else held.set(id, body);
      }
    }
  }
  return out;
}

/**
 * 期間の中で、隣と同じ座標にある角の組。錨編集では、すでに共有している角を別の番号に替えないよう、
 * 同じ番号の組も集める。
 */
function pairsIn(slice: CornerSlice, after: readonly FeatureHistory[], calendar: Calendar): CornerPair[] {
  const own = cornersOf(slice.entry);
  if (own.size === 0) return [];
  // 緯度の目盛りで先に絞る（鍵を作るのは、同じ緯度の目盛りの近くにある頂点だけ）。
  const cells = new Set<number>();
  for (const bodies of own.values()) {
    for (const body of bodies.values()) {
      const cell = toCell(body.coordinate.lat);
      cells.add(cell - 1).add(cell).add(cell + 1);
    }
  }
  const pairs: CornerPair[] = [];
  after.forEach((history) => {
    if (history.featureId === slice.featureId) return;
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const end = effectiveEnd(entries, e, calendar);
      if (!intervalsOverlap(slice.start, slice.end, entry.start, end, calendar)) return;
      const { features, vertices } = entry.anchor.snapshot;
      // この錨の頂点の表に、同じ座標の頂点が無ければ、輪は歩かない。
      const near = new Map<VertexId, string>();
      for (const body of vertices.byId.values()) {
        if (!cells.has(toCell(body.coordinate.lat))) continue;
        const key = samePointKey(body.coordinate);
        if (own.has(key)) near.set(body.id, key);
      }
      if (near.size === 0) return;
      const at = later(slice.start, entry.start, calendar);
      for (const feature of features) {
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        const cited = new Map<string, Set<VertexId>>();
        for (const ring of feature.shape.rings) {
          for (const id of ring.vertexIds) {
            const key = near.get(id);
            if (key === undefined) continue;
            const held = cited.get(key);
            if (held === undefined) cited.set(key, new Set([id]));
            else held.add(id);
          }
        }
        for (const [key, theirs] of cited) {
          const ours = own.get(key)!;
          if (slice.side !== 'copy' && [...theirs].some((id) => ours.has(id))) continue;
          for (const their of theirs) {
            for (const [our, body] of ours) {
              pairs.push(
                slice.side === 'older'
                  ? { from: their, to: body, at }
                  : { from: our, to: vertices.byId.get(their)!, at },
              );
            }
          }
        }
      }
    });
  });
  return pairs;
}

/** 頂点 id ごとに、編集前の記録で面情報がその頂点を参照していた期間と、その座標の鍵。 */
interface Life {
  readonly spans: {
    readonly featureId: FeatureId;
    readonly start: TimePoint;
    readonly end: TimePoint | null;
    readonly key: string;
  }[];
  readonly keys: Set<string>;
}

function livesOf(before: readonly FeatureHistory[], ids: ReadonlySet<VertexId>, calendar: Calendar): Map<VertexId, Life> {
  const out = new Map<VertexId, Life>([...ids].map((id) => [id, { spans: [], keys: new Set<string>() }]));
  for (const history of before) {
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const { features, vertices } = entry.anchor.snapshot;
      const held = [...ids].filter((id) => vertices.byId.has(id));
      if (held.length === 0) return;
      const cited = new Set<VertexId>();
      for (const feature of features) {
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        for (const ring of feature.shape.rings) for (const id of ring.vertexIds) if (ids.has(id)) cited.add(id);
      }
      for (const id of held) {
        if (!cited.has(id)) continue;
        const life = out.get(id)!;
        const key = samePointKey(vertices.byId.get(id)!.coordinate);
        life.spans.push({ featureId: history.featureId, start: entry.start, end: effectiveEnd(entries, e, calendar), key });
        life.keys.add(key);
      }
    });
  }
  return out;
}

/**
 * 付け替えてよい組だけを残す。組でつながる番号のまとまりごとに決める。次のまとまりは付け
 * 替えない。
 *
 * - 編集の前に、同じ年に 2 つとも引かれていた番号。共有を解除した角など、前から別々だった
 *   頂点で、延ばしたせいでできたものではない。
 * - どれかの番号が、編集の前の記録で 2 つ以上の座標にあるもの。動いた後の年に、どちらの動きに
 *   付いて行くかを決められない。
 */
function weldable(pairs: readonly CornerPair[], before: readonly FeatureHistory[], calendar: Calendar): CornerPair[] {
  const ids = new Set<VertexId>(pairs.flatMap((p) => [p.from, p.to.id]));
  const lives = livesOf(before, ids, calendar);
  const group = new Map<VertexId, VertexId>([...ids].map((id) => [id, id]));
  const rootOf = (id: VertexId): VertexId => {
    let at = id;
    while (group.get(at) !== at) at = group.get(at)!;
    return at;
  };
  for (const p of pairs) group.set(rootOf(p.from), rootOf(p.to.id));
  const members = new Map<VertexId, VertexId[]>();
  for (const id of ids) {
    const root = rootOf(id);
    const held = members.get(root);
    if (held === undefined) members.set(root, [id]);
    else held.push(id);
  }
  const refused = new Set<VertexId>();
  for (const [root, list] of members) {
    const coexists = list.some((a, i) =>
      list.slice(i + 1).some((b) =>
        lives.get(a)!.spans.some((p) =>
          lives.get(b)!.spans.some((q) => intervalsOverlap(p.start, p.end, q.start, q.end, calendar)),
        ),
      ),
    );
    if (coexists || list.some((id) => lives.get(id)!.keys.size > 1)) refused.add(root);
  }
  return pairs.filter((p) => !refused.has(rootOf(p.from)));
}

/**
 * 2 つの面が、位置 `key` の角を別々の頂点で参照する年があるか。番号が年で変わっていても
 * 見分けられる。
 */
function drawnApart(
  a: FeatureHistory,
  b: FeatureHistory,
  key: string,
  cornersAt: (entry: AnchorEntry) => ReadonlyMap<string, ReadonlyMap<VertexId, Vertex>>,
  calendar: Calendar,
): boolean {
  const spansOf = ({ series: { entries } }: FeatureHistory) =>
    entries.flatMap((entry, i) => {
      const ids = cornersAt(entry).get(key);
      return ids === undefined ? [] : [{ ids, start: entry.start, end: effectiveEnd(entries, i, calendar) }];
    });
  const theirs = spansOf(b);
  return spansOf(a).some((p) =>
    theirs.some((q) => intervalsOverlap(p.start, p.end, q.start, q.end, calendar) && ![...p.ids.keys()].some((id) => q.ids.has(id))),
  );
}

/**
 * 錨編集で、`source` の形を `featureId` の `start` から `end` までに写すとき、隣と同じ頂点にする
 * 角（写し元の頂点 → 隣の頂点、または解除後の自分の頂点）。付け替えるのは写す形だけ。
 *
 * 写し元の頂点は、ほかの年では別の位置にあってよい。次の角は隣の頂点に付け替えない。
 * - 期間のどこかで、隣がもう写し元の頂点を引いている角と、隣の頂点が 2 つ以上ある角。
 *   1 つを選ぶと、ほかとの共有が切れる。
 * - 写し元が、隣の頂点を別の位置で引いている角。1 つの輪が同じ頂点を 2 度引く。
 * - 期間の途中で、隣の頂点が動くか番号が替わる角。写した形も動かすかは決まっていない。
 * - 今の記録で、同じ年に同じ位置で別々に引かれている角（{@link drawnApart}）。共有を解除した角を
 *   1 つに戻さない。選んだ錨で同じ位置に自分の別の角があれば、その角を使う。
 */
export function copiedCornerTargets(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  featureId: FeatureId,
  source: AnchorEntry,
  start: TimePoint,
  end: TimePoint | null,
  calendar: Calendar,
): ReadonlyMap<VertexId, Vertex> {
  // 1 つの位置に写し元の頂点が 2 つあると 2 組になるので、1 組だけの位置を残す。
  const byPlace = new Map<string, CornerPair | null>();
  const candidates = pairsIn({ featureId, entry: source, start, end, side: 'copy' }, histories, calendar);
  if (candidates.length === 0) return new Map();
  const own = histories.find((history) => history.featureId === featureId);
  const target = own === undefined ? undefined : resolveAt(own.series, start, calendar);
  const ownCorners = target?.kind === 'present' ? cornersOf(target.entry, featureId) : new Map<string, Map<VertexId, Vertex>>();
  const sourceCorners = cornersOf(source);
  const preserved = new Map<VertexId, Vertex>();
  // 写し元の番号を隣も参照していても、写す先では共有を解除してある角がある（B1338）。隣の記録を
  // 替えず、写す先のその地物が同じ点で参照している自分の頂点を残す。同じ位置に複数の自分の
  // 頂点があるとき、または写し元がその番号を別の角に使うときは 1 つに決められないので付け替えない。
  // 移動して位置が違う角はここに入らない。
  for (const { from, to } of candidates) {
    const key = samePointKey(to.coordinate);
    const bodies = ownCorners.get(key);
    const sources = sourceCorners.get(key);
    if (bodies?.size !== 1 || sources?.size !== 1) continue;
    const body = bodies.values().next().value!;
    if (body.id === to.id || body.id === from || source.anchor.snapshot.vertices.byId.has(body.id)) continue;
    preserved.set(from, body);
  }
  for (const pair of candidates) {
    const key = samePointKey(pair.to.coordinate);
    const held = byPlace.get(key);
    if (held === undefined) byPlace.set(key, pair);
    else if (held !== null && (held.from !== pair.from || held.to.id !== pair.to.id)) byPlace.set(key, null);
  }
  const pairs = [...byPlace].filter((e): e is [string, CornerPair] => e[1] !== null && e[1].from !== e[1].to.id && !preserved.has(e[1].from));
  if (pairs.length === 0) return preserved;
  const lives = livesOf(histories, new Set(pairs.flatMap(([, p]) => [p.from, p.to.id])), calendar);
  const besideCopy = (id: VertexId): Life['spans'] =>
    lives.get(id)!.spans.filter((s) => s.featureId !== featureId && intervalsOverlap(start, end, s.start, s.end, calendar));
  const renamed = new Set(
    marks
      .filter((m) => compareTime(m.at, start, calendar) > 0 && (end === null || compareTime(m.at, end, calendar) < 0))
      .map((m) => m.from),
  );
  const historyOf = new Map(histories.map((h) => [h.featureId, h]));
  const known = new Map<AnchorEntry, ReturnType<typeof cornersOf>>();
  const cornersAt = (entry: AnchorEntry): ReturnType<typeof cornersOf> => {
    let corners = known.get(entry);
    if (corners === undefined) known.set(entry, (corners = cornersOf(entry)));
    return corners;
  };
  const shareable = pairs.filter(([key, { from, to }]) => {
    if (source.anchor.snapshot.vertices.byId.has(to.id) || besideCopy(from).length > 0 || renamed.has(to.id) || besideCopy(to.id).some((s) => s.key !== key)) return false;
    const here = (id: VertexId): Life['spans'] => lives.get(id)!.spans.filter((s) => s.key === key);
    if (here(from).some((a) => here(to.id).some((b) => intervalsOverlap(a.start, a.end, b.start, b.end, calendar)))) return false;
    const neighbours = new Set(besideCopy(to.id).map((s) => s.featureId));
    return own === undefined || ![...neighbours].some((id) => drawnApart(own, historyOf.get(id)!, key, cornersAt, calendar));
  });
  return new Map([...preserved, ...shareable.map(([, { from, to }]) => [from, to] as const)]);
}

/**
 * 存続期間の編集で延びた期間の角を、隣と同じ頂点にする。`before` は編集の前、`after` は後の
 * 履歴、`marks` は吸着の記録。
 *
 * 付け替えは、古いほうの番号から新しいほうへ、古い年の順に 1 組ずつ行う。開始を動かした分では
 * 隣の番号を、終了を延ばした分では延ばした地物の番号を替える。吸着の記録の番号もそろえる
 * （`renameInSnapMarks`）。付け替えられない組（同じ輪が両方を引く・付け替え先を別の座標で持つ
 * 年がある）はそのまま残る。何も替えなければ `after` と `marks` をそのまま返す。
 */
export function shareCornersInExtendedSpans(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  marks: readonly SnapMark[] | undefined,
  calendar: Calendar,
): { readonly histories: readonly FeatureHistory[]; readonly snapMarks: readonly SnapMark[] | undefined } {
  const slices = grownSlices(before, after, calendar);
  if (slices.length === 0) return { histories: after, snapMarks: marks };
  const seen = new Set<string>();
  const found: CornerPair[] = [];
  for (const slice of slices) {
    for (const pair of pairsIn(slice, after, calendar)) {
      const key = [pair.from, pair.to.id].sort().join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(pair);
    }
  }
  if (found.length === 0) return { histories: after, snapMarks: marks };
  const pairs = weldable(found, before, calendar).sort((p, q) => compareTime(p.at, q.at, calendar));
  let histories = after;
  let snapMarks = marks;
  // 隣が入れ替わると、同じ角に A→B と A→C が並ぶ。付け替えた番号を両側でたどり、次は B→C
  // にする。
  const replaced = new Map<VertexId, Vertex>();
  const current = (id: VertexId): Vertex | undefined => {
    let body = replaced.get(id);
    if (body === undefined) return undefined;
    while (replaced.has(body.id)) body = replaced.get(body.id)!;
    replaced.set(id, body);
    return body;
  };
  for (const pair of pairs) {
    const { at } = pair;
    const from = current(pair.from)?.id ?? pair.from;
    const to = current(pair.to.id) ?? pair.to;
    if (from === to.id) continue;
    const renamed = renameVertexAtSamePoint(histories, [{ from, to }], at, calendar, isAreaFeature, undefined, true);
    const spans = renamed.spans.get(from);
    if (spans === undefined) continue;
    replaced.set(from, to);
    histories = renamed.histories;
    const held = snapMarks ?? [];
    const next = renameInSnapMarks(held, { from, to: to.id }, spans, at, false, calendar);
    if (next !== held) snapMarks = next;
  }
  return { histories, snapMarks };
}
