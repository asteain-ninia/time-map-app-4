// 既にある頂点（吸着先・使い回した頂点・溶接で入った相手の頂点）が、確定の年より後ろで動く・別の頂点へ吸着し直される
// 動きを辿り（`vertexTracksAfter`）、その頂点を引く系列の後の年の錨を揃える（変わる年で錨を割る）。
//
// 追加・分割・穴あけの新しい地物、「頂点」の道具の吸着、重なりのダイアログの溶接が通る 1 本（教訓 §5.44）。
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）だけ。純粋。

import {
  createAnchorSnapshot,
  type Anchor,
  type AnchorSnapshot,
} from '../anchor';
import {
  applyPastEdit,
  effectiveEnd,
  resolveAt,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, type Feature, type PointFeature } from '../feature';
import {
  createVertex,
  createVertexStore,
  getVertex,
  type Vertex,
  type VertexStore,
} from '../vertex';
import type { WorldCoordinate } from '../coordinate';
import { quantizedEqual } from '../geometry/index';
import { repointThroughRemap, vertexIdLists, type EdgeBearingList } from './shape-neutral-vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  followsOverwrittenSnap,
  nameAfterMark,
  snapMarkApplies,
  type SnapMark,
  type TrackedName,
} from '../snap-mark';
import {
  anchorFor,
  snapshotOrEmpty,
  findHistoryContaining,
  withHistories,
  remapVertexStore,
} from './anchor-write';

/**
 * 新しい地物の錨（`[T, 終わりなし)` の 1 本）が **既存の頂点の id をそのまま持つ** とき、その頂点が T より後ろの
 * どれかの履歴の錨で本当に動くなら、新しい地物の錨もその年で割り、先の片はその頂点を動いた先の座標で持つ
 * （吸着先と一緒に動く。所有者の裁定 2026-11-08。判定と割り方は「頂点」の吸着と同じ {@link vertexTracksAfter}・
 * {@link followVertexTracksIn}）。ほかの履歴は触らない。
 *
 * 割らないと、動く年から先で同じ id の体が食い違う（開き直すと修復を聞かれ、画面ではその年の相手の頂点が
 * 元の位置に戻って見える。B154）。使うのは、追加の道具で吸着した頂点と、分けるの新しい片が使い回した元の頂点
 * （B136）。以前（2026-11-08 の裁定の前）は動く年から先を自分の頂点の id で吸着した時の座標のまま持っていた。
 *
 * `candidates` は新しい地物が引く頂点のうち、既存の id かもしれないもの（id → T の座標）。ほかの履歴に無い id は
 * 動く年が出ないので、そのまま残る。動く年が頂点ごとに違う・何度も動くときは、早い年から順に割る。純粋。
 */
export function followReusedVertices(
  series: AnchorSeries,
  featureId: FeatureId,
  candidates: ReadonlyMap<VertexId, WorldCoordinate>,
  others: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  if (candidates.size === 0) return series;
  const tracks = vertexTracksAfter(others, marks, candidates, anchorTime, calendar);
  return followVertexTracksIn(series, featureId, tracks, anchorTime, calendar);
}

/** 新しい地物の錨の頂点表から、{@link followReusedVertices} の `candidates`（id → 座標）を作る。 */
export function citedBodiesOf(anchor: Anchor): ReadonlyMap<VertexId, WorldCoordinate> {
  return new Map([...anchor.snapshot.vertices.byId.values()].map((v) => [v.id, v.coordinate]));
}

/**
 * **T に書き換えた地物が引く頂点を、ほかの記録の後の年の動きに追わせる**（所有者の裁定 2026-11-08 午後。
 * 重なりの板で削った面を相手の頂点へ揃えるとき）。板の解決は削った面の輪を相手の頂点の id で組み直して T の
 * 錨に書く（溶接）。相手の頂点が T より後ろの年に動く・別の頂点へ吸着し直されるなら、削った面もその年から
 * 一緒に動く ―― 利用者が自分で吸着したのと同じ扱い（{@link followReusedVertices} と同じ 1 本。§5.44）。
 * 以前は、後の年に動く相手の頂点は溶接せず、別の id で同じ場所に置いていたので、後の年に隙間か重なりが
 * できた。
 *
 * `after` の、`featureId` を T に含む履歴の系列に掛ける。追う頂点は、その年の錨でその地物が **この書き換えで
 * 新しく引くようになった** 頂点（`before` の T でその地物が引いていなかった id。溶接で入った相手の頂点）。
 * 元から引いていた頂点は、それを動かす・付け替える確定がその時にこの地物の記録にも配っているので、追わない。
 * 動きの列は **書き換える前の** `before` の全部の記録から採る（{@link vertexTracksAfter} の約束。書き換える前の
 * その地物自身の記録も入れる）。T に居なければ何もしない。一緒に動いた結果の重なり・自己交差は、呼ぶ側の確定の
 * 検査（重なりの板のやり直し・形の関門）が見る。純粋。
 */
