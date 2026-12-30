// B39 — 面の中に下位領域を描いた確定の **後始末**（2026-11-03 の所有者の裁定:
// 「直轄領を 1 つに保つ。2 つ目以降は既存の直轄領から削って作る」）。
//
// 追加の確定の試し当て（`ui/consistency-binding.ts` の `createLiveAddBinding` の `applyProposal`）が、
// 足した直後の状態にこれを当てる。重なりの検出も確定もこの後の状態を見るので、
//   - 直轄領と新しい下位領域の重なりは、削ったあとなので板に出ない（検出から外す例外は要らない）。
//   - 1 人目・2 人目・板を通った確定が同じ道を通る（入口が 1 つ）。
//   - 整えられない年があって上位領域が末端のまま残り、その年から新しい面が重なりの解決で居なくなったときは、解決の
//     後の記録に確定の直前でもう一度当てる（B930）。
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
//      使い回す）。形が解けない・面積が保てないときは作り替えない。その年をこの確定が新しく作るなら、確定の直前に
//      断る（`refuseUnsettledParent`）。確定の前からその形だった年だけなら、そのまま記録する。
//   上位領域が居なくなる年も、足した面の所属は上位領域のまま書く。その年は読む側で最上位と読み
//   （`hierarchy/effective-parent.ts`）、上位領域が戻る年からまたその下位領域と読む（B191。所有者の答え
//   2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import { repointParentWithin } from '../affiliation/interval-edit';
import { MSG_ADD_OPERATION_NAME } from '../affiliation/messages';
import { featurePresence, type TimeInterval } from '../affiliation/series-intervals';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  featureDisplayName,
  isDirectDomainLeaf,
  pruneVertexStore,
  referencedVertexBodies,
  withParentId,
} from '../feature';
import { LONGITUDE_PERIOD, unwrapRingClosed } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import { POINT_LOCATION } from '../geometry/predicates';
import { toCell } from '../geometry/quantize';
import { buildForest } from '../hierarchy/forest';
import { asRingId, asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  builtDirectDomainShapeKey,
  type DirectDomainIdPorts,
} from '../promotion/direct-domain';
import {
  collectRawIds,
  deterministicMint,
  effectiveStateAt,
  materializeDirectDomainOverTime,
  splitHistoryAt,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';
import { shareCornersOnBorder, shareDirectDomainCrossings } from '../promotion/direct-domain-crossings';
import { ownRingsAround, ownRingsOf, priorRingsOf, ringsAt, ringsInOrder, type RingsAt } from '../promotion/ring-identity';
import { buildLandShape, landOfShape, landsShareLand, shapeKeepsLand, subtractLand } from '../promotion/land';
import { leafWorldAreas } from '../world-ring/feature-world-area';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { locateInWorldArea } from '../world-ring/world-ring';
import { worldLandWithinRoundingOf, worldOverlapDeg2 } from '../world-ring/world-land';
import type { Ring, Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { endsOf } from '../vertex-weld';
import { createVertexStore, getVertex, type Vertex } from '../vertex';

import { dissolvedStayAt, releaseDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { featureRecordAtIn } from './containing-history';
import { shareJoinedEnds } from './share-joined-ends';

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

/** 輪 1 つの形: 種類・親の輪・頂点の id と座標の並び（{@link childShapeChangeTimes} の比較の単位）。 */
interface RingSignature {
  readonly kind: string;
  readonly parentRingId: string | undefined;
  readonly circlingSide: Ring['circlingSide'] | undefined;
  readonly vertices: readonly Vertex[];
}

/**
 * `childId` 自身の系列で、**形（輪ごとの、種類・親の輪・引いている頂点の id と座標の並び）が前の錨と変わる**
 * 錨の始まりの年。最初の錨は存在する年の境目（`featurePresence`）で扱うため含めない。形の変わらない錨も
 * 含めない。輪の区切りも比べる（頂点の並びを平坦化して比べると、2 つの三角形が 1 つの六角形になる形を
 * 同じとみなしてしまう。2026-11-08 の GPT の審査）。形を持たない錨や体が欠けた錨は比べられないので、変化した
 * 年に数える。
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
        circlingSide: ring.circlingSide,
        vertices,
      });
    }
    return out;
  };
  const sameRing = (a: RingSignature, b: RingSignature): boolean =>
    a.kind === b.kind &&
    a.parentRingId === b.parentRingId &&
    a.circlingSide === b.circlingSide &&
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

/** 直轄領の錨 1 つを新しい面で削った結果。 */
type CarveOutcome =
  /** 触らない: 新しい面が居ない・重ならない・形が解けない・削れない。 */
  | { readonly kind: 'untouched' }
  /** 覆い尽くされた: この区間から直轄領を無くす。 */
  | { readonly kind: 'covered' }
  | {
      readonly kind: 'carved';
      readonly shape: Shape;
      /** 削った形が引く頂点の体（使い回したものも、新しく採番したものも）。 */
      readonly vertices: readonly Vertex[];
      /** そのうち、この削りで新しく採番した頂点。 */
      readonly minted: readonly Vertex[];
    };

/** 直轄領 1 つを削る間、変わらない入力。 */
interface CarveContext {
  readonly root: DomainProject;
  readonly parentId: FeatureId;
  readonly childId: FeatureId;
  readonly ddId: FeatureId;
  /** 新しい面の居る区間。 */
  readonly presence: readonly TimeInterval[];
  readonly calendar: Calendar;
}

/**
 * 直轄領の錨 `entry` を、その開始年の新しい面で削る。`mintedEarlier` は前の錨の削りで採番した頂点で、最後に
 * 照合する（直轄領と新しい面の頂点が先。消えた点を辺へ戻す候補には入れず、辺の上に余計な点を足さない）。
 * `otherYears` は、直轄領がほかの年に持つ輪（前の錨を削った結果も含む）。
 */
function carveEntry(
  context: CarveContext,
  entry: AnchorEntry,
  ports: DirectDomainIdPorts,
  mintedEarlier: readonly Vertex[],
  otherYears: readonly RingsAt[],
): CarveOutcome {
  const { root, parentId, childId, ddId, presence, calendar } = context;
  if (!inside(entry.start, presence, calendar)) return { kind: 'untouched' };
  const dd = entry.anchor.snapshot.features.find((f) => f.id === ddId);
  if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf || dd.parentId !== parentId) return { kind: 'untouched' };
  const state = effectiveStateAt(root, entry.start, calendar);
  const child = state.features.find((f) => f.id === childId);
  if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return { kind: 'untouched' };
  // 直轄領の頂点は、この錨の自分の頂点を正とする（保存されるのはこちら）。
  const own = entry.anchor.snapshot.vertices;
  const ddStore = createVertexStore([...state.store.byId.values(), ...own.byId.values()]);
  // 直轄領自身の頂点を先に、新しい面の頂点を後に並べる。削って新しく生まれる境の角は新しい面の
  // 角そのものなので、座標の照合で新しい面の id に一致する（B192。1 人目の `buildDirectDomainForLeaf`
  // と同じ規則。あとで新しい面の角を動かすと直轄領も一緒に動く）。
  const ddVertices: Vertex[] = [
    ...referencedVertexBodies(dd, ddStore),
    ...referencedVertexBodies(child, state.store),
  ];
  const reuse = [...ddVertices, ...mintedEarlier];
  // この錨の輪が先。削りで新しくできた輪は、ほかの年の同じ輪の id を使う（B683）。
  const prior = ringsInOrder(priorRingsOf(dd.shape, ddStore.byId), ownRingsAround(otherYears, entry.start, calendar));
  const ddLand = landOfShape(dd.shape, ddStore);
  const childLand = landOfShape(child.shape, state.store);
  if (ddLand === undefined || childLand === undefined) return { kind: 'untouched' };
  if (!landsShareLand(ddLand, childLand)) return { kind: 'untouched' }; // 重ならない → この錨は触らない。
  const cut = subtractLand(ddLand, childLand, ddVertices.map((v) => v.coordinate));
  // 削れない場合は、この錨を変更しない。重なりは残るが黙って消えることはない。確定時の重なり検出は追加した
  // 面が有効な、より新しい年まで調べるため（`createLiveAddBinding` の B129 の検出）、残った年の「新しい面 ×
  // 直轄領」が板に表示される。
  if (cut.kind === 'rejected') return { kind: 'untouched' };
  if (cut.kind === 'empty') return { kind: 'covered' };
  const built = buildLandShape(cut.land, ports, reuse, prior, endsOf(dd.shape, ddStore.byId));
  if (built === undefined || !shapeKeepsLand(built, cut.land)) return { kind: 'untouched' };
  const known = new Set(reuse.map((v) => v.id));
  return {
    kind: 'carved',
    shape: built.shape,
    vertices: built.vertices,
    minted: built.vertices.filter((v) => !known.has(v.id)),
  };
}

/**
 * 新しい面の形が変わる年 `shapeTimes` のうち、直轄領の系列 `original` を **割る必要のある年**: その年の新しい面で
 * 削った直轄領（座標と、その点で引く頂点 id）が、すぐ前の区間の削った結果と違う年。
 *
 * 新しい面の形が変わっても、削った結果が同じ年では割らない（B208）。親の外へはみ出した面の、外の角だけが吸着先と
 * 一緒に動く年がこれに当たる（直轄領に掛かる部分は変わらない）。割ると、中身の同じ錨が直轄領の時間軸に増えた。
 * 比べる鍵は、直轄領を **作る** とき（`promote.ts` の `directDomainShapeKey`）と同じ 1 本
 * （`builtDirectDomainShapeKey`）で、座標だけでなく引く id も見る（新しい面の境の角の id だけが同じ座標で
 * 付け替わる年は割る。B205 と同じ）。
 *
 * 試しに全部の年で割って片ごとに削り、前の片と結果が同じ年を落とす（続けて同じなら続けて落ちる）。直轄領の錨が
 * もともと始まる年と、新しい面の居る年の境目 `presenceBoundaries` は、ここでは決めない（どちらも必ず境目になる）。
 */
function shapeTimesThatChangeCarve(
  context: CarveContext,
  original: FeatureHistory,
  presenceBoundaries: readonly TimePoint[],
  shapeTimes: readonly TimePoint[],
): TimePoint[] {
  if (shapeTimes.length === 0) return [];
  const { root, calendar } = context;
  const sameTime = (a: TimePoint, b: TimePoint): boolean => compare(a, b, calendar) === 0;
  const trial = splitHistoryAt(original, [...presenceBoundaries, ...shapeTimes], calendar).series.entries;
  // 仮の採番も、本番と同じくプロジェクトの id と重複しないようにする（実際の id と同じ文字列を割り当てると、
  // 照合とキーが壊れる）。仮に採番した頂点の id はキーに含めない（本番で採番し直す）。
  const mint = deterministicMint(root);
  const ports: DirectDomainIdPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };
  const keyOf = (entry: AnchorEntry): string => {
    const outcome = carveEntry(context, entry, ports, [], []);
    if (outcome.kind !== 'carved') return outcome.kind;
    return builtDirectDomainShapeKey(outcome.shape, outcome.vertices, new Set(outcome.minted.map((v) => v.id)));
  };
  const out: TimePoint[] = [];
  for (const t of shapeTimes) {
    if (presenceBoundaries.some((b) => sameTime(b, t))) continue;
    if (original.series.entries.some((e) => sameTime(e.start, t))) continue;
    const i = trial.findIndex((e) => sameTime(e.start, t));
    // 直轄領の錨が効いていない年は、試しでも割れていない（境目にしても何も起きない）。
    if (i <= 0) continue;
    if (keyOf(trial[i - 1]!) !== keyOf(trial[i]!)) out.push(t);
  }
  return out;
}

/**
 * 手順 2: `parentId` の直轄領（独自の系列を持つもの）から、`childId` が存在する年のすべての錨で `childId` を
 * 削る。錨を分割する年は、新しい面が存在する年の境目と、新しい面の形が変わる年（{@link childShapeChangeTimes}）
 * のうち削った結果が変わる年（{@link shapeTimesThatChangeCarve}）とする。削れない形（差分が解けない・面積が
 * 合わない）の錨は変更しない（重なりが残り、確定時の重なりの板に表示される）。`minted` は、削りで新しく採番した
 * 頂点。
 */
function carveDirectDomains(
  root: DomainProject,
  parentId: FeatureId,
  childId: FeatureId,
  calendar: Calendar,
): { readonly root: DomainProject; readonly minted: readonly Vertex[] } {
  const presence = featurePresence(root.histories, childId, calendar);
  if (presence.length === 0) return { root, minted: [] };
  const presenceBoundaries: TimePoint[] = [];
  for (const iv of presence) {
    presenceBoundaries.push(iv.start);
    if (iv.end !== null) presenceBoundaries.push(iv.end);
  }
  // 新しい面の形が変わる年でも分割する。より新しい年に動く頂点へ吸着して描画すると、追加の確定時に新しい面の錨がその
  // 年で分割され、より新しい側の錨は移動先の座標を持つ（吸着先と一緒に動く。所有者の裁定 2026-11-08。B154）。存在する
  // 年の境目だけで分割すると、直轄領はその年も描画した年の形のまま削られるため、動いて広がった部分が直轄領と重なり、
  // 確定時の重なりの板に表示されていた。形の変わらない錨（名前の変更など）では分割しない（内容が同じ錨を増やさない。
  // 審査の 3(b)）。形が変わっても、削った結果が変わらない年では分割しない（B208。直轄領ごとに下で決める）。
  const shapeTimes = childShapeChangeTimes(root, childId, calendar);
  const isOwnDirectDomain = (h: FeatureHistory): boolean =>
    h.series.entries.some((e) =>
      e.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId,
      ),
    );
  if (!root.histories.some(isOwnDirectDomain)) return { root, minted: [] };

  const mint = deterministicMint(root);
  const ports: DirectDomainIdPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };
  let changed = false;
  const histories: FeatureHistory[] = [];
  /**
   * 直轄領ごとの、削りで新しく採番した頂点と、削った結果参照しなくなった頂点（どちらも、新しい面の辺の途中に
   * 乗るものはあとで新しい面にも追加する。`shareDirectDomainCrossings`）。
   */
  const mintedOf = new Map<FeatureId, readonly Vertex[]>();
  const releasedOf = new Map<FeatureId, Map<VertexId, Vertex>>();
  for (const original of root.histories) {
    if (!isOwnDirectDomain(original)) {
      histories.push(original);
      continue;
    }
    const ddId = original.featureId;
    const context: CarveContext = { root, parentId, childId, ddId, presence, calendar };
    // 新しい面が存在する区間の境目と、削った結果が変わる年で、直轄領の錨を分割する（区間外の年は
    // 変更しない）。
    const split = splitHistoryAt(
      original,
      [...presenceBoundaries, ...shapeTimesThatChangeCarve(context, original, presenceBoundaries, shapeTimes)],
      calendar,
    );
    const entries = [...split.series.entries];
    const cuts: TimeInterval[] = [];
    // 分割しただけでは変更ありとみなさない（新しい面が直轄領に重ならないとき、内容が同じ錨が 1 つ
    // 増えていた。2026-11-08 の審査の 3(b)）。削った錨または削除した錨が 1 つ以上あるときだけ、分割した
    // 系列を使う。
    let touched = false;
    // 前の錨の削りで採番した頂点（直轄領の辺と新しい面の辺の交点など）。より新しい年の錨でも同じ座標に
    // 交点ができるなら同じ id を使う。錨ごとに採番し直すと、同じ交点が年によって別の id になり、板の削りで
    // 頂点を共有した下位領域（B198）はより古い年の id を参照したまま、より新しい年の直轄領との共有が
    // 切れていた。
    const mintedEarlier: Vertex[] = [];
    const ownRings: RingsAt[] = [...ownRingsOf(entries, ddId)];
    entries.forEach((entry, i) => {
      const outcome = carveEntry(context, entry, ports, mintedEarlier, ownRings);
      if (outcome.kind === 'untouched') return;
      touched = true;
      if (outcome.kind === 'covered') {
        // 覆い尽くされた: この錨の区間から直轄領を無くす。
        cuts.push({ start: entry.start, end: effectiveEnd(entries, i, calendar) });
        return;
      }
      mintedEarlier.push(...outcome.minted);
      ownRings.push(ringsAt(entry.start, outcome.shape, createVertexStore([...outcome.vertices]).byId));
      const snapshot = entry.anchor.snapshot;
      const kept = new Set(outcome.shape.rings.flatMap((ring) => ring.vertexIds));
      const released = releasedOf.get(ddId) ?? new Map<VertexId, Vertex>();
      for (const f of snapshot.features) {
        if (f.id !== ddId || f.kind !== FEATURE_KIND.Leaf) continue;
        for (const ring of f.shape.rings) {
          for (const id of ring.vertexIds) {
            if (kept.has(id) || released.has(id)) continue;
            const body = getVertex(snapshot.vertices, id);
            if (body !== undefined) released.set(id, body);
          }
        }
      }
      releasedOf.set(ddId, released);
      const features = snapshot.features.map((f) =>
        f.id === ddId && f.kind === FEATURE_KIND.Leaf
          ? createLeafFeature(f.id, f.attributes, f.color, outcome.shape, commonOptionalOf(f))
          : f,
      );
      const vertices = pruneVertexStore(
        createVertexStore([...snapshot.vertices.byId.values(), ...outcome.vertices]),
        features,
      );
      entries[i] = {
        anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, vertices)),
        start: entry.start,
        end: entry.end,
      };
    });
    if (!touched) {
      histories.push(original);
      continue;
    }
    changed = true;
    const series = cutOwnedSeries({ entries }, ddId, cuts, calendar);
    // すべての年で覆い尽くされたら、直轄領の系列ごと削除する（空の錨だけでは系列を持てない）。
    if (series !== undefined) histories.push({ featureId: ddId, series });
    mintedOf.set(ddId, mintedEarlier);
  }
  const domains = root.histories.filter(isOwnDirectDomain).map((h) => h.featureId);
  // 直轄領を削らず、上位領域の外から境に接するだけの面とも、境の角を共有する（1 人目の直轄領の組み立てと同じ。B729）。
  const shareCorners = (from: DomainProject): DomainProject =>
    domains.reduce((project, ddId) => shareCornersOnBorder(project, ddId, childId, calendar), from);
  if (!changed) return { root: shareCorners(root), minted: [] };
  // 削りで新しく採番した頂点（直轄領の辺と、はみ出した新しい面の辺の交点）を、新しい面の辺にも追加する（B324 の
  // C-1。1 人目の直轄領を作る `materializeDirectDomainOverTime` と同じ処理）。削りで直轄領が参照しなくなった
  // 頂点のうち、兄弟の下位領域がまだ参照していて新しい面の辺の途中に乗るもの（以前に入れた交点）も、新しい面に
  // 追加する。
  let carved: DomainProject = { ...root, histories };
  for (const [ddId, minted] of mintedOf) {
    carved = shareDirectDomainCrossings(carved, ddId, new Set(minted.map((v) => v.id)), calendar, {
      vertices: [...(releasedOf.get(ddId)?.values() ?? [])],
      into: childId,
    });
  }
  return { root: shareCorners(carved), minted: [...mintedOf.values()].flat() };
}

