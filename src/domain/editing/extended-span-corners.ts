// 存続期間の編集で延びた期間（B673）と錨編集で形を写す期間（B841）で、隣と同じ位置の角を探す。
//
// 共有頂点は「同じ頂点 id を 2 つの地物が引くこと」である（技術方針 §6.14）。頂点の id は年で変わることがある。
// 分割・穴あけは、後の年の歴史の錨に出てくる頂点を使い回さず新しい id にし（`vertex-reuse.ts`）、付け替えは、
// ほかの地物の歴史の錨が増えないかぎり確定の年とそれより新しい年にだけ入れる（`shape-neutral-vertex.ts` の
// `renameVertexAtSamePoint`）。だから、確定の年をまたいで歴史の錨の効く期間を延ばすと、延びた期間では、同じ角を
// 隣が古い id で、延ばした地物が新しい id で（終了年を延ばしたときは逆に）引き、境の角が同じ座標の別々の頂点になる。
//
// ここでは、延びた期間に同じ座標で id が違う角の組を見つけ、古い側の id を新しい側の id へ、その座標でその id を引く
// 全部の年の歴史の錨で付け替える（歴史の錨は増やさない。分割の付け替えと同じ部品）。結果は、先に存続期間を延ばして
// から分割したときと同じ記録になる（要件定義書 §4.7 の原則 3）。延ばした地物の番号だけを替える方法は採らない:
// 延ばした歴史の錨は延びる前の期間にも効いていて、そこでは今の id で隣と共有しているので、期間ごとに id を変えるには
// 歴史の錨を 2 本に分けることになる（原則 1）。
//
// 付け替えるのは面情報だけ（面情報と線情報は頂点を共有しない。FR-30）。頂点は足さないので、隣の辺の途中に角が乗る形
// （T 字）は変わらない。純粋。

import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { FEATURE_KIND } from '../feature';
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
import { isAreaFeature } from './vertex-remap-snap';