export function followCitedVerticesAt(
  before: DomainProject,
  after: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const found = findHistoryContaining(after, featureId, anchorTime, calendar);
  if (found === undefined) return after;
  const { index, history } = found;
  const feature = featureAt(history, featureId, anchorTime, calendar);
  if (feature === undefined) return after;
  const prior = findHistoryContaining(before, featureId, anchorTime, calendar);
  const priorFeature = prior === undefined ? undefined : featureAt(prior.history, featureId, anchorTime, calendar);
  const citedBefore = new Set(priorFeature === undefined ? [] : referencedVertexIds(priorFeature.feature));
  const candidates = new Map<VertexId, WorldCoordinate>();
  for (const id of referencedVertexIds(feature.feature)) {
    if (citedBefore.has(id)) continue;
    const held = getVertex(feature.vertices, id);
    if (held !== undefined) candidates.set(id, held.coordinate);
  }
  const series = followReusedVertices(
    history.series,
    history.featureId,
    candidates,
    before.histories,
    before.snapMarks ?? [],
    anchorTime,
    calendar,
  );
  if (series === history.series) return after;
  return withHistories(
    after,
    after.histories.map((h, i) => (i === index ? { featureId: h.featureId, series } : h)),
  );
}

/** 履歴の `at` の錨にある地物 `featureId` と、その錨の頂点表。居なければ undefined。 */
function featureAt(
  history: FeatureHistory,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature; readonly vertices: VertexStore } | undefined {
  const effective = resolveAt(history.series, at, calendar);
  if (effective.kind !== 'present') return undefined;
  const snap = effective.entry.anchor.snapshot;
  const feature = snap.features.find((f) => f.id === featureId);
  return feature === undefined ? undefined : { feature, vertices: snap.vertices };
}

/**
 * 頂点 1 つの、T より後ろの変化点 1 つ（`start` の年から、この id をこの座標で持つ）。座標が動いただけなら `id`
 * は前と同じ。別の頂点へ付け替えられた（吸着し直された）なら `id` が変わる。
 */