/**
 * `parentId` が **どこかの年で** 「形を持ったまま下位領域を持つ」末端地物のまま残っているか（後始末の手順 3
 * で形を解けず、または面積を保てずに作り替えなかった年があるか）を判定する。調べる年は、親が末端地物として
 * 載る錨の始まりと、親を上位領域にする地物の錨の始まり（作り替えに失敗したときは親の錨が子の境で
 * 割れていないため、子の始まりでも調べる）。確定後に状態行で「整えられなかった」と表示するかの判定に使う
 * （`ui/add-settle-note.ts`）。描いた年の親しか見ないと、描いた年には集約地物でもより新しい年に末端地物へ戻る
 * 錨がある形を見落とす（2026-11-08 の審査の 3(c)）。純粋関数。
 */
export function parentLeftLeafWithChildren(root: DomainProject, parentId: FeatureId, calendar: Calendar): boolean {
  return leafWithChildrenTimes(root, parentId, calendar).length > 0;
}

/**
 * 記録 1 式についての {@link leafWithChildrenTimes} の結果。記録は書き換えずに新しい配列で置き換えるので、配列を
 * キーにできる。
 */
const leafYearsByHistories = new WeakMap<
  readonly FeatureHistory[],
  { readonly calendar: Calendar; readonly byParent: Map<FeatureId, readonly TimePoint[]> }
