// Domain layer (U44 / 編集): 動かした頂点の **座標** を「次にその頂点が本当に動く記録」まで
// 前へ引き継ぐ（増分 3 の手直し A1。反証 #1 / GPT #1）。
//
// **なぜ要るのか。** 錨は「その時点の全体の写し」である。だから T より後ろにある錨は、
// T で動かしたはずの頂点の **古い座標** をそのまま持っている。頂点を 2 つの地物が共有して
// いるときにこれが表に出る:
//
// > 0 年で隣り合う 2 国の角（同じ頂点 id）を動かした。ところが片方の国は 1500 年にも錨を
// > 持っている。年を 1500 へ進めると、その錨が持つ **移動前の座標** が効いてしまい、
// > 一緒に動いたはずの国境がまた裂ける。
//
// 同じ `VertexId` が年によって別の場所を指すことになるので、保存し直したときの整合検査も
// 「同じ id なのに座標が違う」と言い出す。利用者から見れば「直したのに、年を進めると戻る」
// であり、増分 3 の中核（境界を共有して一緒に動く）が時間方向で成立していない。
//
// **規則**（所有者の裁定「保存は必ずいま見ている年に効く」から司令塔が導いた決定。
// 増分 2 の属性の引き継ぎ（{@link ../editing/carry-forward}）と同じ考え方であり、
// **所有者が覆せる**）:
//
// > T で頂点 V を「旧座標 → 新座標」に動かしたら、**同じ id を持つ全履歴**の T より後ろの
// > 錨を順に見て、V の座標が **旧座標と同じ点である間は新座標に書き換え**、**最初に別の点を
// > 持つ錨で止める**。止まる位置は頂点ごとに独立に決まる。
//
// **「同じ点か」は量子化の目盛りで読む**（{@link heldUnmoved}。B354）。同じ id の体は、年によって末尾の桁や
// 経度の表記（180 と -180）だけが違うことがある。分割は作り直した頂点の体を目盛りに揃えるが、後ろの錨は名前だけ
// 新しい id に替えて記録の体（目盛りの外のこともある）を残す。データ整合性チェックはこれを同じ座標と読むので、
// ここがビットで比べて「動いた」と読むと、その錨だけ旧座標に残り、動かした後に同じ年の同じ id の座標が食い違う。
//
// **止まる年は頂点ごとに全部の履歴で 1 つ**（{@link limitCarriesAcrossHistories}）。読み込みの検査は
// 同じ年の同じ id の座標が履歴の間で違うことを断るので、ある履歴だけ先に止めてはいけない。その錨に
// 頂点が無いことは「動いた」ではないので、飛ばして先へ進む。無い錨で打ち切っていた頃は、いったん
// 参照を外して同じ id を元の座標で引き直した面の後の年に旧座標が残り、引き続けている隣は新座標に
// なって食い違った（GPT の審査が指摘し、普通の面の移動でも再現した）。
//
// 動いた区間が終わって旧座標に戻る記録があり、**新座標を持ち続ける履歴が戻った年にも効いている**
// ときは、戻った年から引き継ぎを再開する（先読み審査 範囲2・軽い指摘1）。再開しないと、戻った年の
// 錨だけ旧座標に残り、隣は新座標のままなので、もとから食い違っていた区間が終わった後の年に新しい
// 食い違いができ、確定の関門がその年を理由に移動を断っていた。逆に、新座標を持ち続ける履歴が
// 居なければ再開しない。戻る記録は記録された移動であり、再開で書き換えるとそれを上書きする。
// 動いたまま戻らない頂点は今までどおり止まったままにする。
//
// つまり「意図しない巻き戻し」だけを消し、「本当に動かした記録」は 1 つも壊さない。
// 書き換えた錨が何本あっても **1 回の操作＝1 つの取り消し単位**である（この module は
// 系列を丸ごと作り替えて返すので、呼び出し側の 1 コマンドに収まる）。
//
// **T の時点に存在しない履歴も見る。** 隣の国が 1500 年から現れる場合、その履歴は 0 年では
// 「居ない」ので、いまの `applyMovedVerticesToHistories` は黙って読み飛ばしていた。だが
// 1500 年の錨は移動前の座標を持っているので、そこで境界が裂ける ―― 反証 #1 が捕まえたのは
// まさにこの経路である。だから走査は「T より後ろの錨を持つ全履歴」を対象にする。
//
// 純粋（I/O・時計・乱数なし）。時刻比較は U02 の `compare` 1 本を通す（教訓 5.16）。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { coordinatesEqual, type WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam } from '../geo/seam';
import type { VertexId } from '../ids';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { referencedVertexIds } from '../feature';
import { createVertex, createVertexStore, forEachHeldVertex, getVertex, type Vertex } from '../vertex';
import { repointThroughRemap } from './vertex-repoint';
import { collapsesOnRepoint } from './shape-neutral-vertex';