interface VertexMove {
  readonly start: TimePoint;
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

/** 頂点 1 つの、T の時点の座標（`base`。id は表の鍵）と T より後ろの変化点（年の昇順。空ではない）。 */
export interface VertexTrack {
  readonly base: WorldCoordinate;
  readonly moves: readonly VertexMove[];
}

/** 追っている頂点の、ある年の姿（その年に引くべき id と座標）。 */
interface VertexState {
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

/**
 * `targets`（頂点 id → T の時点の座標）のそれぞれが **T より後ろのどれかの錨で本当に動く**（同じ id を
 * 別の座標で持つ）年と動いた先の座標、**別の頂点へ吸着し直される**年と吸着先の id・座標を、年の昇順に集める
 * （吸着先の「後の年の動き」の列。所有者の裁定 2026-11-08: 吸着した頂点は吸着先が後の年に動けばその年から先も
 * 一緒に動く。同日午後の答え: 吸着先が後の年に別の頂点へ吸着し直されてもついて行く）。吸着し直しの後は吸着先の
 * id を追う（その id がさらに動く・吸着し直されるのにも追う）。同じ座標のまま続く錨は変化点にならず、動かない
 * 頂点は結果に入らない。「頂点」で引いた吸着（G1）、追加の道具と分けるの新しい片（B154）、辺に足した頂点の吸着、
 * 重なりの板の溶接が、同じこの 1 本を使う（§5.44）。純粋。
 *
 * **吸着し直しは書き置き（`marks`。`domain/snap-mark.ts`）だけで読む**（B213。所有者の答え 2026-11-22、案 A）。
 * 書き置き「`at` の年に `from` を `to` へ吸着した」は、追っている頂点のその年の手前の id が `from` なら、その年から
 * `to` を、その年に `to` を引く記録の座標で持つ、と読む。同じ年の書き置きは確定の順にたどる（d→e のあとの e→f
 * なら f。隣り合う 2 頂点のそれぞれの吸着し直しは 1 つずつ）。行き着いた頂点をその年に引く記録が無い（吸着先が
 * 後で消えた）なら読まない（座標が決まらない）。後の年の吸着を先に確定し、後から前の年で別の角へ
 * 吸着し直した形では、離れた角への後の年の書き置きも当てる（`followsOverwrittenSnap`）。以前は記録の形（前の錨に居た頂点が消え、同じ隣に別の頂点が入った）から推し量って
 * いたが、同じ形が描き直し・頂点の削除・板の削りからも生まれ、面地物を描いた順番で結果が変わった。
 *
 * 錨ごとに、頂点表と追っている id の小さいほうを歩く（分けた片のように頂点の多い地物でも、全部の錨の頂点表を
 * 1 度ずつ見るだけで済む）。整った記録では、同じ年に同じ id を持つ履歴はどれも同じ座標を持つ（読み込みの検査が
 * 食い違いを断る）ので、年ごとに 1 つの座標に決まる。渡すのは **確定の前の** 履歴（確定で付け替えた錨は吸着した
 * 時の座標を持つので、変化点を汚す）。
 */
export function vertexTracksAfter(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  targets: ReadonlyMap<VertexId, WorldCoordinate>,
  anchorTime: TimePoint,
  calendar: Calendar,
): Map<VertexId, VertexTrack> {
  const out = new Map<VertexId, VertexTrack>();
  if (targets.size === 0) return out;
  // T より後ろの錨と書き置きを集め、年の昇順に並べる（同じ年は、錨は履歴の順、書き置きは確定の順。書き置きは
  // 年の昇順で持っているが、読み込んだファイルの並びは確かめていないので、ここでも安定に並べ直す）。
  const later: AnchorEntry[] = [];
  for (const history of histories) {
    for (const entry of history.series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) > 0) later.push(entry);
    }
  }
  const laterMarks = marks
    .filter((m) => compareTime(m.at, anchorTime, calendar) > 0)
    .sort((a, b) => compareTime(a.at, b.at, calendar));
  if (later.length === 0 && laterMarks.length === 0) return out;
  later.sort((a, b) => compareTime(a.start, b.start, calendar));

  // 追っている頂点の今の姿（T の id → 今の id と座標）と、その逆引き（今の id → T の id の列。吸着し直しで 2 つの
  // 追っている頂点が同じ id に合流することがある）。
  const current = new Map<VertexId, VertexState>();
  const byCurrent = new Map<VertexId, VertexId[]>();
  const link = (id: VertexId, origin: VertexId): void => {
    const list = byCurrent.get(id);
    if (list === undefined) byCurrent.set(id, [origin]);
    else list.push(origin);
  };
  // 追っている頂点の呼び名の来歴（T の id → 今の頂点になった年と、前の id）。印の付いた書き置きを当てるかを決める。
  const names = new Map<VertexId, TrackedName>();
  for (const [id, coordinate] of targets) {
    current.set(id, { id, coordinate });
    names.set(id, { since: anchorTime, former: new Set(), passed: new Set() });
    link(id, id);
  }
  const moves = new Map<VertexId, VertexMove[]>();
  const note = (origin: VertexId, move: VertexMove): void => {
    let list = moves.get(origin);
    if (list === undefined) {
      list = [];
      moves.set(origin, list);
    }
    list.push(move);
    const was = current.get(origin)!.id;
    current.set(origin, { id: move.id, coordinate: move.coordinate });
    if (was === move.id) return;
    const rest = (byCurrent.get(was) ?? []).filter((o) => o !== origin);
    if (rest.length === 0) byCurrent.delete(was);
    else byCurrent.set(was, rest);
    link(move.id, origin);
  };
  /** 頂点表が持つ、追っている頂点（T の id → 表にある今の id）。今の逆引きで見る。 */
  const heldIn = (store: VertexStore): Map<VertexId, VertexId> => {
    const held = new Map<VertexId, VertexId>();
    if (store.byId.size < byCurrent.size) {
      for (const v of store.byId.values()) {
        const origins = byCurrent.get(v.id);
        if (origins !== undefined) for (const origin of origins) held.set(origin, v.id);
      }
    } else {
      for (const [id, origins] of byCurrent) {
        if (getVertex(store, id) !== undefined) for (const origin of origins) held.set(origin, id);
      }
    }
    return held;
  };
  /**
   * `at` の年に `id` を引く記録の、その頂点の座標（その年に効いている錨の、地物が引いている体）。無ければ
   * undefined。書き置きが追っている頂点に当たったときだけ呼ぶ。
   */
  const citedBodyAt = (at: TimePoint, id: VertexId): WorldCoordinate | undefined => {
    for (const h of histories) {
      const r = resolveAt(h.series, at, calendar);
      if (r.kind !== 'present') continue;
      const { features, vertices } = r.entry.anchor.snapshot;
      const body = getVertex(vertices, id);
      if (body !== undefined && features.some((f) => referencedVertexIds(f).includes(id))) return body.coordinate;
    }
    return undefined;
  };
  /** `year` の直前まで効いている錨の地物が `id` を引いているか。 */
  const citedJustBefore = (year: TimePoint, id: VertexId): boolean =>
    histories.some((h) =>
      h.series.entries.some((entry, e) => {
        if (compareTime(entry.start, year, calendar) >= 0) return false;
        const end = effectiveEnd(h.series.entries, e, calendar);
        if (end !== null && compareTime(end, year, calendar) < 0) return false;
        const { features, vertices } = entry.anchor.snapshot;
        return getVertex(vertices, id) !== undefined && features.some((f) => referencedVertexIds(f).includes(id));
      }),
    );

