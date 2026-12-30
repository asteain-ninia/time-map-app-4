// 形が残る頂点の削除を、同じ地物のより新しい年の歴史の錨へ引き継ぐ（B654。所有者の決定 2026-12-25。技術方針 §6.22）。
//
// 歴史の錨はその年の全体の写しなので、T より新しい年の錨は、T で削除したはずの頂点の写しを持っている。削除が T の錨しか
// 書き換えないと、次の錨の年から頂点が戻る（1300 年に改名した後、1100 年で角を削除すると、1300 年から角が戻る）。
// 頂点の移動（`vertex-carry-forward.ts`）と辺への頂点の追加（`shared-edge-insert.ts`）はより新しい年の錨へ届くので、
// 削除だけが操作の順で地図を変えていた。
//
// 決まり（頂点の移動と同じで、止まる所は頂点ごとに決まる）:
//   - 見るのは、削除した地物の自分の歴史と、その地物の直轄領の歴史の、T より新しい年の錨だけ。直轄領は、下位領域を描いた年に
//     国の土地の残りを写した記録で、国の同じ頂点を持つ（B683）。年の順に 1 本の記録として見る。ほかの地物の記録は変えない（隣が同じ頂点を
//     引いていても、T の削除と同じに、選んだ地物からだけ外す。境の途中の一直線上の共有頂点だけは
//     `shared-vertex-delete.ts` が隣からも外す）。
//     T に直轄領だけの国を直したときは、形の記録を持つ直轄領の歴史に、国が 1 枚の面へ戻る年からの国の錨を合わせて見る。
//   - その錨の地物が頂点を引いていなければ、飛ばして次の錨へ進む（動いたわけではない）。
//   - 下位領域は書き換えないので、直轄領からは、外しても国の中に誰の土地でもない所や重なる所ができないときだけ外す。次の
//     どれかなら外さない（見るのは、その錨の効く年の全部の、同じ国の下にあるすべての階層の面情報）。
//       a. 下位領域が、外す頂点（なくなった輪なら、その輪の頂点のどれか）と同じ点に頂点を持つ。番号は違ってもよい。
//       b. 外して増減する土地（頂点とその両隣の三角形か、なくなった輪の中）に、下位領域の土地が重なる。頂点を外した後の辺の途中に、
//          下位領域の頂点が乗るときも同じ。
//       c. 頂点の隣が、下位領域が国の辺の途中に触れる点である（国の角を外したときと、増減する土地が違う）。
//          見分け方は {@link isTouchPointOn}。
//       d. 直轄領の輪が新しく自分と交わる。または、残っている穴が外周の外へ出る・飛び地どうしが重なるなど、輪の入れ子が新しく崩れる。
//   - 次の錨では、その頂点を外さず、そこから先の錨も見ない（その頂点はその錨から先に残る）。直轄領が 2・3 と、上の
//     a〜d で止まるときは、直轄領だけが止まり、国自身の錨へは引き継ぐ。国が 1 枚の面に戻った年より先の直轄領は、その面の形から
//     作った記録なので、また引き継ぐ。
//       1. 頂点を T の直前の座標と別の点に持つ錨（利用者がその年に動かした記録。原則 4）。ほかの頂点だけが動いた錨・
//          名前だけが違う錨には反映する。
//       2. 外すと地物が成り立たなくなる錨（線が 2 点未満・外周が 3 点未満）と、T では消えなかった輪が消える錨。
//          T に無かった地物や輪の消滅を、より新しい年に起こすことは、この引き継ぎではしない。
//       3. 外すと、その錨の効く年のどこかで新しい T 字（ほかの面情報の頂点が、頂点の無い辺の途中に乗る形）ができる錨。
//          その年から隣がその点を角に持つ・その点に別の頂点を持つ、など。境は共有頂点でつながったままにする。
//   - 外し方は T と同じ 1 本（`edit-ops.ts` の `deleteVertex`）で、T で外した輪と同じ id の輪から外す。
//   - その id の輪がその頂点を引いていない錨では、その頂点を引く、種類（領土・穴）が同じで、T で外した輪と囲む所が重なる
//     輪から外す（B684）。1 つの輪が 2 つに分かれると、元の id は片方の輪だけが持つので（`promotion/ring-identity.ts`）、
//     分かれた年と分かれていない年の間では、同じ土地の輪でも id が違うことがある。角を共有するだけで別の土地を囲む輪と、
//     T の削除の後もその頂点を引いている輪（同じ id）からは外さない。
//   - id の違う領土の輪が、利用者がその年に新しく描いた飛び地なら、頂点を外さず、そこから先の錨も見ない（原則 4。
//     {@link drawnByUser}）。次のどれかなら、元の土地が分かれた片と読んで外す。どれでもなければ、描いた飛び地と読む。
//       1. 元の土地から引き継いだ頂点が 2 つ以上ある。数えるのは、T までにこの地物が引いた頂点と、T より新しい年に T の輪と
//          同じ id の輪が引いた頂点。
//       2. 元の土地の中に収まり、引き継いでいない角が全部、元の輪の辺の途中に乗るか、ほかの面情報も引く頂点である。
//          重なりの解決・分割・穴あけは土地を削るだけなので、アプリが作る角は、削る線と元の輪の交点か、削る線の角になる。
//       3. T より新しい年に広げた土地から、ほかの面情報に渡した所だけを除いた残りである（{@link leftByCession}。B997）。
//          この地物の 1 つ古い年の記録の土地から、この錨の年のほかの面情報の土地を引いた残りを、この錨がどこも手放して
//          おらず、残りの片の 1 つがこの輪とちょうど同じ所を囲み、その片が、1 つ古い年の記録でこの頂点を外した輪から
//          切り離されているとき。形が同じだけでは、より古い年に描いた飛び地の写しも残りの片に当たる。アプリが角を隣の
//          頂点に替えると、描いた飛び地がこの頂点を途中の年から引く。
//       4. より古い年の錨で、3 の決まり（1 つ古い年の記録が T の錨なら、T の直前の土地で見る）に当たる片から
//          この頂点を外してあり、その片と同じ id の輪である。ほかの頂点だけが動いた錨と同じに外す。1・2 だけに当たる輪は、
//          描いた飛び地と読み違えていることがあるので、同じ id でも外し続けない。
//     国の記録と直轄領の記録は、合わせて 1 つの地物の記録と読む（引き継いだ頂点は両方から集め、「ほかの面情報」にはどちらも
//     数えない）。直轄領に描いた飛び地で止まるときは、頂点を動かした錨と同じに、国自身の錨にも引き継がない。
//     3・4 で外した材料は、その錨から先では、外すと輪が壊れるか、ほかの面情報との新しい重なりができる錨で止める
//     （{@link breaksRings}・{@link growsOverOthers}）。確定の手続きに断らせると、角を残せば通る削除が通らなくなる。
//     記録には、輪をだれが作ったかの欄が無い。元の頂点を 2 つ使って描いた飛び地は、1 と見分けられないので外す。
//   - **T で穴・飛び地がなくなったら、頂点ごとではなく、同じ輪（輪の id）を丸ごと外すか、1 点も変えずに残す**（B670。
//     所有者の決定 2026-12-26）。頂点の番号と座標（世界を一周する輪は内側の極も）が T の直前の輪と全部同じ（写しのまま）なら外す。違う（利用者がその年に
//     頂点を追加・削除・移動して描き直した形）なら、その形のまま残して止まる。頂点ごとに外すと、残りの頂点で、利用者が
//     描いていない形ができる。一緒に消える中の飛び地も同じに比べる。輪の無い錨は飛ばし、2 に当たる錨（その輪しか残って
//     いない・T に無かった飛び地が中にある）でも、輪を元のまま残して止まる。輪の id が違っても、写しのままの輪があれば
//     それを外す（2 つに分かれた輪を年ごとに組み直すと、片の id は年ごとに違う）。写しのままの輪も同じ id の輪も無く、上の
//     決まりで同じ土地を囲むと読む輪があれば、描き直した形として止まる。
//
// 形の変わった錨に新しい重なり・自己交差・穴のはみ出しができるかは、ここでは見ない。確定の手続きが、参照の変わった錨を
// 編集の前と比べて見る（頂点の移動を引き継いだ錨と同じ扱い: 重なりは重なりの解決で止まり、輪の傷は確定しない）。
//
// 純粋。変わらない錨・系列は同じ参照のまま返す。

