// B39 — 面の中に下位領域を描いた確定の **後始末**（2026-11-03 の所有者の裁定:
// 「直轄領を 1 つに保つ。2 つ目以降は既存の直轄領から削って作る」）。
//
// 追加の確定の試し当て（`ui/consistency-binding.ts` の `createLiveAddBinding` の `applyProposal`）が、
// 足した直後の状態にこれを当てる。重なりの検出も確定もこの後の状態を見るので、
//   - 直轄領と新しい下位領域の重なりは、削ったあとなので板に出ない（検出から外す例外は要らない）。
//   - 1 人目・2 人目・板を通った確定が同じ道を通る（入口が 1 つ）。
//   - 取り消しは追加と 1 回（追加の命令が後始末ごと状態を入れ替える）。
//
// 過去の 2 回の直しが戻された理由と、それぞれをどこで塞いでいるか（`docs/現状.md` の B39）:
//   - 1 回目（2026-09-07）: 2 人目の上位領域の既定が 1 人目で生まれた直轄領を指し、「直轄領 直轄領」の鎖が
//     できた → 直轄領を上位領域の候補から外す（`add/parent-candidates.ts`）。候補を通らずに直轄領の下へ
//     足された面も、ここで直轄領の上位領域の下へ付け替える。
//   - 2 回目（2026-10-04）: 1 人目の集約化を所属変更の提案に通したので、属性の存在期間（［描いた年, 描いた年］）
//     で黙って断られた／さかのぼって描くと後回しにして開き直しで子が消えた／親の後ろの記録の先で直轄領の
//     終わりがずれた → 集約化は読み込みの修復と同じ 1 本（`promotion/materialize-over-time.ts`）に任せる。
//     これは存在期間の属性を見ず、子の現れる年・居なくなる年で親の錨を割り、親の後ろの記録の上にも
//     その年の形から直轄領を作る。後回しは無い。
//
// 手順（純粋。何も変わらなければ `root` をそのまま返す）:
//   1. 足した面の上位領域が直轄領なら、その上位領域（集約地物）へ付け替える。
//   2. 上位領域が既に直轄領を持つ年は、直轄領から新しい面を削る（新しい面の居る年の、直轄領の全部の錨。
//      覆い尽くされた年からは直轄領を無くす）。
//   3. 上位領域が「形を持ったまま子を持つ」末端の年は、集約地物 ＋ 直轄領に作り替える（直轄領は 1 つの id を
//      使い回す）。形が解けない・面積が保てないときは作り替えない（そのまま。開き直すと修復を聞かれる）。
//   4. 上位領域の子の並びを年ごとに揃える（居候の集約地物は先に自分の系列へ起こす）。
//   5. 上位領域が居なくなる年からは、足した面を最上位にする（足した面は終わりなく続くので、終わりのある
//      上位領域の下に描くと、その後の年に居ない上位領域を指したままになる。所属変更の確定の手順 4 と同じ
//      1 本。「○年に終わったことにする」で下位領域がその年から最上位になる B139 と同じ扱い）。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { resolveAt, type AnchorEntry } from '../anchor-series';
import {
  cutSeries,
  detachWhereParentAbsent,
  featurePresence,
  type TimeInterval,
} from '../affiliation/interval-edit';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  isDirectDomainLeaf,
  pruneVertexStore,
  withParentId,
  type Feature,
} from '../feature';
import { alignMultiPolygon, referenceLonForMultiPolygon } from '../geo/index';
import { isMultiPolygonEmpty, quantizedEqual, type GeoMultiPolygon } from '../geometry/index';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { asRingId, asVertexId, type FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { buildDirectDomainShape, collectLeafShapeVertices } from '../promotion/direct-domain';
import {
  deterministicMint,
  effectiveStateAt,
  entryEffectiveEnd,
  materializeDirectDomainOverTime,
  splitHistoryAt,
} from '../promotion/materialize-over-time';
import { commonPartsAcrossSeam, shapeKeepsArea, subtractAcrossSeam } from '../promotion/subtract-across-seam';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex } from '../vertex';