  let i = 0;
  let k = 0;
  while (i < later.length || k < laterMarks.length) {
    const nextEntry = later[i]?.start;
    const nextMark = laterMarks[k]?.at;
    const year =
      nextEntry === undefined
        ? nextMark!
        : nextMark === undefined || compareTime(nextEntry, nextMark, calendar) <= 0
          ? nextEntry
          : nextMark;
    // 1. 同じ id の座標の変化。
    while (i < later.length && compareTime(later[i]!.start, year, calendar) === 0) {
      const store = later[i]!.anchor.snapshot.vertices;
      i += 1;
      for (const [origin, id] of heldIn(store)) {
        const now = current.get(origin)!;
        const body = getVertex(store, id)!;
        // 表記の違い（180 と -180）も変化として書き留める。後を追う地物へ同じ表記の体を写し、同じ id の体の記録を
        // 年の中で揃える（`samePointAcrossSeam` で同じ点と読むと、追う側だけ古い表記に残る。B344）。
        if (now.id === id && !quantizedEqual(body.coordinate, now.coordinate)) {
          note(origin, { start: year, id, coordinate: body.coordinate });
        }
      }
    }
    // 2. 吸着し直し: この年の書き置きを確定の順にたどり（d→e のあとの e→f は f まで）、行き着いた id を、その年に
    //    その id を引く記録の座標で持つ。途中の id（e）はその年にはもう誰も引いていない。
    const reached = new Map<VertexId, { readonly id: VertexId; readonly name: TrackedName }>();
    while (k < laterMarks.length && compareTime(laterMarks[k]!.at, year, calendar) === 0) {
      const mark = laterMarks[k]!;
      k += 1;
      for (const origin of byCurrent.get(mark.from) ?? []) {
        if (!reached.has(origin)) reached.set(origin, { id: mark.from, name: names.get(origin)! });
      }
      // この年に当てる書き置きの無い頂点も、前の年に離れた角の、先に確定してあった吸着なら当てる。
      for (const [origin, name] of names) {
        if (reached.has(origin) || !followsOverwrittenSnap(mark, name, () => citedJustBefore(year, mark.from))) continue;
        reached.set(origin, { id: mark.to, name: nameAfterMark(mark, name) });
      }
      for (const [origin, { id, name }] of reached) {
        if (id !== mark.from || !snapMarkApplies(mark, name, calendar)) continue;
        reached.set(origin, { id: mark.to, name: nameAfterMark(mark, name) });
      }
    }
    for (const [origin, { id, name }] of reached) {
      // 行き着いた先が今と同じ id なら、同じ角を持ち続けているので年は変えず、途中の呼び名だけを足す（どちらの側の角かを読む）。
      if (id === current.get(origin)!.id) {
        const held = names.get(origin)!;
        names.set(origin, { ...name, since: held.since, former: new Set([...held.former, ...name.former]) });
        continue;
      }
      const coordinate = citedBodyAt(year, id);
      if (coordinate === undefined) continue;
      note(origin, { start: year, id, coordinate });
      names.set(origin, name);
    }
  }
  for (const [origin, list] of moves) {
    const base = targets.get(origin);
    if (base !== undefined && list.length > 0) out.set(origin, { base, moves: list });
  }
  return out;
}