import { createAnchorSnapshot } from '../anchor';
import { intersectIntervals, overlapsAny, type TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { alignMultiPolygon, samePointAcrossSeam, samePointKey } from '../geo/seam';
import { grownFlaw, NO_FLAWS, ringCoordinates, ringFlaws, type RingFlaws } from '../geometry/ring-flaws';
import { locatePointInMultiPolygon, POINT_LOCATION, ringIsCollinear } from '../geometry/predicates';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId, RingId, VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { createTerritoryRing, RING_KIND, type Ring } from '../ring';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';
import { landOfShape, landPieces, landsShareLand, landWithin, sameLand, subtractLand, type Land } from '../promotion/land';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { insideOfRing } from '../promotion/ring-identity';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';
import { circlingRingFlaws } from '../world-ring/recorded-shape';
import { citationsDropped } from './anchor-write';
import { deleteVertex, deleteVertices, deleteWholeRing } from './edit-ops';
import { BoxBuilder, newTJunctionWithin, snapshotNearRegion, type Box } from './rewrite-breaks';
import { rewriteScopeOf } from './shape-neutral-vertex';

/**
 * 引き継ぎ情報 1 件: T で削除した頂点と、T の直前に有効だった座標、T での外し方。同じ頂点を 2 つの輪が参照する
 * 面情報（外周と穴が 1 点で触れる形）では、輪ごとに 1 件ずつ作成する。
 */
export interface DeletedVertexCarry {
  readonly id: VertexId;
  /** T の直前に効いていた座標。これと同じ点を持つ錨からだけ外す。 */
  readonly before: WorldCoordinate;
  /** 面情報で、T で頂点を外した輪。点情報・線情報には無い。 */
  readonly ring?: RemovedFromRing;
}

/** T で頂点を外した輪。より新しい年の錨で、頂点を外す輪を探す手がかり。 */
export interface RemovedFromRing {
  readonly id: RingId;
  readonly kind: Ring['kind'];
  /** T で外した頂点。 */
  readonly vertexIds: readonly VertexId[];
  /** T の直前の、その輪の形。 */
  readonly outline: RingOutline;
  /** T の直前に、その輪が囲んでいた所。読めなければ undefined。 */
  readonly inside: () => Land | undefined;
  /** T の直前の、この地物の全部の輪と頂点。 */
  readonly was: ShapeAt;
  /** 点が、T の直前のその輪の辺の途中に乗るか。 */
  readonly onEdge: (p: WorldCoordinate) => boolean;
  /** T の削除の後も、外した頂点を引いている輪。 */
  readonly stillCiting: ReadonlySet<RingId>;
  /** T の削除の後の地物の、全部の輪。 */
  readonly left: ReadonlySet<RingId>;
}

/** ある年の地物 1 つの形。 */
interface ShapeAt {
  readonly feature: Feature;
  readonly vertices: VertexStore;
}

/** 輪 1 つの形: 頂点の番号と座標（体が引けない頂点は undefined）の並びと、世界を一周する輪なら内側の極。 */
interface RingOutline {
  readonly points: readonly { readonly id: VertexId; readonly coordinate: WorldCoordinate | undefined }[];
  readonly circlingSide: Ring['circlingSide'];
}

/** 引き継ぎ情報 1 件: T の削除でなくなった穴・飛び地。より新しい年の錨からも、コピーのままなら丸ごと外す（B670）。 */
export interface VanishedRingCarry {
  readonly vanished: RemovedFromRing;
  /**
   * T の削除で消えたすべての輪（穴の中の飛び地も）の、T の直前の形。より新しい年の錨で、これ以外の輪やこれと異なる
   * 形の輪が消える場合は反映しない。
   */
  readonly before: ReadonlyMap<RingId, RingOutline>;
}

export type DeletedCarry = DeletedVertexCarry | VanishedRingCarry;

/** 頂点 `ids` の座標。引けない頂点は飛ばす。 */
const coordinatesOf = (ids: readonly VertexId[], store: VertexStore): readonly WorldCoordinate[] =>
  ids.flatMap((id) => getVertex(store, id)?.coordinate ?? []);

const outlineOf = (ring: Ring, store: VertexStore): RingOutline => ({
  points: ring.vertexIds.map((id) => ({ id, coordinate: getVertex(store, id)?.coordinate })),
  circlingSide: ring.circlingSide,
});

/**
 * 2 つの輪の形が、頂点の番号・座標・内側の極のすべてで同じかを判定する。体を取得できない頂点があれば、
 * 比べられないので異なるとみなす。
 */
const sameOutline = (a: RingOutline, b: RingOutline): boolean =>
  a.circlingSide === b.circlingSide &&
  a.points.length === b.points.length &&
  a.points.every((p, i) => {
    const q = b.points[i]!;
    return (
      p.id === q.id &&
      p.coordinate !== undefined &&
      q.coordinate !== undefined &&
      samePointAcrossSeam(p.coordinate, q.coordinate)
    );
  });

const ringsOf = (feature: Feature): readonly Ring[] => (feature.kind === FEATURE_KIND.Leaf ? feature.shape.rings : []);

/** 地物の輪のうち、頂点 `ids` のどれかを引いている輪。 */
const ringsCiting = (feature: Feature, ids: readonly VertexId[]): readonly Ring[] =>
  ringsOf(feature).filter((r) => ids.some((id) => r.vertexIds.includes(id)));

/** T で輪 `ring` から頂点 `vertexIds` を外したことの手がかり。`after` は、T の削除の後の地物。 */
const removedFrom = (ring: Ring, vertexIds: readonly VertexId[], was: ShapeAt, after: Feature): RemovedFromRing => ({
  id: ring.id,
  kind: ring.kind,
  vertexIds,
  outline: outlineOf(ring, was.vertices),
  inside: () => insideOfRing(ring, was.vertices.byId),
  was,
  onEdge: (p) => midEdgeIndexOnRing(p, ring, was.vertices) >= 0,
  stillCiting: new Set(ringsCiting(after, vertexIds).map((r) => r.id)),
  left: new Set(ringsOf(after).map((r) => r.id)),
});

/**
 * より新しい年の錨の輪 `rings` のうち、T の輪 `from` と id が異なっても同じ土地を囲むとみなす輪（このモジュール冒頭の
 * 規則）。1 つの輪が分かれた部分どうしが頂点で触れていると、2 つ以上になる。T で外した頂点を参照していない輪は、T の
 * 削除の後には無い id の輪だけを確認する（なくなった飛び地を囲む外周は、同じ土地の輪ではない）。
 */
const ringsOnSameLand = (rings: readonly Ring[], from: RemovedFromRing, store: VertexStore): readonly RingId[] =>
  rings
    .filter((r) => {
      if (r.kind !== from.kind || from.stillCiting.has(r.id)) return false;
      if (from.left.has(r.id) && !from.vertexIds.some((id) => r.vertexIds.includes(id))) return false;
      const [was, now] = [from.inside(), insideOfRing(r, store.byId)];
      return was !== undefined && now !== undefined && landsShareLand(was, now);
    })
    .map((r) => r.id);

/** 錨の輪が、元の土地が分かれた片か、利用者が描いた飛び地かを見分ける材料。 */
interface RingOrigin {
  /** 元の土地から引き継いだと数える頂点（このモジュールの頭の決まり）。`ringId` は、T で頂点を外した輪。 */
  readonly inherited: (ringId: RingId) => ReadonlySet<VertexId>;
  /** ほかの面情報が、どれかの年に引く頂点か。 */
  readonly citedByOthers: (id: VertexId) => boolean;
  /**
   * 1 つ古い年に頂点 `id` を引いていた、T の輪 `from` か `pieces` のどれかから、ほかの面情報に渡した所を除いた残りの
   * 片か（{@link leftByCession}）。
   */
  readonly leftByCession: (ringId: RingId, id: VertexId, from: RemovedFromRing, pieces: ReadonlySet<RingId>) => boolean;
}

/** 元の土地が分かれた片として頂点を外した輪の記録。より新しい年の錨へ順に進む間、書き足す。 */
interface PieceTrail {
  /** 材料ごとの、頂点を外した片のうち、切り離されたと確かめた（{@link leftByCession}）ものの id。 */
  readonly rings: Map<DeletedCarry, Set<RingId>>;
  /** このモジュールの頭の 3・4 で外した材料。輪が壊れるか、新しい重なりができる錨で止める。 */
  readonly guarded: Set<DeletedCarry>;
}

/**
 * 地物 `featureId` と同じ土地の記録を持つ地物の番号: 自身と、直轄領と国の間であれば相手も含む。直轄領は国の土地の
 * 残りを写した記録なので、国の頂点を参照していても「ほかの面情報」ではない。
 */
const recordsOfSameLand = (histories: readonly FeatureHistory[], featureId: FeatureId): ReadonlySet<FeatureId> =>
  new Set([featureId, ...histories.flatMap(({ featureId: owner, series }) => series.entries.flatMap(({ anchor }) =>
    anchor.snapshot.features.flatMap((f) => {
      if (f.id !== owner || f.parentId === undefined || !isDirectDomainLeaf(f)) return [];
      return f.parentId === featureId ? [f.id] : f.id === featureId ? [f.parentId] : [];
    })))]);

/** 地物の土地。面情報でないか、形が読めなければ undefined。 */
const landOf = ({ feature, vertices }: ShapeAt): Land | undefined =>
  feature.kind === FEATURE_KIND.Leaf ? landOfShape(feature.shape, vertices) : undefined;

/** 錨 `entry` の、地物 `id` の土地（{@link landOf}）。 */
function landIn({ anchor: { snapshot } }: AnchorEntry, id: FeatureId): Land | undefined {
  const own = snapshot.features.find((f) => f.id === id);
  return own && landOf({ feature: own, vertices: snapshot.vertices });
}

/** 土地 `land` の外接矩形。世界を一周する輪があれば undefined（絞り込まない）。 */
function regionOf(land: Land): Box | undefined {
  if (land.kind === 'world') return undefined;
  const region = new BoxBuilder();
  for (const point of land.shape.flat(2)) region.add(point);
  return region.box();
}

/**
 * 地物 `owner` の錨 `entry` の輪が、1 つ古い年の土地から、ほかの面情報に渡した所だけを除いた残りの片で、頂点を外した
 * 輪から切り離されたものかを答える関数。
 *
 * 1 つ古い年の土地は、T より新しい年の、同じ土地の記録（`own`）のうち、この錨の 1 つ前のもの。無ければ T の直前の土地。引いた残りを 1 か所でも手放している錨では、利用者が土地を
 * 狭めてから描いた飛び地と見分けられないので、片と答えない。広げてあるのは構わない。
 */
function leftByCession(
  histories: readonly FeatureHistory[],
  own: ReadonlySet<FeatureId>,
  owner: FeatureId,
  entry: AnchorEntry,
  baseTime: TimePoint,
  calendar: Calendar,
): RingOrigin['leftByCession'] {
  interface Piece { readonly land: Land; readonly cutFrom: Ring | undefined }
  let pieces: readonly Piece[] | undefined;
  const findPieces = (atBase: ShapeAt): readonly Piece[] => {
    const earlier = histories.filter((h) => own.has(h.featureId)).flatMap(({ featureId, series }) => series.entries
      .filter((e) => compare(e.start, baseTime, calendar) > 0 && compare(e.start, entry.start, calendar) < 0 &&
        e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf))
      .map(({ start, anchor: { snapshot } }) => ({
        start, shape: { feature: snapshot.features.find((f) => f.id === featureId)!, vertices: snapshot.vertices },
      }))).sort((a, b) => compare(b.start, a.start, calendar))[0]?.shape ?? atBase;
    const now = landIn(entry, owner);
    let rest = landOf(earlier);
    if (rest === undefined || now === undefined) return [];
    const region = regionOf(rest);
    for (const { featureId, series } of histories) {
      if (own.has(featureId)) continue;
      const at = resolveAt(series, entry.start, calendar);
      if (at.kind !== 'present' || !snapshotNearRegion(at.entry.anchor.snapshot, region)) continue;
      const other = landIn(at.entry, featureId);
      if (other === undefined || !landsShareLand(rest, other)) continue;
      const cut = subtractLand(rest, other, []);
      if (cut.kind !== 'ok') return [];
      rest = cut.land;
    }
    if (!landWithin(rest, now)) return [];
    const rings = ringsOf(earlier.feature).filter((r) => r.kind === RING_KIND.Territory)
      .map((ring) => ({ ring, inside: insideOfRing(ring, earlier.vertices.byId) }));
    return landPieces(rest).map((land) => {
      // 穴の中の飛び地は、外側の領土の輪にも囲まれる。片が切り離されたのは、囲む輪のうち一番内側の輪から。
      const around = rings.filter(({ inside }) => inside !== undefined && landWithin(land, inside));
      return { land, cutFrom: around.find((a) => around.every((b) => landWithin(a.inside!, b.inside!)))?.ring };
    });
  };
  return (ringId, id, from, known) => {
    const { features, vertices } = entry.anchor.snapshot;
    const ring = features.filter((f) => f.id === owner).flatMap(ringsOf).find((r) => r.id === ringId);
    const inside = ring === undefined ? undefined : insideOfRing(ring, vertices.byId);
    if (inside === undefined) return false;
    pieces ??= findPieces(from.was);
    return pieces.some(({ land, cutFrom }) =>
      cutFrom !== undefined && (cutFrom.id === from.id || known.has(cutFrom.id)) && cutFrom.vertexIds.includes(id) && sameLand(land, inside));
  };
}