/**
 * 引き継ぎの材料 1 件: **移動前の座標**（旧値）と **移動後の頂点**（新値）。
 * 旧値は「T の直前で効いていた体」であり、これと同じ点を持つ錨だけを書き換える（{@link heldUnmoved}）。
 */
export interface MovedVertexCarry {
  readonly id: VertexId;
  readonly before: WorldCoordinate;
  readonly after: WorldCoordinate;
  /**
   * どれかの履歴でこの頂点が本当に動く、いちばん早い年。この年から先の錨は書き換えない
   * （{@link limitCarriesAcrossHistories} が決める）。無ければ履歴の中で動くまで進む。
   */
  readonly until?: TimePoint;
  /**
   * 動いた区間が終わり、どの履歴でも旧座標（か頂点の無い記録）に戻る年。あればこの年から
   * 引き継ぎを再開する（{@link limitCarriesAcrossHistories} が決める）。
   */
  readonly resumeAt?: TimePoint;
  /**
   * 付け替え方式（頂点不変化の後半）: 動いた角に発行した **新しい番号の頂点**。
   * あれば、後の錨では旧番号の体の座標を書き換える代わりに、旧番号を引く地物を
   * 全部この新しい番号へ付け替え、引く地物が残らなければ旧番号の体を落とす。
   * 無ければ従来どおり旧番号の体を `after` へ書き換える。呼び出し側が新しい番号を
   * 発行するようになるまでは、どちらの方式の材料も混ざってよい。
   */
  readonly repointTo?: Vertex;
  /**
   * B459: 新規採番ではなく既存の吸着先へ付け替える。畳めない並びでは、この系列の引き継ぎも止める。
   * 通常の移動で発行する repointTo とは別物。吸着の書き置きは finishSnap が 1 件だけ残す。
   */
  readonly snapTo?: Vertex;
}

/**
 * 移動した頂点の一覧（提案が運ぶ新しい体）と、移動前の体の対応表から、引き継ぎの材料を作る。
 * **旧値が引けない頂点は材料にしない**（比較する相手が無いので、書き換えてよい根拠が無い）。
 * 座標が動いていない頂点も外す（属性だけの保存で系列を触らないのと同じ理由）。
 *
 * ここの比べは「記録の体が変わるか」で、ビットまで見る（{@link heldUnmoved} の「同じ点か」とは別の問い）。
 * 表記だけが変わる移動（経度 180 から -180、目盛りの外から目盛りの上）も材料にして、後ろの錨の体を同じ表記に揃える。
 * 材料にしないと、T の錨だけが新しい表記になり、後ろに錨を持つ履歴と持たない履歴とで、同じ年の同じ id の体の
 * 表記が割れる（B344）。
 */