/** 歴史の錨の効く期間のうち、編集で新しく効くようになった部分。 */
interface CornerSlice {
  readonly featureId: FeatureId;
  readonly entry: AnchorEntry;
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  /**
   * 延長された向き。`older` は開始をより古い年へ動かした分（この歴史の錨の id は、この期間の隣の id より
   * 新しい）。`newer` は終了をより新しい年へ延ばした分（この歴史の錨の id のほうが古い）。`copy` は錨の
   * 編集で形をコピーする期間（`entry` はコピー元。{@link copiedCornerTargets}）。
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
 * 編集の前後で同じ歴史の錨（id で照合する）の有効な期間を比較し、延長された部分を返す。編集で新しく作成された
 * 歴史の錨と、編集前に無かった履歴は対象外とする（その形は編集で作成されたものであり、ここで揃える
 * 「以前からあった角」ではないため）。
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

/** 歴史の錨の面情報が引く角を、座標の鍵（{@link samePointKey}）ごとに集める。 */
function cornersOf(entry: AnchorEntry): Map<string, Map<VertexId, Vertex>> {
  const out = new Map<string, Map<VertexId, Vertex>>();
  const { features, vertices } = entry.anchor.snapshot;
  for (const feature of features) {
    if (feature.kind !== FEATURE_KIND.Leaf) continue;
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
 * 指定期間に隣と同じ座標にある角の組。錨編集では、すでに共有している角を別の番号に替えないよう、同じ番号も集める。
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

/** 頂点 id ごとに、編集の前の記録で面情報がその頂点を引いていた期間と、その座標の鍵。 */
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
 * 付け替えてよい組だけを残す。組でつながる id のまとまりごとに決める。
 *
 * - **編集の前に、同じ年に 2 つとも引かれていた id は、1 つにしない**。延ばす前から同じ座標で別々だった頂点
 *   （共有を解除した角。FR-33）は、利用者が分けたものか、前からある食い違い（B324）で、延ばしたことでできた
 *   ものではない。付け替えは全部の年の歴史の錨に及ぶので、延ばす前の期間の角まで 1 つにしてしまう。
 * - **どれかの id が、編集の前の記録で 2 つ以上の座標にあるまとまりは、付け替えない**。年によって動く頂点を
 *   別の頂点と 1 つにすると、動いた後の年の記録が、どちらの動きに付いて行くのかを決められない。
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
 * 2 つの面情報が、位置 `key` の角を別々の頂点で参照している年があるかを判定する。頂点の番号が年によって
 * 変わっていても判定できる。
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
 * 錨編集で、`source` の形を地物 `featureId` の `start` から `end` までに写すとき、隣の面情報と同じ頂点にする角（写し元の
 * 頂点 id → 隣の頂点）。付け替えるのは写す形だけで、写し元と隣の歴史の錨には書かない。
 *
 * 写し元の頂点は、ほかの年では別の位置にあってよい（形を直した年には、同じ id の頂点が動いている）。次の角は返さない。
 * - 期間のどこかで、隣がもう写し元の頂点を引いている角と、隣の頂点が 2 つ以上ある角。1 つを選ぶと、ほかとの共有が切れる。
 * - 写し元が、隣の頂点を別の位置で引いている角。1 つの輪が同じ頂点を 2 度引く（FR-32）。
 * - 期間の途中で隣の頂点が動く角・呼び名が替わる角。写した形も動かすかは決まっていない。
 * - 今の記録で、同じ年に同じ位置で別々に引かれている角。共有を解除した角（FR-33）を 1 つに戻さない。頂点の番号は年で
 *   替わるので、写し元と隣の番号の組だけでなく、この地物とその隣が、その位置で別々の頂点を引く年があるかでも見る
 *   （{@link drawnApart}）。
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
  // 1 つの位置に写し元の頂点が 2 つある（輪どうしが触れる）と 2 組になるので、位置ごとに 1 組だけのものを残す。
  const byPlace = new Map<string, CornerPair | null>();
  for (const pair of pairsIn({ featureId, entry: source, start, end, side: 'copy' }, histories, calendar)) {
    const key = samePointKey(pair.to.coordinate);
    const held = byPlace.get(key);
    if (held === undefined) byPlace.set(key, pair);
    else if (held !== null && (held.from !== pair.from || held.to.id !== pair.to.id)) byPlace.set(key, null);
  }
  const pairs = [...byPlace].filter((e): e is [string, CornerPair] => e[1] !== null && e[1].from !== e[1].to.id);
  if (pairs.length === 0) return new Map();
  const lives = livesOf(histories, new Set(pairs.flatMap(([, p]) => [p.from, p.to.id])), calendar);
  const besideCopy = (id: VertexId): Life['spans'] =>
    lives.get(id)!.spans.filter((s) => s.featureId !== featureId && intervalsOverlap(start, end, s.start, s.end, calendar));
  const renamed = new Set(
    marks
      .filter((m) => compareTime(m.at, start, calendar) > 0 && (end === null || compareTime(m.at, end, calendar) < 0))
      .map((m) => m.from),
  );
  const historyOf = new Map(histories.map((h) => [h.featureId, h]));
  const own = historyOf.get(featureId);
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
  return new Map(shareable.map(([, { from, to }]) => [from, to]));
}

/**
 * **存続期間の編集で延びた期間の角を、隣の面情報と同じ頂点にする**。`before` は編集の前の履歴、`after` は編集を
 * 当てた後の履歴、`marks` は吸着したことの記録。
 *
 * 延びた期間（{@link grownSlices}）ごとに、同じ座標で id の違う角の組を集め（{@link pairsIn}）、付け替えてよい組
 * （{@link weldable}）を、古い年の順に 1 組ずつ付け替える（`renameVertexAtSamePoint`。その座標でその id を引く全部の
 * 年の歴史の錨へ入れ、歴史の錨は増やさない）。付け替える向きは「古い側の id → 新しい側の id」: 開始を古い年へ
 * 動かした分では隣の id を延ばした地物の id へ、終了を新しい年へ延ばした分では延ばした地物の id を隣の id へ。
 * 吸着したことの記録の頂点の名前も、年ごとの呼び名に揃える（`renameInSnapMarks`）。
 *
 * 部品が書かなかった組（同じ輪が 2 つの id を両方引く・付け替え先を別の座標で持つ年がある）は、そのまま残る。
 * 何も付け替えなければ、渡された `after` と `marks` をそのまま返す。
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
  // 隣が入れ替わると、同じ角について A→B、A→C が並ぶ。実際に付け替えた番号を両側でたどり、次は B→C にする。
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