/** 地物が引く頂点の並び（輪ごと・線・点）。{@link vertexIdLists} に点を足したもの。 */
function citationLists(feature: Feature): readonly EdgeBearingList[] {
  if (feature.kind === FEATURE_KIND.Point) return [{ ids: [(feature as PointFeature).vertexId], closed: false }];
  return vertexIdLists(feature);
}

/** その頂点が `at` の年に持つべき id と座標（`at` 以前の最後の変化点。無ければ T の id と座標）。 */
function trackStateAt(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): VertexState {
  let out: VertexState = { id: origin, coordinate: track.base };
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    out = { id: move.id, coordinate: move.coordinate };
  }
  return out;
}

/**
 * その頂点が T から `at` の年までに持った id の列（T の id → 付け替え先の順。重複なし）。`at` より後に初めて
 * 現れる id は入れない（その id を別の吸着で先に引いている錨を、古い id へ巻き戻さないため。GPT の審査 4）。
 */
function trackIdsUntil(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): readonly VertexId[] {
  const ids: VertexId[] = [origin];
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    if (!ids.includes(move.id)) ids.push(move.id);
  }
  return ids;
}

/**
 * 錨の写しを、`at` の年の後追いの姿に揃える（{@link followVertexTracksIn} の手順 1・2 の中身）。追っている頂点
 * ごとに、(a) その年の id と違う（付け替え前の）id を引いていれば、その id をその年の id に付け替えて体を
 * その年の座標で入れる（付け替えの確定 {@link applyVertexRemapToHistories}・{@link carryShareIntoLaterAnchors} が
 * 作る形と同じ。ただし同じ輪がその年の id も引いているなら潰れるので触らない＝FR-32、`carryShareIntoLaterAnchors`
 * の `collapses` と同じ）、(b) その年の id を違う座標で持っていれば体をその年の座標にする。
 * `citedOnly` なら、地物が引いていない（体だけ残っている）頂点は触らない。変えるものが無ければ null。
 */
function alignSnapshotToTracks(
  snap: AnchorSnapshot,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  at: TimePoint,
  calendar: Calendar,
  citedOnly: boolean,
): AnchorSnapshot | null {
  const remap = new Map<VertexId, VertexId>();
  const bodies = new Map<VertexId, Vertex>();
  let cited: Set<VertexId> | undefined;
  const isCited = (id: VertexId): boolean => {
    if (cited === undefined) {
      cited = new Set<VertexId>();
      for (const f of snap.features) for (const v of referencedVertexIds(f)) cited.add(v);
    }
    return cited.has(id);
  };
  const mapped = (id: VertexId): VertexId => remap.get(id) ?? id;
  for (const [origin, track] of tracks) {
    const want = trackStateAt(origin, track, at, calendar);
    const stale = trackIdsUntil(origin, track, at, calendar).find(
      (id) => id !== want.id && getVertex(snap.vertices, id) !== undefined,
    );
    if (stale !== undefined && isCited(stale)) {
      // 同じ並びがその年の id も引いている（ここまでの付け替えで引くようになったものも含む）なら、付け替えると
      // 潰れるので触らない（GPT の審査 1）。その場合でも、下でその年の id の体は揃える（GPT の審査 2）。
      const collapses = snap.features.some((f) =>
        citationLists(f).some(({ ids }) => ids.includes(stale) && ids.some((id) => mapped(id) === want.id)),
      );
      if (!collapses) {
        remap.set(stale, want.id);
        bodies.set(want.id, createVertex(want.id, want.coordinate));
        continue;
      }
    }
    const held = getVertex(snap.vertices, want.id);
    // 体の記録を揃える所なので、表記の違い（180 と -180）も違いとして写す（B344）。
    if (held === undefined || quantizedEqual(held.coordinate, want.coordinate)) continue;
    if (citedOnly && !isCited(want.id)) continue;
    bodies.set(want.id, createVertex(want.id, want.coordinate));
  }
  if (remap.size === 0 && bodies.size === 0) return null;
  const overlaid = overlayBodies(snap.vertices, [...bodies.values()]);
  if (remap.size === 0) return createAnchorSnapshot(snap.features, overlaid);
  const features = snap.features.map((f) => repointThroughRemap(f, remap));
  // 付け替えで引かれなくなった古い id の体は剪定する（付け替えの確定と同じ `remapVertexStore`）。
  return createAnchorSnapshot(features, remapVertexStore(overlaid, [], features));
}