export function movedVertexCarries(
  movedVertices: readonly Vertex[],
  beforeBodies: ReadonlyMap<VertexId, WorldCoordinate>,
  movedVertexRenames?: ReadonlyMap<VertexId, VertexId>,
): readonly MovedVertexCarry[] {
  // 付け替え方式では `movedVertices` の体は新しい番号で、`beforeBodies` は旧番号で
  // 引く。材料の `id` は旧番号（後の錨で探す番号）で、新しい番号の体は `repointTo`。
  const oldIdOf = new Map<VertexId, VertexId>();
  if (movedVertexRenames !== undefined) {
    for (const [from, to] of movedVertexRenames) oldIdOf.set(to, from);
  }
  const out: MovedVertexCarry[] = [];
  for (const v of movedVertices) {
    const oldId = oldIdOf.get(v.id);
    const before = beforeBodies.get(oldId ?? v.id);
    if (before === undefined) continue;
    if (coordinatesEqual(before, v.coordinate)) continue;
    out.push(
      oldId === undefined
        ? { id: v.id, before, after: v.coordinate }
        : { id: oldId, before, after: v.coordinate, repointTo: v },
    );
  }
  return out;
}

/**
 * 後ろの錨が持つ体 `held` が、移動前の体 `before` から動いていないか。止まる年を決める所
 * （{@link limitCarriesAcrossHistories}）と書き換える所（{@link walkVertexCarryForward}）が同じ 1 本を使う
 * （別々の比べにすると、止まる年が履歴ごとに割れる）。
 *
 * 同じ点かは {@link samePointAcrossSeam} で読む（経度を畳み、量子化の目盛りに揃えて比べる）。データ整合性チェックが
 * 同じ座標と読む組（`quantizedEqual`）は、ここでも必ず「動いていない」になる。ビットまで同じ体は
 * `samePointAcrossSeam` が目盛りを通さずに答える（ほとんどの錨はこちら。各系列 10 錨・材料 2,615 件の規模で回る）。
 */
function heldUnmoved(held: WorldCoordinate, before: WorldCoordinate): boolean {
  return samePointAcrossSeam(held, before);
}

/**
 * 頂点ごとの止まる年を、**全部の履歴を見て** 決める。`T` より後ろの錨で旧座標と別の点（{@link heldUnmoved}）を
 * 持つ最初の年が、その頂点の止まる年になる。履歴ごとに止まる年が違うと、同じ年の同じ id の座標が食い違う
 * （読み込みの `VertexCoordinateDivergence`）。
 *
 * 渡すのは **編集の前の** 履歴。
 */