import { syncAggregateChildrenAfterAdd } from './apply-proposal';

/** `featureId` の、`at` に効いている自分の記録。 */
function featureAt(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === featureId);
    if (f !== undefined) return f;
  }
  return undefined;
}

/** `t` が区間の列のどれかに入るか（始まりは含み、終わりは含まない）。 */
function inside(t: TimePoint, intervals: readonly TimeInterval[], calendar: Calendar): boolean {
  return intervals.some(
    (iv) => compare(iv.start, t, calendar) <= 0 && (iv.end === null || compare(t, iv.end, calendar) < 0),
  );
}

/** 手順 1: 足した面の自分の記録で、上位領域 `from`（直轄領）を `to` へ付け替える。 */
function reparentOwnRecords(
  root: DomainProject,
  childId: FeatureId,
  from: FeatureId,
  to: FeatureId,
): DomainProject {
  const histories = root.histories.map((h): FeatureHistory => {
    if (h.featureId !== childId) return h;
    return {
      featureId: h.featureId,
      series: {
        entries: h.series.entries.map((e): AnchorEntry => {
          const features = e.anchor.snapshot.features.map((f) =>
            f.id === childId && f.parentId === from ? withParentId(f, to) : f,
          );
          return {
            anchor: createAnchor(e.anchor.id, createAnchorSnapshot(features, e.anchor.snapshot.vertices)),
            start: e.start,
            end: e.end,
          };
        }),
      },
    };
  });
  return { ...root, histories };
}

/**
 * 直轄領 `subject` と新しい面 `clip` が重なるか（継ぎ目をまたぐ写しも見る）。面積の差で見ると、ごく小さい子
 * （例: 1500 平方度の直轄領の中の 0.001×0.001 度）を「重ならない」と誤って見て削らず、確定の重なりの板が出た
 * （2026-11-08 の GPT の審査 2）。重なりの検出と同じく、共通部分が空かどうかで見る。集合演算が断ったら
 * 「重なる」とみなして削りへ進む（削れなければそこで止まる）。
 */
function overlapsAcrossSeam(subject: GeoMultiPolygon, clip: GeoMultiPolygon): boolean {
  const ref = referenceLonForMultiPolygon(subject);
  const commons = commonPartsAcrossSeam(alignMultiPolygon(subject, ref), alignMultiPolygon(clip, ref));
  if (commons === undefined) return true;
  return commons.some((common) => !isMultiPolygonEmpty(common));
}

/** 輪 1 つの形: 種類・親の輪・頂点の id と座標の並び（{@link childShapeChangeTimes} の比較の単位）。 */
interface RingSignature {
  readonly kind: string;
  readonly parentRingId: string | undefined;
  readonly vertices: readonly Vertex[];
}

/**
 * `childId` の自分の系列で、**形（輪ごとの、種類・親の輪・引いている頂点の id と座標の並び）が前の錨と変わる**
 * 錨の始まりの年。最初の錨は居る年の境目（`featurePresence`）が持つので入れない。形の変わらない錨は入れない。
 * 輪の区切りも比べる（頂点の並びを平らにして比べると、2 つの三角形が 1 つの六角形になる形を同じと読む。
 * 2026-11-08 の GPT の審査）。形を持たない・体の欠けた錨は、比べられないので変わる年に数える。
 */