>();

/**
 * {@link parentLeftLeafWithChildren} が真になる年（対象の年のうち）。古い順で、重複はない。面の追加の確定では、整え
 * 直すか・却下するか・確定後に通知するかを同じ記録で判断するため、結果をキャッシュして 1 度だけ調べる。
 */
function leafWithChildrenTimes(root: DomainProject, parentId: FeatureId, calendar: Calendar): readonly TimePoint[] {
  let known = leafYearsByHistories.get(root.histories);
  if (known === undefined || known.calendar !== calendar) {
    known = { calendar, byParent: new Map() };
    leafYearsByHistories.set(root.histories, known);
  }
  let years = known.byParent.get(parentId);
  if (years === undefined) {
    years = findLeafWithChildrenTimes(root, parentId, calendar);
    known.byParent.set(parentId, years);
  }
  return years;
}

function findLeafWithChildrenTimes(root: DomainProject, parentId: FeatureId, calendar: Calendar): readonly TimePoint[] {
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
  return times
    .sort((a, b) => compare(a, b, calendar))
    .filter((t, i, sorted) => i === 0 || compare(sorted[i - 1]!, t, calendar) !== 0)
    .filter((t) => isLeafWithChildrenAt(root, parentId, t, calendar));
}

/** 地物 `parentId` が、`t` の年の記録で、形を持ったまま下位領域を持つ末端か。 */
function isLeafWithChildrenAt(root: DomainProject, parentId: FeatureId, t: TimePoint, calendar: Calendar): boolean {
  // 開くときの形の検査と同じく、末端地物を指したままの直轄領の記録も失敗の証拠になる。
  const state = effectiveStateAt(root, t, calendar);
  const parent = state.features.find((f) => f.id === parentId);
  return (
    parent !== undefined &&
    parent.kind === FEATURE_KIND.Leaf &&
    state.features.some((f) => f.id !== parentId && f.parentId === parentId)
  );
}