/**
 * 地物 `owner` の錨 `entry` の {@link RingOrigin}。`own`（{@link recordsOfSameLand}）の記録は、合わせて 1 つの地物の
 * 記録と読む。`histories` と `entry` は、頂点の削除を引き継ぐ前の記録。
 */
function ringOriginAt(
  histories: readonly FeatureHistory[],
  own: ReadonlySet<FeatureId>,
  owner: FeatureId,
  entry: AnchorEntry,
  baseTime: TimePoint,
  calendar: Calendar,
): RingOrigin {
  const { start } = entry;
  const recordsOf = (isOwn: boolean) => histories.filter(({ featureId }) => own.has(featureId) === isOwn).flatMap(({ featureId, series }) =>
    series.entries.flatMap((e) => e.anchor.snapshot.features.filter((f) => f.id === featureId).map((f) => ({ start: e.start, rings: ringsOf(f) }))));
  return {
    inherited: (ringId) =>
      new Set(recordsOf(true).filter((r) => compare(r.start, start, calendar) < 0).flatMap((r) =>
        (compare(r.start, baseTime, calendar) <= 0 ? r.rings : r.rings.filter((ring) => ring.id === ringId)).flatMap((ring) => ring.vertexIds))),
    citedByOthers: (id) => recordsOf(false).some((r) => r.rings.some((ring) => ring.vertexIds.includes(id))),
    leftByCession: leftByCession(histories, own, owner, entry, baseTime, calendar),
  };
}