function childShapeChangeTimes(root: DomainProject, childId: FeatureId, calendar: Calendar): TimePoint[] {
  const history = root.histories.find((h) => h.featureId === childId);
  if (history === undefined) return [];
  const signatureOf = (entry: AnchorEntry): readonly RingSignature[] | undefined => {
    const own = entry.anchor.snapshot.features.find((f) => f.id === childId);
    if (own === undefined || own.kind !== FEATURE_KIND.Leaf) return undefined;
    const out: RingSignature[] = [];
    for (const ring of own.shape.rings) {
      const vertices: Vertex[] = [];
      for (const id of ring.vertexIds) {
        const body = getVertex(entry.anchor.snapshot.vertices, id);
        if (body === undefined) return undefined;
        vertices.push(body);
      }
      out.push({
        kind: ring.kind,
        parentRingId: ring.parentRingId === undefined ? undefined : String(ring.parentRingId),
        vertices,
      });
    }
    return out;
  };
  const sameRing = (a: RingSignature, b: RingSignature): boolean =>
    a.kind === b.kind &&
    a.parentRingId === b.parentRingId &&
    a.vertices.length === b.vertices.length &&
    a.vertices.every((v, i) => v.id === b.vertices[i]!.id && quantizedEqual(v.coordinate, b.vertices[i]!.coordinate));
  const sameShape = (a: readonly RingSignature[] | undefined, b: readonly RingSignature[] | undefined): boolean =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((ring, i) => sameRing(ring, b[i]!));
  const entries = [...history.series.entries].sort((a, b) => compare(a.start, b.start, calendar));
  const out: TimePoint[] = [];
  let previous = entries.length > 0 ? signatureOf(entries[0]!) : undefined;
  for (const entry of entries.slice(1)) {
    const here = signatureOf(entry);
    if (!sameShape(previous, here)) out.push(entry.start);
    previous = here;
  }
  return out;
}

/**
 * 手順 2: `parentId` の直轄領（自分の系列を持つもの）から、`childId` を、`childId` が居る年の全部の錨で削る。
 * 割る年は、新しい面の居る年の境目と、新しい面の形が変わる年（{@link childShapeChangeTimes}）。
 * 削れない形（差分が解けない・面積が合わない）の錨は触らない（重なりが残り、確定の重なりの板に出る）。
 */