/**
 * 面情報 `childId` を追加した確定後の記録 `after` に、上位領域が形を持ったまま下位領域を持つ末端地物として残る
 * 年ができたら、確定させない（例外を投げる）。開くときの整合性チェックが不整合と判定する形なので、確定の時点で
 * 拒否する（要件定義書の原則 10）。確定前の記録 `before` ですでにその形だった年（読み込みの修復で「そのまま
 * 残す」を選んだファイル）は、この確定が作った形ではないので拒否しない。重なりの解決で新しい面情報が
 * 存在しなくなる年は残らないため、解決後の記録で確認する。
 */
export function refuseUnsettledParent(
  before: DomainProject,
  after: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  placed: readonly Vertex[],
): void {
  const parents = new Set<FeatureId>();
  for (const entry of after.histories.find((h) => h.featureId === childId)?.series.entries ?? []) {
    for (const f of entry.anchor.snapshot.features) {
      if (f.id === childId && f.kind === FEATURE_KIND.Leaf && f.parentId !== undefined) parents.add(f.parentId);
    }
  }
  for (const parentId of parents) {
    const year = leafWithChildrenTimes(after, parentId, calendar).find(
      (t) => !isLeafWithChildrenAt(before, parentId, t, calendar),
    );
    if (year === undefined) continue;
    const tried = tryMaterializeDirectDomainOverTime(after, parentId, calendar, { notBefore: year });
    const failure = tried.kind === 'failed' ? tried.failure : undefined;
    // 作り替えは全部の年で行うか行わないかのどちらかなので、整っていない最初の年ではなく、
    // 計算できなかった年を示す。
    const failedAt = failure?.at ?? year;
    const parent = failure?.leaf ?? featureRecordAtIn(after.histories, parentId, year, calendar);
    throw new AffiliationDirectDomainError(
      parentId,
      parent === undefined ? idToString(parentId) : featureDisplayName(parent),
      failedAt,
      failure?.stage ?? 'resolve',
      failure?.contact,
      MSG_ADD_OPERATION_NAME,
      compare(failedAt, at, calendar) === 0,
    );
  }
  refuseParentExpansion(before, after, childId, at, calendar, placed);
}