/** 頂点表に `bodies` を重ねる（同じ id は `bodies` が勝つ）。 */
function overlayBodies(store: VertexStore, bodies: readonly Vertex[]): VertexStore {
  return createVertexStore([...store.byId.values(), ...bodies]);
}

/**
 * **吸着先と一緒に動く**（所有者の裁定 2026-11-08。G1・B154）: 1 本の系列が引いている頂点が、`tracks` の
 * とおりに T より後ろで動くなら、系列もその年からその座標で持つ。「先に吸着してから後の年に吸着先を
 * 動かした」ときに共有頂点の移動（FR-30 の連動）が作る記録と同じ形にする:
 *
 * 1. T より後ろに始まる錨がその頂点を持っていれば、体をその年の座標に揃える（錨の id・開始・終わりは
 *    変えない）。吸着先の移動の確定が後ろの錨へ座標を引き継ぐ（`applyVertexCarryForward`）のと同じ。
 *    吸着先がその年までに別の頂点へ付け替えられていれば、id も付け替え先に替える（付け替えの確定が後ろの
 *    錨へ付け替えを持ち込む `carryShareIntoLaterAnchors` と同じ）。
 * 2. 変化点の年ごとに、その年に効いている錨がその頂点を引いていて姿（id か体）が違えば、その年で錨を割り
 *    （その年に錨が始まっていれば書き換え）、先の片はその年の id と座標で持つ。吸着先の移動の確定がその年に
 *    その id を引く全履歴へ錨を挿す（`applyMovedVerticesToHistories`）・付け替えの確定がその年に挿す
 *    （`applyVertexRemapToHistories`）のと同じ。錨の id は同じ `deriveAnchorId`。
 *
 * その頂点を引かない錨（吸着した地物自身が後の錨でその頂点を自分で別の位置に置いた＝付け替えが
 * {@link carryShareIntoLaterAnchors} で止まった先）は触らない。吸着先が後の年に終わる・消えるのは変化点に
 * ならず、最後の座標のまま続く（先に吸着していた場合と同じ）。一緒に動いた結果の重なり・自己交差は、
 * 確定の検査（重なりの板・形の関門）が見る。純粋。変化が無ければ同じ系列を返す。中身は
 * {@link alignSnapshotToTracks}。
 */
function followVertexTracksIn(
  series: AnchorSeries,
  featureId: FeatureId,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  if (tracks.size === 0) return series;
  let out = series;
  // 1. 既にある後ろの錨を、その年の姿（id と座標）に揃える。
  const entries = series.entries.map((entry) => {
    if (compareTime(entry.start, anchorTime, calendar) <= 0) return entry;
    const aligned = alignSnapshotToTracks(entry.anchor.snapshot, tracks, entry.start, calendar, false);
    return aligned === null ? entry : withEntrySnapshot(entry, aligned);
  });
  if (entries.some((e, i) => e !== series.entries[i])) out = { entries };
  // 2. 変化点の年で割る（年の昇順。早い年の片を後の年が引き継ぐ）。
  const years: TimePoint[] = [];
  for (const track of tracks.values()) for (const move of track.moves) years.push(move.start);
  years.sort((a, b) => compareTime(a, b, calendar));
  let previous: TimePoint | undefined;
  for (const year of years) {
    if (previous !== undefined && compareTime(previous, year, calendar) === 0) continue;
    previous = year;
    const at = resolveAt(out, year, calendar);
    if (at.kind !== 'present') continue;
    if (alignSnapshotToTracks(at.entry.anchor.snapshot, tracks, year, calendar, true) === null) continue;
    out = applyPastEdit(
      out,
      year,
      (effective): Anchor => {
        const base = snapshotOrEmpty(effective);
        const aligned = alignSnapshotToTracks(base, tracks, year, calendar, true) ?? base;
        return anchorFor(aligned.features, aligned.vertices, featureId, year);
      },
      calendar,
    );
  }
  return out;
}

/**
 * {@link followVertexTracksIn} を、**この確定で変わった履歴** に掛ける（`original` は確定前の根の履歴。
 * 同一性で判別するので、吸着先の面や無関係の履歴には触らない）。吸着した地物と、掴んだ頂点を共有していて
 * 付け替えられた隣が対象になる。
 */
export function followVertexTracksAcross(
  original: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  if (tracks.size === 0) return [...after];
  const before = new Map(original.map((h) => [h.featureId, h]));
  return after.map((history) => {
    if (before.get(history.featureId) === history) return history;
    const series = followVertexTracksIn(history.series, history.featureId, tracks, anchorTime, calendar);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}