/**
 * T の輪 `from` とは id が異なり、同じ土地を囲むとみなす輪 `ring` が、T までの記録からは、利用者が新しく描いた飛び地と
 * 読めるかどうか（このモジュール冒頭の 1・2）。`ring` には、頂点を外す前の錨の輪を渡す（まとめて削除した頂点も、引き継いだ頂点に数える）。
 */
function drawnByUser(ring: Ring, from: RemovedFromRing, store: VertexStore, origin: RingOrigin): boolean {
  if (ring.kind !== RING_KIND.Territory) return false;
  const inherited = origin.inherited(from.id);
  const own = ring.vertexIds.filter((id) => !inherited.has(id) && !from.outline.points.some((p) => p.id === id));
  if (ring.vertexIds.length - own.length >= 2) return false;
  const [was, now] = [from.inside(), insideOfRing(ring, store.byId)];
  if (was === undefined || now === undefined || !landWithin(now, was)) return true;
  return !own.every((id) => {
    const at = getVertex(store, id)?.coordinate;
    return origin.citedByOthers(id) || (at !== undefined && from.onEdge(at));
  });
}

/**
 * T の直前の地物 `featureBefore` から頂点 `vertexIds`（削除した順）を削除したときの引き継ぎ情報。削除は画面の
 * 計画と同じ処理（`deleteVertices`）でやり直す。なくなった輪から外した頂点は、輪 1 つの引き継ぎ情報にまとめる
 * （一緒に消えた内側の輪は、外側の輪の引き継ぎ情報に含める）。座標を取得できない頂点は対象にしない（比較対象が
 * 無い）。形が無くなる削除（その年から地物が存在しなくなる）は引き継がないので、空を返す。
 */
export function deletedVertexCarries(
  featureBefore: Feature,
  vertexIds: readonly VertexId[],
  beforeStore: VertexStore,
): readonly DeletedCarry[] {
  const chain = deleteVertices(featureBefore, vertexIds);
  if (chain.kind !== 'feature') return [];
  const was: ShapeAt = { feature: featureBefore, vertices: beforeStore };
  const removedRingIds = new Set(chain.steps.flatMap((step) => step.removedRingIds));
  const vanished: VanishedRingCarry[] = [];
  if (featureBefore.kind === FEATURE_KIND.Leaf) {
    const before = new Map(
      featureBefore.shape.rings.filter((r) => removedRingIds.has(r.id)).map((r) => [r.id, outlineOf(r, beforeStore)]),
    );
    for (const ring of featureBefore.shape.rings) {
      if (!removedRingIds.has(ring.id)) continue;
      if (ring.parentRingId !== undefined && removedRingIds.has(ring.parentRingId)) continue;
      vanished.push({ vanished: removedFrom(ring, ring.vertexIds, was, chain.feature), before });
    }
  }
  const vertices = chain.steps.flatMap((step): DeletedVertexCarry[] => {
    if (step.ringId !== undefined && removedRingIds.has(step.ringId)) return [];
    const body = getVertex(beforeStore, step.vertexId);
    if (body === undefined) return [];
    const ring = ringsOf(featureBefore).find((r) => r.id === step.ringId);
    return [
      {
        id: step.vertexId,
        before: body.coordinate,
        ...(ring === undefined ? {} : { ring: removedFrom(ring, [step.vertexId], was, chain.feature) }),
      },
    ];
  });
  return [...vertices, ...vanished];
}