/** 輪をたどった経度の幅が 1 周に届き、東の端と西の端が同じ経線に並ぶか。 */
function reachesBothEnds(ring: Ring, byId: ReadonlyMap<VertexId, Vertex>): boolean {
  const cells = unwrapRingClosed(ring.vertexIds.flatMap((id) => byId.get(id)?.coordinate ?? [])).map((c) => toCell(c.lon));
  return Math.max(...cells) - Math.min(...cells) >= toCell(LONGITUDE_PERIOD);
}

/** 東西の端の両方に届く上位領域と、世界を一周する直轄領を持つ上位領域では、内側か境界に頂点を置いて土地を分ける追加で、
 * 描いた年の土地を広げない（FR-29）。交点が入る前の頂点で判定し、土地はほかの下位領域も含めて比べる。 */
function refuseParentExpansion(
  before: DomainProject,
  after: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  placed: readonly Vertex[],
): void {
  const child = featureRecordAtIn(after.histories, childId, at, calendar);
  if (child?.kind !== FEATURE_KIND.Leaf || child.parentId === undefined) return;
  const parentId = child.parentId;
  const { features, store } = effectiveStateAt(before, at, calendar);
  const parent = features.find((f) => f.id === parentId);
  if (!parent || !features.some((f) => f.kind === FEATURE_KIND.Leaf &&
    (f.id === parentId || (f.parentId === parentId && isDirectDomainLeaf(f))) &&
    f.shape.rings.some((ring) => ring.circlingSide !== undefined || reachesBothEnds(ring, store.byId)))) return;
  const original = leafWorldAreas(buildForest(features), store, [parentId])?.flat();
  if (original && placed.some((v) => locateInWorldArea(v.coordinate, original) === POINT_LOCATION.Outside)) return;
  const settled = effectiveStateAt(after, at, calendar);
  const drawn = resolveWorldArea(child.shape, settled.store);
  if (original && drawn && worldOverlapDeg2(original, drawn) === 0) return;
  const current = leafWorldAreas(buildForest(settled.features), settled.store, [parentId])?.flat();
  if (original && current && worldLandWithinRoundingOf(current, original)) return;
  throw new AffiliationDirectDomainError(parentId, featureDisplayName(parent), at, 'area-mismatch', undefined, MSG_ADD_OPERATION_NAME, true);
}