function carveDirectDomains(
  root: DomainProject,
  parentId: FeatureId,
  childId: FeatureId,
  calendar: Calendar,
): DomainProject {
  const presence = featurePresence(root.histories, childId, calendar);
  if (presence.length === 0) return root;
  const boundaries: TimePoint[] = [];
  for (const iv of presence) {
    boundaries.push(iv.start);
    if (iv.end !== null) boundaries.push(iv.end);
  }
  // 新しい面の形が変わる年でも割る。吸着先が後の年に動く頂点へ吸着して描くと、追加の確定が新しい面の錨を
  // その年で割り、先の片は動いた先の座標で持つ（吸着先と一緒に動く。所有者の裁定 2026-11-08。B154）。居る年の
  // 境目だけで割ると、直轄領はその年も描いた年の形で削られたままになり、動いて広がったぶんが直轄領と重なって
  // 確定の重なりの板に出た。形の変わらない錨（名前の変更など）では割らない（中身の同じ錨を増やさない。審査の 3(b)）。
  boundaries.push(...childShapeChangeTimes(root, childId, calendar));
  const isOwnDirectDomain = (h: FeatureHistory): boolean =>
    h.series.entries.some((e) =>
      e.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId,
      ),
    );
  if (!root.histories.some(isOwnDirectDomain)) return root;

  const mint = deterministicMint(root);
  const ports = { nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) };
  let changed = false;
  const histories: FeatureHistory[] = [];
  for (const original of root.histories) {
    if (!isOwnDirectDomain(original)) {
      histories.push(original);
      continue;
    }
    const ddId = original.featureId;
    // 新しい面の居る区間の境目で、直轄領の錨を割る（区間の外の年には触らない）。
    const split = splitHistoryAt(original, boundaries, calendar);
    const entries = [...split.series.entries];
    const cuts: TimeInterval[] = [];
    // 割っただけでは「変えた」と数えない（新しい面が直轄領に重ならないとき、中身の同じ錨が 1 本増えていた。
    // 2026-11-08 の審査の 3(b)）。削った・無くした錨が 1 つでもあるときだけ、割った系列を使う。
    let touched = false;
    // 前の錨の削りで採番した頂点（直轄領の辺と新しい面の辺の交点など）。後の錨でも同じ座標に交点ができるなら
    // 同じ id を使う。錨ごとに採番し直すと、同じ交点が年によって別の id になり、板の削りが溶接した下位領域
    // （B198）は前の年の id を引いたまま、後の年の直轄領とは共有が切れた。
    const mintedEarlier: Vertex[] = [];
    entries.forEach((entry, i) => {
      if (!inside(entry.start, presence, calendar)) return;
      const dd = entry.anchor.snapshot.features.find((f) => f.id === ddId);
      if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf || dd.parentId !== parentId) return;
      const state = effectiveStateAt(root, entry.start, calendar);
      const child = state.features.find((f) => f.id === childId);
      if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return;
      // 直轄領の頂点は、この錨の自分の頂点を正とする（保存されるのはこちら）。
      const own = entry.anchor.snapshot.vertices;
      const ddStore = createVertexStore([...state.store.byId.values(), ...own.byId.values()]);
      const ddShape = resolveLeafShape(dd.shape, ddStore);
      const childShape = resolveLeafShape(child.shape, state.store);
      if (ddShape === undefined || childShape === undefined) return;
      // 直轄領の自分の頂点を先に、新しい面の頂点をあとに並べる。削って新しく生まれる境の角は新しい面の
      // 角そのものなので、座標の照合で新しい面の id に当たる（B192。1 人目の `buildDirectDomainForLeaf` と
      // 同じ決まり。あとで新しい面の角を動かすと直轄領も一緒に動く）。
      const ddVertices: Vertex[] = [
        ...collectLeafShapeVertices(new Map([[dd.id, dd]]), new Map(), ddStore, [dd.id]),
        ...collectLeafShapeVertices(new Map([[child.id, child]]), new Map(), state.store, [child.id]),
      ];
      if (!overlapsAcrossSeam(ddShape, childShape)) return; // 重ならない → この錨は触らない。
      const cut = subtractAcrossSeam(ddShape, childShape, ddVertices.map((v) => v.coordinate));
      // 削れない → この錨は触らない。重なりが残るが黙って消えはしない: 確定の重なりの検出は足した面が効く
      // 後の年まで見る（`createLiveAddBinding` の B129 の検出）ので、残った年の「新しい面 × 直轄領」が板に出る。
      if (cut.kind === 'rejected') return;
      if (cut.kind === 'empty') {
        // 覆い尽くされた: この錨の区間から直轄領を無くす。
        cuts.push({ start: entry.start, end: entryEffectiveEnd(entries, i, calendar) });
        touched = true;
        return;
      }
      // 前の錨で採番した頂点は、照合で最後に当てる（直轄領と新しい面の頂点が先。消えた点を辺へ戻す候補には
      // 入れない。辺の上に余計な点を足さない）。
      const built = buildDirectDomainShape(cut.shape, ports, [...ddVertices, ...mintedEarlier]);
      if (built === undefined || !shapeKeepsArea(built.shape, built.vertices, cut.area)) return;
      const known = new Set([...ddVertices, ...mintedEarlier].map((v) => v.id));
      for (const v of built.vertices) if (!known.has(v.id)) mintedEarlier.push(v);
      const carved = createLeafFeature(dd.id, dd.attributes, dd.color, built.shape, commonOptionalOf(dd));
      const features = entry.anchor.snapshot.features.map((f) => (f.id === ddId ? carved : f));
      const vertices = pruneVertexStore(
        createVertexStore([...own.byId.values(), ...built.vertices]),
        features,
      );
      entries[i] = {
        anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, vertices)),
        start: entry.start,
        end: entry.end,
      };
      touched = true;
    });
    if (!touched) {
      histories.push(original);
      continue;
    }
    changed = true;
    const series = cutSeries({ entries }, ddId, cuts, calendar);
    // 全部の年で覆い尽くされたら、直轄領の系列ごと無くす（空の系列は持てない）。
    if (series.entries.length > 0) histories.push({ featureId: ddId, series });
  }
  return changed ? { ...root, histories } : root;
}