/** より新しい年の錨の地物 `feature` で、材料 `carry` の頂点を外す輪の候補。点情報・線情報は undefined 1 つ。 */
function ringIdsToRemoveFrom(feature: Feature, { id, ring: from }: DeletedVertexCarry, store: VertexStore): readonly (RingId | undefined)[] {
  const citing = ringsCiting(feature, [id]);
  return from === undefined || citing.some((r) => r.id === from.id) ? [from?.id] : ringsOnSameLand(citing, from, store);
}

/**
 * より新しい年の錨の地物 `feature` の輪 `ringIds` から、頂点 `id` を外した地物。外す輪が無ければ `feature` をそのまま
 * 返し、外すと地物が成り立たなくなるか、輪が消えるなら undefined。
 */
function removeVertex(
  feature: Feature,
  id: VertexId,
  ringIds: readonly (RingId | undefined)[],
): Feature | undefined {
  const targets = ringIds.map((ringId) => ({ vertexId: id, ...(ringId === undefined ? {} : { ringId }) }));
  let current = feature;
  for (const target of targets) {
    const result = deleteVertex({ feature: current, ...target });
    if (result === undefined) continue;
    if (result.kind !== 'feature' || result.selection.removedRingIds.length > 0) return undefined;
    current = result.feature;
  }
  return current;
}

/** 直轄領の錨で、下位領域との間を確かめるもの。 */
interface SubdomainGuard {
  /** `domain` から材料 `carry` を外すと、このモジュールの頭の a〜c のどれかに当たるか。 */
  readonly keeps: (domain: Feature, carry: DeletedCarry, store: VertexStore) => boolean;
  /** T の直前に `was` だった輪が、いまの `rings` になったのは、下位領域を描いたためだけではないか。 */
  readonly redrawn: (rings: readonly RingOutline[], was: RingOutline) => boolean;
}

/** 国自身の錨。下位領域とは比べず、T の直前と違う輪は、利用者が描き直したものと数える。 */
const NO_GUARD: SubdomainGuard = { keeps: () => false, redrawn: () => true };

/**
 * この引き継ぎを、この錨で止める。`redrawn` は、利用者がその年に頂点を動かしたか、輪を描き直した記録に該当したかを
 * 表す。
 */
type StopCarry = (carry: DeletedCarry, redrawn: boolean) => void;

/**
 * 錨 `entry` の地物 `featureId` から、材料 `carries` の頂点・輪を順に外した錨と、外した材料を返す。1 つも外さなければ
 * undefined。止める決まりの 1・2 と、`guard` の `keeps` に当たった材料は `stop` へ渡す（このモジュールの頭の注記）。
 *
 * 書き換えるのは、写しの中のその地物の形と、誰も引かなくなった頂点の体だけである（体を残すと、隣がその頂点を後で
 * 動かしたときに古い座標の体が残る。B204）。錨の開始・終わり・id は変えない。
 */
function removeFromEntry(
  entry: AnchorEntry,
  featureId: FeatureId,
  carries: readonly DeletedCarry[],
  stop: StopCarry,
  guard: SubdomainGuard,
  origin: RingOrigin,
  trail: PieceTrail,
): { readonly entry: AnchorEntry; readonly removed: readonly DeletedCarry[] } | undefined {
  const snapshot = entry.anchor.snapshot;
  const feature = snapshot.features.find((f) => f.id === featureId);
  if (feature === undefined) return undefined;
  let current = feature;
  const removed: DeletedCarry[] = [];
  for (const carry of carries) {
    if ('vanished' in carry) {
      const { vanished, before } = carry;
      const isCopyOf = (ring: Ring, was: RingOutline): boolean => sameOutline(outlineOf(ring, snapshot.vertices), was);
      const was = before.get(vanished.id)!;
      // T の輪と同じ id の輪と、同じ土地を囲む輪が、描き直した形か。
      const onSameLand = ringsOnSameLand(ringsOf(current), vanished, snapshot.vertices);
      const isRedrawn = (): boolean => guard.redrawn(
        ringsOf(current).filter((r) => r.id === vanished.id || onSameLand.includes(r.id)).map((r) => outlineOf(r, snapshot.vertices)), was,
      );
      const copy = ringsOf(current).find((r) => r.kind === vanished.kind && isCopyOf(r, was));
      const result = deleteWholeRing(current, copy?.id ?? vanished.id);
      if (result === undefined) {
        // その輪がこの錨に無い。この錨は変えずに、次の錨へ進む。同じ土地を囲む別の id の輪があれば、形が変わっているので止まる。
        if (onSameLand.length > 0) stop(carry, isRedrawn());
        continue;
      }
      const removedIds = new Set(result.selection.removedRingIds);
      const copies = ringsOf(current).filter((r) => removedIds.has(r.id) && [...before.values()].some((outline) => isCopyOf(r, outline)));
      if (result.kind !== 'feature' || copies.length < removedIds.size) {
        // その輪しか残っていない、T には無かった輪も消える、または利用者がこの年に描き直した輪が消える場合。輪を
        // 元のまま残し、この記録から先には反映しない。
        stop(carry, copy === undefined && isRedrawn());
        continue;
      }
      if (guard.keeps(current, carry, snapshot.vertices)) {
        stop(carry, false);
        continue;
      }
      current = result.feature;
      removed.push(carry);
      continue;
    }
    // この錨が引いていない頂点は見ない。動いたわけではないので、次の錨へ進む。
    if (!referencedVertexIds(current).includes(carry.id)) continue;
    const held = getVertex(snapshot.vertices, carry.id);
    if (held === undefined) continue;
    if (!samePointAcrossSeam(held.coordinate, carry.before)) {
      // 利用者がこの年に動かした記録。ここから先の錨には、この頂点の削除を反映しない。
      stop(carry, true);
      continue;
    }
    // 利用者がこの年に描いた飛び地には、頂点を残す。ここから先の錨にも、この頂点の削除を反映しない。
    const from = carry.ring;
    const candidates = ringIdsToRemoveFrom(current, carry, snapshot.vertices);
    const ringIds = candidates.filter((id) => {
      const ring = from === undefined || id === from.id ? undefined : ringsOf(feature).find((r) => r.id === id);
      if (ring === undefined) return true;
      const known = trail.rings.get(carry) ?? new Set<RingId>();
      const isPiece = known.has(ring.id) || origin.leftByCession(ring.id, carry.id, from!, known);
      if (isPiece) trail.rings.set(carry, known.add(ring.id));
      if (!drawnByUser(ring, from!, snapshot.vertices, origin)) return true;
      if (isPiece) trail.guarded.add(carry);
      return isPiece;
    });
    if (ringIds.length < candidates.length) stop(carry, true);
    const next = removeVertex(current, carry.id, ringIds);
    // 頂点を外す輪がこの錨に無い。この錨は変えずに、次の錨へ進む。
    if (next === current) continue;
    if (next === undefined || guard.keeps(current, carry, snapshot.vertices)) {
      // 地物が成り立たなくなる、下位領域との間が崩れる、または T では消えなかった輪が消える場合。この記録から先には
      // 反映しない。
      stop(carry, false);
      continue;
    }
    current = next;
    removed.push(carry);
  }
  if (removed.length === 0) return undefined;
  const features = snapshot.features.map((f) => (f.id === featureId ? current : f));
  const dropped = citationsDropped(snapshot.features, features, featureId);
  const store =
    dropped.size === 0
      ? snapshot.vertices
      : createVertexStore([...snapshot.vertices.byId.values()].filter((v) => !dropped.has(v.id)));
  return { entry: withEntrySnapshot(entry, createAnchorSnapshot(features, store)), removed };
}