/**
 * 面 `childId`（`root` に追加済み。`at` は追加した年）の確定後の後処理。上の手順 1〜4 を行う。点・
 * 線や、上位領域のない面には何もしない。
 */
export function settleParentAfterAdd(
  root: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const child = featureRecordAtIn(root.histories, childId, at, calendar);
  if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return root;
  let parentId = child.parentId;
  if (parentId === undefined) return root;
  const stay = dissolvedStayAt(root.histories, parentId, at, calendar);
  if (stay !== undefined) return settleInsideDissolved(root, childId, parentId, at, stay.stopsAt, calendar);
  let parent = featureRecordAtIn(root.histories, parentId, at, calendar);
  if (parent === undefined) return root;

  let current = root;
  // 1. 直轄領の下には入れ子を作らない（「直轄領 直轄領」の鎖。旧 B39 の 1 回目）。
  if (isDirectDomainLeaf(parent) && parent.parentId !== undefined) {
    const to = parent.parentId;
    current = reparentOwnRecords(current, childId, parentId, to);
    parentId = to;
    parent = featureRecordAtIn(current.histories, parentId, at, calendar);
    if (parent === undefined) return current;
  }
  if (parent.kind !== FEATURE_KIND.Leaf && parent.kind !== FEATURE_KIND.Aggregate) return current;
  return carveAndMaterialize(current, childId, parentId, at, calendar);
}