export function limitCarriesAcrossHistories(
  allSeries: readonly AnchorSeries[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): readonly MovedVertexCarry[] {
  if (carries.length === 0) return carries;
  const byId = new Map<VertexId, MovedVertexCarry>(carries.map((c) => [c.id, c]));
  // 頂点ごとに、旧座標と別の点を持つ錨が効く区間（動いた区間）と、旧座標を持つ錨が
  // 効く区間を集める。後者は再開の条件（新座標を持ち続ける履歴が居るか）に使うので、
  // 確定の年に効いている錨も入れる。
  const movedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  const unmovedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  for (const series of allSeries) {
    series.entries.forEach((entry, i) => {
      // 錨の頂点表と材料の小さいほうを回す（各系列 10 錨・材料 2,615 件で、回すだけで 1,800 万回になっていた）。
      forEachHeldVertex(entry.anchor.snapshot.vertices, byId, (carry, held) => {
        const end = effectiveEnd(series.entries, i, calendar);
        if (heldUnmoved(held.coordinate, carry.before)) {
          const spans = unmovedSpans.get(carry.id) ?? [];
          spans.push({ start: entry.start, end });
          unmovedSpans.set(carry.id, spans);
          return;
        }
        if (compare(entry.start, baseTime, calendar) <= 0) return;
        const spans = movedSpans.get(carry.id) ?? [];
        spans.push({ start: entry.start, end });
        movedSpans.set(carry.id, spans);
      });
    });
  }
  if (movedSpans.size === 0) return carries;
  return carries.map((carry) => {
    const spans = movedSpans.get(carry.id);
    if (spans === undefined) return carry;
    spans.sort((a, b) => compare(a.start, b.start, calendar));
    const until = spans[0]!.start;
    // 最初の動いた区間が、重なる・続く区間と合わせて終わる年が再開の年。終わりが無ければ再開しない。
    let resumeAt: TimePoint | null = spans[0]!.end;
    for (const span of spans.slice(1)) {
      if (resumeAt === null) break;
      if (compare(span.start, resumeAt, calendar) > 0) break;
      if (span.end === null || compare(span.end, resumeAt, calendar) > 0) resumeAt = span.end;
    }
    if (resumeAt === null) return { ...carry, until };
    // 再開するのは、止める規則のままでも新座標を持ち続けて再開の年に効いている錨が
    // あるときだけ。旧座標を持つ錨で、開始が止まる年より前（確定の年に効く錨を含む）
    // かつ効く終わりが再開の年より後か終わり無しのものが、その証拠になる。そういう
    // 錨は書き換えられて新座標を持ち、再開の年にも効いている。証拠が無ければ、
    // 戻る記録は記録された移動としてそのまま残す。
    const keepsNewCoordinate = (unmovedSpans.get(carry.id) ?? []).some(
      (span) =>
        compare(span.start, until, calendar) < 0 &&
        (span.end === null || compare(span.end, resumeAt, calendar) > 0),
    );
    return keepsNewCoordinate ? { ...carry, until, resumeAt } : { ...carry, until };
  });
}

/**
 * 引き継ぎの歩き方（{@link vertexCarryForwardTargets} と {@link applyVertexCarryForward}
 * が **同じ 1 つ**を使う、教訓 5.29）。`visit` には書き換える錨と、その錨で書き換える
 * 頂点の一覧を渡す。
 */
function walkVertexCarryForward(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
  visit: (entry: AnchorEntry, applicable: readonly MovedVertexCarry[]) => void,
): void {
  if (carries.length === 0) return;
  // 表は、より新しい年の錨がある系列でだけ作る。全部の系列をここへ通すので、頂点の多い面の移動では表を作る時間が
  // 確定の計算の区切り 1 つの長さをほぼ決める。
  let carrying: Map<VertexId, MovedVertexCarry> | undefined;

  entries.forEach((entry, i) => {
    // 「T より後ろ」だけ。T ちょうどの錨は移動そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) return;
    const applicable: MovedVertexCarry[] = [];
    const left = (carrying ??= new Map(carries.map((c) => [c.id, c])));
    // この錨が持っていない頂点は見ない。動いたわけではないので、後の錨へ進む。
    forEachHeldVertex(entry.anchor.snapshot.vertices, left, (carry, held) => {
      if (!heldUnmoved(held.coordinate, carry.before)) {
        // **ここでその頂点が本当に動いている。** 意図しない巻き戻しではなく記録された歴史
        // なので、この錨は書き換えない。旧座標に戻る年があれば、その先で再開するので材料は残す。
        if (carry.snapTo !== undefined || carry.resumeAt === undefined) left.delete(carry.id);
        return;
      }
      if (carry.snapTo !== undefined) {
        const { features } = entry.anchor.snapshot;
        // 同じ輪・線が吸着先も引く錨で止める。付け替えられない旧番号の体は決して動かさない。
        if (features.some((f) => collapsesOnRepoint(f, carry.id, carry.snapTo!.id))) {
          left.delete(carry.id);
          return;
        }
        if (!features.some((f) => referencedVertexIds(f).includes(carry.id))) return;
      }
      // ほかの履歴でこの頂点が本当に動く区間の中の錨は書き換えない。ただし、その区間が終わって
      // 旧座標に戻る年まで効く錨は書き換える（戻った年から隣と座標が合う。区間の中では、もとから
      // 食い違っていた座標が旧座標から新座標に変わるだけ）。
      if (carry.until !== undefined && compare(entry.start, carry.until, calendar) >= 0) {
        if (carry.resumeAt === undefined) {
          left.delete(carry.id);
          return;
        }
        const end = effectiveEnd(entries, i, calendar);
        if (compare(entry.start, carry.resumeAt, calendar) < 0 && end !== null && compare(end, carry.resumeAt, calendar) <= 0) {
          return;
        }
      }
      applicable.push(carry);
    });
    if (applicable.length > 0) visit(entry, applicable);
  });
}

/**
 * その移動が **書き換える先の錨** を古い順に返す（画面が「どこまで効いたか」を言うための
 * 材料）。空なら「この移動はこの年より後ろに触らない」。
 */
export function vertexCarryForwardTargets(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): readonly AnchorEntry[] {
  const out: AnchorEntry[] = [];
  walkVertexCarryForward(entries, baseTime, carries, calendar, (entry) => {
    out.push(entry);
  });
  return out;
}

/**
 * 引き継ぎを実際に適用した系列を返す（入力は変えない）。書き換えが 1 本も無ければ
 * **入力をそのまま返す**（同一性を保つので、呼び出し側の memo が無駄に外れない）。
 *
 * 書き換えるのは **その錨の写しの中身だけ**である（従来方式は頂点表の体、
 * 付け替え方式は地物の参照と頂点表の体）。開始/終了・錨 ID は動かさない。
 */
export function applyVertexCarryForward(
  series: AnchorSeries,
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): AnchorSeries {
  const rewrites = new Map<AnchorEntry, readonly MovedVertexCarry[]>();
  walkVertexCarryForward(series.entries, baseTime, carries, calendar, (entry, applicable) => {
    rewrites.set(entry, applicable);
  });
  if (rewrites.size === 0) return series;

  let changed = false;
  const entries = series.entries.map((entry) => {
    const applicable = rewrites.get(entry);
    if (applicable === undefined) return entry;
    const snapshot = entry.anchor.snapshot;
    const replacement = (c: MovedVertexCarry): Vertex | undefined => c.snapTo ?? c.repointTo;
    const plain = applicable.filter((c) => replacement(c) === undefined);
    // 付け替え方式の守り: 付け替え先の新しい番号の体がその錨に既に別の点で
    // ある場合は、その錨ではその頂点の付け替えをせず旧番号のまま残す
    // （既にある体の座標を上書きしない。remapVertexStore の決まりと揃える）。
    // 吸着は新規採番と異なり、後の年で既に吸着先の体があってもそれを保って共有する。
    const repointing = applicable.filter((c) => {
      const target = replacement(c);
      if (target === undefined) return false;
      const held = getVertex(snapshot.vertices, target.id);
      return c.snapTo !== undefined || held === undefined || samePointAcrossSeam(held.coordinate, c.after);
    });
    if (plain.length === 0 && repointing.length === 0) return entry;

    let features = snapshot.features;
    if (repointing.length > 0) {
      const remap = new Map<VertexId, VertexId>(
        repointing.map((c) => [c.id, replacement(c)!.id]),
      );
      features = snapshot.features.map((f) => repointThroughRemap(f, remap));
    }
    const cited = new Set<VertexId>();
    for (const f of features) for (const id of referencedVertexIds(f)) cited.add(id);

    const bodies = new Map(snapshot.vertices.byId);
    for (const c of repointing) {
      // 旧番号を引く地物が残っていなければ旧番号の体を落とす（対象の旧番号だけ。
      // pruneVertexStore は対象でない引かれていない体まで落とすので使わない）。
      // 残っていれば体は残す（起きないはずの形だが、黙って落とすより検査で
      // 見つかる形にする）。新しい番号の体は、付け替えた地物が引く錨にだけ入れる。
      if (!cited.has(c.id)) bodies.delete(c.id);
      const target = replacement(c)!;
      if (cited.has(target.id) && !bodies.has(target.id)) {
        bodies.set(target.id, target);
      }
    }
    for (const c of plain) bodies.set(c.id, createVertex(c.id, c.after));
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(features, createVertexStore([...bodies.values()])),
    );
  });
  return changed ? { entries } : series;
}