/** `histories[h]` の `e` 番目の錨を差し替えた履歴の並び（ほかは同じ参照）。 */
function withEntry(
  histories: readonly FeatureHistory[],
  h: number,
  e: number,
  entry: AnchorEntry,
): readonly FeatureHistory[] {
  return histories.map((history, i) =>
    i === h
      ? { featureId: history.featureId, series: { entries: history.series.entries.map((x, j) => (j === e ? entry : x)) } }
      : history,
  );
}

/**
 * T の削除を引き継ぐ錨の場所を、年の順に並べる: 地物 `featureId` の、T より新しい年の錨と、`featureId` の直轄領の、直轄領として
 * 存在し始める年から先の錨。国が集約地物の年には国の輪郭が無く、土地の残りを直轄領が持つ（B683）。`featureId` が T に
 * 国 `countryId` のただ 1 つの下位領域である直轄領なら、国が 1 枚の面の錨も並べる。
 */
function laterEntriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  calendar: Calendar,
  countryId: FeatureId | undefined,
): readonly { readonly h: number; readonly e: number; readonly start: TimePoint }[] {
  return histories
    .flatMap(({ featureId: owner, series }, h) => {
      // T ちょうどの錨は削除そのものが書いている。
      const later = series.entries.flatMap(({ start }, e) => (compare(start, baseTime, calendar) > 0 ? [{ h, e, start }] : []));
      if (owner === featureId) return later;
      if (owner === countryId) {
        return later.filter(({ e }) => series.entries[e]!.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf));
      }
      const first = later.findIndex(({ e }) => series.entries[e]!.anchor.snapshot.features.some(
        (f) => f.id === owner && isDirectDomainLeaf(f) && f.parentId === featureId));
      return first < 0 ? [] : later.slice(first);
    })
    .sort((a, b) => compare(a.start, b.start, calendar));
}

/** 直轄領の錨の効く年にある下位領域の、頂点の点（{@link samePointKey}）と土地。土地が読めない下位領域は undefined。 */
interface SubdomainLand {
  readonly points: ReadonlyMap<string, WorldCoordinate>;
  readonly lands: readonly (Land | undefined)[];
}

/** 直轄領 `ownerId` の錨 `entries[e]` の効くどこかの年にある、国 `parentId` の下のすべての階層の面情報。 */
function subdomainsDuring(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  ownerId: FeatureId,
  entries: readonly AnchorEntry[],
  e: number,
  calendar: Calendar,
): SubdomainLand {
  const [start, end] = [entries[e]!.start, effectiveEnd(entries, e, calendar)];
  const inForce = histories.flatMap(({ series }) => series.entries.filter((entry, i) => {
    const until = effectiveEnd(series.entries, i, calendar);
    return (end === null || compare(entry.start, end, calendar) < 0) && (until === null || compare(until, start, calendar) > 0);
  }).map((entry) => entry.anchor.snapshot));
  // 下位領域が集約地物なら、その土地はさらに下の面が持つ。
  const uppers = new Set<FeatureId>([parentId]);
  const isBelow = (f: Feature): boolean => f.parentId !== undefined && uppers.has(f.parentId);
  for (let size = 0; size < uppers.size; ) {
    size = uppers.size;
    for (const f of inForce.flatMap((snapshot) => snapshot.features)) if (isBelow(f)) uppers.add(f.id);
  }
  const points = new Map<string, WorldCoordinate>();
  const lands: (Land | undefined)[] = [];
  for (const { features, vertices } of inForce) {
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf || f.id === ownerId || !isBelow(f)) continue;
      for (const point of coordinatesOf(referencedVertexIds(f), vertices)) points.set(samePointKey(point), point);
      lands.push(landOfShape(f.shape, vertices));
    }
  }
  return { points, lands };
}

/**
 * 点 `p` が、国の角ではないか。直轄領の頂点のうち国の角ではない点は、下位領域が国の辺の途中に触れてできた点である。
 *
 * 国 `featureId` が 1 枚の面の錨を、`until` 年から古いほうへ見て、`p` が境に乗る最初の錨で決める。T の直前の輪 `removed` は、
 * T の錨より先に見る。もう無い角を直轄領が残していることがあるので、T の錨だけでは決められない。古い年にだけ国の角だった点が
 * T の国の辺の途中にあれば、角とは数えない。
 */
function isTouchPointOn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  removed: readonly RingOutline[],
  baseTime: TimePoint,
  until: TimePoint,
  calendar: Calendar,
): (p: WorldCoordinate) => boolean {
  const pointsOf = (outlines: readonly RingOutline[]) => outlines.map(({ points }) => points.flatMap((p) => p.coordinate ?? []));
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const states = entries
    .filter(({ start }) => compare(start, until, calendar) <= 0)
    .map(({ start, anchor: { snapshot } }) => ({
      afterBase: compare(start, baseTime, calendar) > 0,
      rings: pointsOf(snapshot.features.filter((f) => f.id === featureId).flatMap((f) => ringsOf(f).map((r) => outlineOf(r, snapshot.vertices)))),
    }))
    .reverse();
  const newestFirst = [
    ...states.filter((s) => s.afterBase).map((s) => s.rings),
    pointsOf(removed),
    ...states.filter((s) => !s.afterBase).map((s) => s.rings),
  ];
  return (p) => {
    for (const rings of newestFirst) {
      if (rings.some((ring) => ring.some((q) => samePointAcrossSeam(p, q)))) return false;
      if (rings.some((ring) => ring.some((a, i) => liesMidEdge(p, a, ring[(i + 1) % ring.length]!)))) return true;
    }
    return true;
  };
}