/**
 * 重なりの解決を適用した後の記録 `root` で、追加した面 `childId` の上位領域が末端のまま残っている年があれば、もう
 * 一度後処理を行う。残っていなければ `root` をそのまま返す（B930）。
 */
export function settleParentAfterResolution(
  root: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const parentId = featureRecordAtIn(root.histories, childId, at, calendar)?.parentId;
  return parentId === undefined || !parentLeftLeafWithChildren(root, parentId, calendar)
    ? root
    : settleParentAfterAdd(root, childId, at, calendar);
}

/**
 * 解散の年の直轄領 `ownerId` の中に描いた面の後処理。その年の `ownerId` は通常の最上位の地物なので、通常の面の中に
 * 描いたときと同じく、`ownerId` を集約地物 ＋ 直轄領に作り替える。`ownerId` が再び直轄領の記録として存在する年
 * `stopsAt` からは、新しい面をその上位領域の下位領域にして、`ownerId` から差し引く（直轄領の中に描いたときと同じ）。
 */
function settleInsideDissolved(
  root: DomainProject,
  childId: FeatureId,
  ownerId: FeatureId,
  at: TimePoint,
  stopsAt: TimePoint | null,
  calendar: Calendar,
): DomainProject {
  let histories = releaseDissolvedAt(root.histories, [ownerId], at, calendar);
  const back = stopsAt === null ? undefined : featureRecordAtIn(histories, ownerId, stopsAt, calendar)?.parentId;
  if (stopsAt !== null && back !== undefined) {
    histories = repointParentWithin(histories, [childId], ownerId, back, [{ start: stopsAt, end: null }], calendar);
  }
  const settled = carveAndMaterialize({ ...root, histories }, childId, ownerId, at, calendar);
  return back === undefined ? settled : carveAndMaterialize(settled, childId, back, at, calendar);
}

/** {@link settleParentAfterAdd} の手順 2〜4。 */
function carveAndMaterialize(
  root: DomainProject,
  childId: FeatureId,
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  // 2. 既にある直轄領から削る。新しい面が覆い尽くす年の直轄領の記録は、ここで無くなる。手順 3 が、その記録に
  // あった改名を見失わず、その記録の id を新しい輪・頂点に振らないように、削る前の系列と id を取っておく。
  const historiesBefore = root.histories;
  const idsBefore = collectRawIds(root);
  const carved = carveDirectDomains(root, parentId, childId, calendar);
  // 3. 子を持つ末端の年を、集約地物 ＋ 直轄領に作り替える（直轄領は使い回す）。
  // 上位領域が存在しない年も、新しい面の所属は上位領域のまま書く（その年は読む側で最上位と読む。B191。所有者の
  // 答え 2026-12-10「錨は増やさない」）。
  const settled = materializeDirectDomainOverTime(carved.root, parentId, calendar, {
    reuseExistingDirectDomain: true,
    avoidIds: idsBefore,
    historiesBefore,
    crossingsBefore: carved.minted,
  });
  return shareJoinedEnds(root, settled, new Set([parentId]), at, calendar, MSG_ADD_OPERATION_NAME);
}