/**
 * `parentId` が **どこかの年で** 「形を持ったまま下位領域を持つ」末端のまま残っているか（後始末の手順 3 が
 * 形を解けず・面積を保てずに作り替えなかった年があるか）。見る年は、親が末端として載る錨の始まりと、親を
 * 上位領域にする地物の錨の始まり（作り替えに失敗したときは親の錨が子の境で割れていないので、子の始まりでも
 * 見る）。確定のあとに状態行で「整えられなかった」と言うかの判定（`ui/add-settle-note.ts`）。描いた年の親しか
 * 見ないと、描いた年には集約地物で後の年に末端へ戻る錨がある形を見落とす（2026-11-08 の審査の 3(c)）。純粋。
 */
export function parentLeftLeafWithChildren(root: DomainProject, parentId: FeatureId, calendar: Calendar): boolean {
  const times: TimePoint[] = [];
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      const fs = e.anchor.snapshot.features;
      const here = fs.find((f) => f.id === parentId);
      if ((here !== undefined && here.kind === FEATURE_KIND.Leaf) || fs.some((f) => f.parentId === parentId)) {
        times.push(e.start);
      }
    }
  }
  return times.some((t) => {
    const state = effectiveStateAt(root, t, calendar);
    const parent = state.features.find((f) => f.id === parentId);
    return (
      parent !== undefined &&
      parent.kind === FEATURE_KIND.Leaf &&
      state.features.some((f) => f.id !== parentId && f.parentId === parentId)
    );
  });
}

/**
 * 面 `childId`（`root` には足してある。`at` は足した年）の確定の後始末。上の手順 1〜4。
 * 点・線や、上位領域の無い面には何もしない。
 */
export function settleParentAfterAdd(
  root: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const child = featureAt(root, childId, at, calendar);
  if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return root;
  let parentId = child.parentId;
  if (parentId === undefined) return root;
  let parent = featureAt(root, parentId, at, calendar);
  if (parent === undefined) return root;

  let current = root;
  // 1. 直轄領の下には入れ子を作らない（「直轄領 直轄領」の鎖。旧 B39 の 1 回目）。
  if (isDirectDomainLeaf(parent) && parent.parentId !== undefined) {
    const to = parent.parentId;
    current = reparentOwnRecords(current, childId, parentId, to);
    parentId = to;
    parent = featureAt(current, parentId, at, calendar);
    if (parent === undefined) return current;
  }
  if (parent.kind !== FEATURE_KIND.Leaf && parent.kind !== FEATURE_KIND.Aggregate) return current;

  // 2. 既にある直轄領から削る。
  current = carveDirectDomains(current, parentId, childId, calendar);
  // 3. 子を持つ末端の年を、集約地物 ＋ 直轄領に作り替える（直轄領は使い回す）。
  current = materializeDirectDomainOverTime(current, parentId, calendar, { reuseExistingDirectDomain: true });
  // 4. 子の並びを揃える。
  if (featureAt(current, parentId, at, calendar)?.kind === FEATURE_KIND.Aggregate) {
    current = syncAggregateChildrenAfterAdd(current, parentId, calendar);
  }
  // 5. 上位領域が居ない年は最上位。
  const detached = detachWhereParentAbsent(current.histories, [childId], calendar);
  if (detached !== current.histories) {
    current = { ...current, histories: detached };
    if (featureAt(current, parentId, at, calendar)?.kind === FEATURE_KIND.Aggregate) {
      current = syncAggregateChildrenAfterAdd(current, parentId, calendar);
    }
  }
  return current;
}