/**
 * 直轄領 `domain` から `carry` を外すと、下位領域 `subdomains` との間に、誰の土地でもない所か重なる所ができるか
 * （このモジュール冒頭の a〜c）。`isTouchPoint` は {@link isTouchPointOn}。
 */
function breaksSubdomains(
  domain: Feature,
  carry: DeletedCarry,
  store: VertexStore,
  subdomains: SubdomainLand,
  isTouchPoint: (p: WorldCoordinate) => boolean,
): boolean {
  const { points, lands } = subdomains;
  const overlaps = (changed: Land | undefined): boolean =>
    lands.some((land) => changed === undefined || land === undefined || landsShareLand(changed, land));
  if ('vanished' in carry) {
    const corners = [...carry.before.values()].flatMap((outline) => outline.points.flatMap((p) => p.coordinate ?? []));
    return corners.some((p) => points.has(samePointKey(p))) || overlaps(carry.vanished.inside());
  }
  if (points.has(samePointKey(carry.before))) return true;
  return ringsCiting(domain, [carry.id]).some((ring) => {
    const ids = ring.vertexIds;
    const at = ids.indexOf(carry.id);
    const corner = [ids.at(at - 1)!, carry.id, ids[(at + 1) % ids.length]!];
    const [before, point, after] = coordinatesOf(corner, store);
    if (before === undefined || point === undefined || after === undefined) return true;
    // まっすぐな辺の途中の頂点を外しても、土地は変わらない。
    if (ringIsCollinear([before, point, after])) return false;
    if ([before, after].some((p) => points.has(samePointKey(p)) && isTouchPoint(p))) return true;
    if ([...points.values()].some((p) => liesMidEdge(p, before, after))) return true;
    return overlaps(insideOfRing(createTerritoryRing(ring.id, corner), store.byId));
  });
}

/**
 * 錨 `before` を `after` にすると、地物 `featureId` の輪が新たに自己交差するか、輪の入れ子が新たに崩れるか（この
 * モジュール冒頭の d）。
 */
function breaksRings(before: AnchorEntry, after: AnchorEntry, featureId: FeatureId): boolean {
  const areaOf = ({ anchor: { snapshot } }: AnchorEntry) => {
    const feature = snapshot.features.find((f) => f.id === featureId);
    return feature?.kind === FEATURE_KIND.Leaf ? { shape: feature.shape, store: snapshot.vertices } : undefined;
  };
  const [was, now] = [areaOf(before), areaOf(after)];
  if (was === undefined || now === undefined) return false;
  const flawsOf = (ring: Ring | undefined, store: VertexStore): RingFlaws => {
    const points = ring === undefined ? undefined : ringCoordinates(ring.vertexIds, store);
    return points === undefined ? NO_FLAWS : (circlingRingFlaws(ring!, points) ?? ringFlaws(points));
  };
  const oldRings = new Map(was.shape.rings.map((r) => [r.id, r]));
  if (now.shape.rings.some((r) => oldRings.get(r.id) !== r &&
    grownFlaw(flawsOf(r, now.store), flawsOf(oldRings.get(r.id), was.store)) !== undefined)) return true;
  const { violations } = validateRingHierarchy(now.shape, now.store);
  if (violations.length === 0) return false;
  const had = new Set(validateRingHierarchy(was.shape, was.store).violations.map((v) => JSON.stringify(v)));
  return violations.some((v) => !had.has(JSON.stringify(v)));
}

/**
 * `histories[h]` の `e` 番目の錨を `after` にすると広がる所が、その錨の効くどこかの年に、ほかの面情報の土地に掛かるか。
 * 前から重なっている所や、片の穴の中にある土地を、新しい重なりと取り違えないように、広がる所だけと比べる。広がるのは、
 * 外した頂点とその両隣の外接矩形 `region` の中だけなので、その近くの面情報だけを見る。
 */
function growsOverOthers(histories: readonly FeatureHistory[], h: number, e: number, after: AnchorEntry, region: Box | undefined, calendar: Calendar): boolean {
  const { featureId: owner, series } = histories[h]!;
  const before = series.entries[e]!;
  const [was, now] = [landIn(before, owner), landIn(after, owner)];
  if (was === undefined || now === undefined) return true;
  const grown = subtractLand(now, was, []);
  if (grown.kind === 'empty') return false;
  // 直轄領の錨は、上位領域が1枚の面である年やまだ始まっていない年にも記録だけ残りうる。
  // 錨の有効区間と実在区間の積だけを見る。通常の末端地物は錨の区間そのものが実在区間なので索引は不要。
  const activeDuring = (id: FeatureId, entry: AnchorEntry, end: TimePoint | null): readonly TimeInterval[] => {
    const intervals = [{ start: entry.start, end }];
    const own = entry.anchor.snapshot.features.find((f) => f.id === id);
    return own !== undefined && isDirectDomainLeaf(own)
      ? intersectIntervals(intervals, existenceIntervals(existenceIndexOf(histories, calendar), id), calendar)
      : intervals;
  };
  const active = activeDuring(owner, before, effectiveEnd(series.entries, e, calendar));
  if (active.length === 0) return false;
  return histories.some((other) => other.featureId !== owner && other.series.entries.some((entry, i) => {
    if (!snapshotNearRegion(entry.anchor.snapshot, region)) return false;
    const until = effectiveEnd(other.series.entries, i, calendar);
    if (!overlapsAny(entry.start, until, active, calendar)) return false;
    const otherActive = activeDuring(other.featureId, entry, until);
    if (!otherActive.some(({ start, end }) => overlapsAny(start, end, active, calendar))) return false;
    const land = landIn(entry, other.featureId);
    return land !== undefined && (grown.kind === 'rejected' || landsShareLand(grown.land, land));
  }));
}

const cornerKey = (id: VertexId, p: WorldCoordinate): string => JSON.stringify([id, samePointKey(p)]);

/** 国 `featureId` が 1 枚の面の、`until` 年までの錨の頂点（{@link cornerKey}）。 */
function countryCornersUntil(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  until: TimePoint,
  calendar: Calendar,
): ReadonlySet<string> {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  return new Set(entries.filter(({ start }) => compare(start, until, calendar) <= 0).flatMap(({ anchor: { snapshot } }) =>
    snapshot.features.filter((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf).flatMap((f) => referencedVertexIds(f).flatMap((id) => {
      const body = getVertex(snapshot.vertices, id);
      return body === undefined ? [] : [cornerKey(id, body.coordinate)];
    }))));
}

/**
 * T の直前に `was` だった輪が、現在の `rings`（分かれていれば 2 つ以上）になったのは、下位領域 `subdomains` を
 * 描いたためだけかどうか。下位領域を描くと、輪には下位領域の頂点と同じ座標の頂点が増え、下位領域が覆った箇所の頂点が
 * 無くなる。先の削除で、下位領域のために直轄領に残した国の角（`oldCorners`。{@link countryCornersUntil}）も、利用者が
 * 足した頂点ではない。ほかの違い（座標が動いた頂点など）は、利用者が描き直したものとみなす。
 */
function redrawnBesides(
  rings: readonly RingOutline[],
  was: RingOutline,
  subdomains: SubdomainLand,
  oldCorners: ReadonlySet<string>,
): boolean {
  const now = rings.flatMap(({ points }) => points);
  if (rings.some((r) => r.circlingSide !== was.circlingSide) || now.some((p) => p.coordinate === undefined)) return true;
  const keyOf = (p: RingOutline['points'][number]): string | undefined => (p.coordinate === undefined ? undefined : samePointKey(p.coordinate));
  const [before, after] = [new Map(was.points.map((p) => [p.id, keyOf(p)])), new Set(now.map(keyOf))];
  const had = new Set(before.values());
  if (now.some((p) => before.has(p.id) && before.get(p.id) !== keyOf(p))) return true;
  if (now.some((p) => !had.has(keyOf(p)) && !subdomains.points.has(keyOf(p)!) && !oldCorners.has(cornerKey(p.id, p.coordinate!)))) return true;
  // 180 度の線をまたぐ下位領域は、点のある側で輪を連続の経度にそろえてから見る。
  const covered = ({ lon, lat }: WorldCoordinate): boolean => subdomains.lands.some((land) => {
    if (land?.kind !== 'planar') return false;
    const shape = alignMultiPolygon(land.shape, lon);
    return [-360, 0, 360].some((turn) => locatePointInMultiPolygon({ lon: lon + turn, lat }, shape) !== POINT_LOCATION.Outside);
  });
  return was.points.some((p) => !after.has(keyOf(p)) && (p.coordinate === undefined || !covered(p.coordinate)));
}

/**
 * T で削除した頂点やなくなった輪（引き継ぎ情報 `carries`。{@link deletedVertexCarries}）を、地物 `featureId` とその
 * 直轄領の、T より新しい年の錨（{@link laterEntriesOf}）からも外した履歴を返す（このモジュール冒頭の規則）。
 * `histories` は、T の錨を書き換えた後の履歴でよい（T より新しい年の錨だけを確認する）。書き換えが 1 本も無ければ **
 * 入力をそのまま返す**。
 */
export function carryVertexDeleteIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  carries: readonly DeletedCarry[],
  calendar: Calendar,
  countryId?: FeatureId,
): readonly FeatureHistory[] {
  if (carries.length === 0) return histories;
  // 新しい T 字は面情報の境にしかできない（継ぎ目の検出は面情報だけを見る）。
  const createsTJunction = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]): boolean =>
    newTJunctionWithin(before, after, rewriteScopeOf(before, after, calendar), calendar);
  // なくなった輪を先に外す。穴と外周の角を一度に削除したとき、まだ残っている穴が外周の外へ出ると
  // 判定されないようにする。
  const carrying = new Set<DeletedCarry>([...carries].sort((a, b) => Number('vanished' in b) - Number('vanished' in a)));
  // 直轄領だけが止まった材料。国が 1 枚の面に戻る錨で空にする。
  const keptByDirectDomain = new Set<DeletedCarry>();
  const removedFromRings = carries.flatMap((carry) => ('vanished' in carry ? [] : (carry.ring?.outline ?? [])));
  const oldCorners = countryCornersUntil(histories, featureId, baseTime, calendar);
  const own = recordsOfSameLand(histories, featureId);
  const trail: PieceTrail = { rings: new Map(), guarded: new Set() };
  let current = histories;
  for (const { h, e } of laterEntriesOf(histories, featureId, baseTime, calendar, countryId)) {
    if (carrying.size === 0) break;
    const { featureId: owner, series } = current[h]!;
    const entry = series.entries[e]!;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf);
    const isDirectDomain = owner !== featureId && owner !== countryId;
    const stop: StopCarry = (carry, redrawn) => {
      if (isDirectDomain && !redrawn) keptByDirectDomain.add(carry);
      else carrying.delete(carry);
    };
    if (!isDirectDomain && isArea) keptByDirectDomain.clear();
    const open = [...carrying].filter((carry) => !keptByDirectDomain.has(carry));
    if (open.length === 0) continue;
    let guard = NO_GUARD;
    if (isDirectDomain) {
      const subdomains = subdomainsDuring(current, featureId, owner, series.entries, e, calendar);
      const isTouchPoint = isTouchPointOn(histories, featureId, removedFromRings, baseTime, entry.start, calendar);
      guard = {
        keeps: (domain, carry, store) => breaksSubdomains(domain, carry, store, subdomains, isTouchPoint),
        redrawn: (rings, was) => redrawnBesides(rings, was, subdomains, oldCorners),
      };
    }
    const origin = ringOriginAt(histories, own, owner, histories[h]!.series.entries[e]!, baseTime, calendar);
    const all = removeFromEntry(entry, owner, open, stop, guard, origin, trail);
    if (all === undefined) continue;
    const next = withEntry(current, h, e, all.entry);
    // 国自身の錨で輪が壊れるときと、新しい重なりができるときは、確定の手続きが止める。T の後に
    // 広げた片から外した材料（`trail.guarded`）だけは、ここで止める。
    const isBroken = (after: readonly FeatureHistory[], removed: readonly DeletedCarry[]): boolean => {
      const [was, now] = [current[h]!.series.entries[e]!, after[h]!.series.entries[e]!];
      const guarded = removed.some((carry) => trail.guarded.has(carry));
      return createsTJunction(current, after) || ((isDirectDomain || guarded) && breaksRings(was, now, owner)) ||
        (guarded && growsOverOthers(current, h, e, now, rewriteScopeOf(current, after, calendar).region, calendar));
    };
    if (!isArea || !isBroken(next, all.removed)) {
      current = next;
      continue;
    }
    // まとめて外すと、新しい T 字ができるか、直轄領の輪が壊れる。引き継ぎ情報ごとに外し直し、問題が起きる
    // 頂点だけをこの錨で止める（輪を丸ごと外しても、頂点の無い辺は残らないので T 字はできない）。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, owner, [carry], stop, guard, origin, trail);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (isBroken(candidate, [carry])) stop(carry, false);
      else current = candidate;
    }
  }
  return current;
}
