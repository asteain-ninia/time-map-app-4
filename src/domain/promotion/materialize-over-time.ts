// 子を持つ末端を、すべての年で「集約地物 ＋ 直轄領」に作り替える。
//
// - 子の居る・居ないが変わる年で、親の歴史の錨を分ける。子の居ない年は末端のまま残る。子の顔ぶれや
//   形が変わるだけの年では、親を分けず、直轄領の区間だけを分ける。
// - 直轄領の区間の終わりは、親のその区間が実際に効いている終わり。親の新しい記録の上に、
//   古い直轄領を残さない。
// - 形を計算できないか面積を保てなければ、入力をそのまま返す。
//
// 採番は、プロジェクトのすべての id を避けて決定的に行う。同じ入力からは同じ id になる。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  effectiveEnd,
  normalizeSeries,
  withUniqueAnchorId,
  type AnchorEntry,
} from '../anchor-series';
import { timePointKey } from '../anchor-id';
import { cutSeries, splitSeriesAtTimes, type TimeInterval } from '../affiliation/series-intervals';
import { withName } from '../attributes';
import { carriedAttributesOf, changedCarriedAttributes } from '../editing/carry-forward';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  isDirectDomainLeaf,
  pruneVertexStore,
  type Feature,
  type LeafFeature,
  toShapelessAggregate,
} from '../feature';
import { firstOwnerHistories, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { createIdGeneratorState, nextRawId } from '../id-generator';
import {
  asAnchorId,
  asFeatureId,
  asRingId,
  asVertexId,
  idToString,
  type FeatureId,
  type VertexId,
} from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, isWithin, sortUniqueTimes } from '../time/normalized';
import type { TimePoint, TimeValue } from '../time/time-point';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { defaultDirectDomainName } from './direct-domain';
import { shareCornersOnBorder, shareDirectDomainCrossings } from './direct-domain-crossings';
import { parentLookAt, syncDirectDomainLooks } from './direct-domain-follow';
import { findMidEdgeContact, stageMayComeFromMidEdge, type MidEdgeContact } from './mid-edge-contact';
import {
  buildDirectDomainForLeaf,
  directDomainShapeKey,
  type DirectDomainMintPorts,
} from './promote';
import { landOfFeature, sameFeatureLand, type FeatureLand } from './land';
import { ownRingsAround, ownRingsOf, priorRingsOf, ringsAt, ringsInOrder, type RingsAt } from './ring-identity';

/** 作り替えに要るプロジェクトの一部（記録と、採番で避ける番号）。 */
export type HistoriesHolder = Pick<
  DomainProject,
  'histories' | 'snapMarks' | 'selectionRenames' | 'origins'
>;

/** プロジェクトで使っている地物・頂点・輪の id と、別のものに付けてはいけない id を集める。 */
export function collectRawIds(project: HistoriesHolder): Set<string> {
  const ids = new Set<string>();
  for (const history of project.histories) {
    ids.add(idToString(history.featureId));
    for (const entry of history.series.entries) {
      const snap = entry.anchor.snapshot;
      for (const v of snap.vertices.byId.keys()) ids.add(idToString(v));
      for (const f of snap.features) {
        ids.add(idToString(f.id));
        if (f.kind === FEATURE_KIND.Point) ids.add(idToString(f.vertexId));
        else if (f.kind === FEATURE_KIND.Line) {
          for (const vid of f.vertexIds) ids.add(idToString(vid));
        } else if (f.kind === FEATURE_KIND.Leaf) {
          for (const ring of f.shape.rings) {
            ids.add(idToString(ring.id));
            for (const vid of ring.vertexIds) ids.add(idToString(vid));
          }
        }
      }
    }
  }
  // 吸着マークが指す頂点も避ける。頂点が無くなってもマークは残るので、同じ id を別の頂点に
  // 付けると、マークがそれを指してしまう。
  for (const m of project.snapMarks ?? []) {
    ids.add(idToString(m.from));
    ids.add(idToString(m.to));
  }
  // 選択の対応が残っている間も、別の地物・角への同じ番号の再採番を防ぐ。
  for (const m of project.selectionRenames ?? []) {
    ids.add(idToString(m.ownerFeatureId));
    ids.add(idToString(m.from));
    ids.add(idToString(m.to));
  }
  // 由来の記録は、すべての年から削除した地物の番号も持ち続ける。同じ番号を別の地物に付けると、
  // それが元の地物として表示される。
  for (const o of project.origins ?? []) {
    ids.add(idToString(o.featureId));
    for (const s of o.sources) ids.add(idToString(s.id));
  }
  return ids;
}

/**
 * プロジェクトの id を避ける、決定的な採番関数（時刻は 0 で固定）。続けて呼んでも同じ id を
 * 2 度出さない。`alsoAvoid` は、`project` にもう無いが避ける id。
 */
export function deterministicMint(
  project: HistoriesHolder,
  alsoAvoid?: ReadonlySet<string>,
): (prefix: string) => string {
  const reserved = collectRawIds(project);
  if (alsoAvoid !== undefined) for (const id of alsoAvoid) reserved.add(id);
  let gen = createIdGeneratorState();
  const now = (): number => 0;
  return (prefix) => {
    const r = nextRawId(prefix, gen, now, reserved);
    gen = r.state;
    reserved.add(r.value);
    return r.value;
  };
}

/**
 * {@link deterministicMint} を、初めて採番するときに作る。すべての id を集めるので、何も書かない
 * 編集では作らない。
 */
export function lazyMint(project: HistoriesHolder, alsoAvoid?: ReadonlySet<string>): (prefix: string) => string {
  let minted: ((prefix: string) => string) | undefined;
  return (prefix) => {
    minted ??= deterministicMint(project, alsoAvoid);
    return minted(prefix);
  };
}

/**
 * その年の記録にあるすべての地物と頂点。
 *
 * 地物が存在するかの判定は通さない。確定の途中には、所属変更で末端地物の下へ移した
 * 直轄領のように、判定では存在しないと読まれる記録がある。通すと、その直轄領を下位領域に数えず、
 * 作り替えが失敗する。
 */
export function effectiveStateAt(
  project: Pick<DomainProject, 'histories'>,
  atTime: TimePoint,
  calendar: Calendar,
): { readonly features: readonly Feature[]; readonly store: VertexStore } {
  const slice = recordedSliceAt(firstOwnerHistories(project.histories), atTime, calendar);
  return { features: slice.features, store: sliceVertexStore(slice) };
}

/**
 * `history` の系列を、歴史の錨が効く区間の途中にある `times` で分ける
 * （{@link splitSeriesAtTimes}）。`shouldSplit` が偽を返す歴史の錨は分けない。どの年の地図も
 * 変わらない。
 */
export function splitHistoryAt(
  history: FeatureHistory,
  times: readonly TimePoint[],
  calendar: Calendar,
  shouldSplit?: (entry: AnchorEntry) => boolean,
): FeatureHistory {
  const series = splitSeriesAtTimes(history.series, history.featureId, times, calendar, shouldSplit);
  return series === history.series ? history : { featureId: history.featureId, series };
}

/**
 * どこかの年に `targetId` の子孫として記録されている地物の id。候補の年を拾うためのもので、
 * その年に子孫かどうかは {@link directChildrenAt} が決める。
 */
export function descendantIdsEver(project: HistoriesHolder, targetId: FeatureId): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const history of project.histories) {
      for (const entry of history.series.entries) {
        for (const f of entry.anchor.snapshot.features) {
          if (f.id === targetId || out.has(f.id) || f.parentId === undefined) continue;
          if (f.parentId === targetId || out.has(f.parentId)) {
            out.add(f.id);
            grew = true;
          }
        }
      }
    }
  }
  return out;
}

/**
 * `targetId` の子孫の記録が始まる年と、実際に効く終わりの年（昇順・重複なし）。子の出入りや形が
 * 変わりうるのは、この年だけ。
 *
 * 孫以下も見る。子が集約地物で、孫の形だけが新しい年に変わることがある。
 */
export function childBoundaryCandidates(
  project: HistoriesHolder,
  targetId: FeatureId,
  calendar: Calendar,
): TimePoint[] {
  const descendants = descendantIdsEver(project, targetId);
  const found: TimePoint[] = [];
  for (const history of project.histories) {
    const entries = history.series.entries;
    entries.forEach((entry, i) => {
      const hasChild = entry.anchor.snapshot.features.some((f) => descendants.has(f.id));
      if (!hasChild) return;
      found.push(entry.start);
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null) found.push(end);
    });
  }
  return sortUniqueTimes(found, calendar);
}

function includesTime(times: readonly TimePoint[], t: TimePoint, calendar: Calendar): boolean {
  return times.some((x) => compare(x, t, calendar) === 0);
}

/**
 * `atTime` に効いている地物・頂点と、`targetId` の直接の子。作り直す直轄領 `excludeId` は
 * 数えない。
 */
interface ChildrenAt {
  readonly features: readonly Feature[];
  readonly store: VertexStore;
  /** 階層の森が数える直接の子（親がその年に居るときだけ。直轄領を作るときに引く並び）。 */
  readonly childIds: readonly FeatureId[];
  /** `targetId` を上位領域に指定している地物があるか。親がその年に存在しなくても数える。 */
  readonly hasDeclaredChild: boolean;
}

function directChildrenAt(
  project: HistoriesHolder,
  targetId: FeatureId,
  excludeId: FeatureId | undefined,
  atTime: TimePoint,
  calendar: Calendar,
): ChildrenAt {
  // 作り替える前の末端地物の下に置いた直轄領も、作り替えの材料として読む。
  const state = effectiveStateAt(project, atTime, calendar);
  const features =
    excludeId === undefined ? state.features : state.features.filter((f) => f.id !== excludeId);
  const childIds = directChildIds(buildForest(features), targetId);
  const hasDeclaredChild = features.some((f) => f.id !== targetId && f.parentId === targetId);
  return { features, store: state.store, childIds, hasDeclaredChild };
}

/**
 * その年の子から作る直轄領の形のキー。同じ間は、直轄領を分けなくてよい。
 *
 * 実際に組み立てる `directDomainShapeKey` を通すので、作り方とずれない。子は、作るときと同じ
 * 記録の並びで渡す。並べ替えると、同じ座標に別の id の頂点があるときに、使う id が変わる。
 */
function childShapeKey(targetId: FeatureId, children: ChildrenAt): string {
  const leaf = children.features.find((f): f is LeafFeature => f.id === targetId && f.kind === FEATURE_KIND.Leaf);
  if (leaf === undefined) return 'unresolved';
  return directDomainShapeKey(leaf, buildForest(children.features), children.store, children.childIds) ?? 'unresolved';
}

/**
 * `targetId` が末端として記録されている歴史の錨を、子の居る・居ないが変わる年で分ける。
 *
 * 子の顔ぶれ・形・名前が変わる年では分けない。親に、利用者が置いていない歴史の錨が増えるため。
 */
function splitLeafWhereChildrenComeAndGo<P extends HistoriesHolder>(
  project: P,
  targetId: FeatureId,
  excludeId: FeatureId | undefined,
  candidates: readonly TimePoint[],
  calendar: Calendar,
  inScope: (entry: AnchorEntry) => boolean,
): P {
  const boundaries: TimePoint[] = [];
  // 親が存在しない年でも子を数える。数えないと、親が現れる年を、子が増えた年とみなしてしまう。
  let hadChild = false;
  for (const t of candidates) {
    const hasChild = directChildrenAt(project, targetId, excludeId, t, calendar).hasDeclaredChild;
    if (hasChild !== hadChild) boundaries.push(t);
    hadChild = hasChild;
  }
  if (boundaries.length === 0) return project;
  const isLeafHere = (entry: AnchorEntry): boolean => {
    const here = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    return here !== undefined && here.kind === FEATURE_KIND.Leaf && inScope(entry);
  };
  const times = sortUniqueTimes(boundaries, calendar);
  let changed = false;
  const histories = project.histories.map((history) => {
    const split = splitHistoryAt(history, times, calendar, isLeafHere);
    if (split !== history) changed = true;
    return split;
  });
  return changed ? { ...project, histories } : project;
}

/** 直轄領の歴史の錨の id。直轄領の id と始まりの年で決まる。 */
function directDomainAnchorId(ddId: FeatureId, start: TimePoint): string {
  return `repair-dd:${idToString(ddId)}@${timePointKey(start)}`;
}

/** 1 つの錨の書き換え: その錨の末端を集約地物にする。 */
interface LeafPromotion {
  readonly historyIndex: number;
  readonly entryIndex: number;
  readonly promoted: Feature;
}

/** 作り替える前の、ある年の土地（元の形 ∪ 子の和）と、その年で断るときの答え。 */
interface LandBefore<P extends HistoriesHolder> {
  readonly at: TimePoint;
  readonly land: FeatureLand;
  readonly failed: (stage: 'resolve' | 'area-mismatch') => MaterializeOverTimeResult<P>;
}

/** 直轄領の 1 区間: 作った直轄領とその頂点、[start, end)。 */
interface DirectDomainInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly directDomain: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/**
 * `history` を、`targetId` の直轄領として使い回してよいか。
 *
 * 作り替えは、直轄領の系列を書き換える。別の上位領域の下位領域として記録された年があると、
 * その記録を消してしまうので、使い回さずに新しい直轄領を採番する。
 */
function staysDirectDomainOf(history: FeatureHistory, targetId: FeatureId): boolean {
  return (
    history.series.entries.length > 0 &&
    history.series.entries.every((e) => {
      const own = e.anchor.snapshot.features.find((f) => f.id === history.featureId);
      return own !== undefined && isDirectDomainLeaf(own) && own.parentId === targetId;
    })
  );
}

/** 追加の後始末は、移す地物を持たない。 */
const NO_FEATURE_IDS: ReadonlySet<FeatureId> = new Set();

/**
 * `targetId` の直轄領として使い回す履歴。条件を満たす候補のうち、記録の並びで最初のもの。いま移す
 * 地物（`moving`）と、使い回せない履歴（{@link staysDirectDomainOf}）は除く。
 */
export function directDomainToReuse(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
  moving: ReadonlySet<FeatureId>,
): FeatureHistory | undefined {
  return histories.find((h) => !moving.has(h.featureId) && staysDirectDomainOf(h, targetId));
}

/** 使い回す直轄領の記録（始まりの古い順）。 */
function directDomainRecordsOf(
  history: FeatureHistory | undefined,
  ddId: FeatureId,
  targetId: FeatureId,
  calendar: Calendar,
): ReusedRecord[] {
  const records: ReusedRecord[] = [];
  const entries = history?.series.entries ?? [];
  entries.forEach((e, i) => {
    const own = e.anchor.snapshot.features.find(
      (f): f is LeafFeature => f.id === ddId && isDirectDomainLeaf(f) && f.parentId === targetId,
    );
    if (own !== undefined) records.push({ start: e.start, end: effectiveEnd(entries, i, calendar), record: own });
  });
  return records.sort((a, b) => compare(a.start, b.start, calendar));
}

/** 確定より新しい年の改名として記録されているため、今回の名前を付けない区間。 */
function nameChangeIntervalsAfter(records: readonly ReusedRecord[], from: TimePoint, calendar: Calendar): readonly TimeInterval[] {
  return records.filter((r, i) =>
    i > 0 &&
    records[i - 1]!.record.attributes.name !== r.record.attributes.name &&
    compare(r.start, from, calendar) > 0,
  ).map(({ start, end }) => ({ start, end }));
}

/**
 * `atTime` から始まる区間の、名前・色などの元にする記録。その区間の直前に効いていた直轄領の
 * 記録を使い、無ければ直後の記録を使う。最初の記録を使うと、直轄領を改名した後の区間が、
 * 改名する前の名前に戻る。
 */
function recordInEffectAt(
  records: readonly ReusedRecord[],
  atTime: TimePoint,
  calendar: Calendar,
): LeafFeature | undefined {
  let found = records[0]?.record;
  for (const r of records) {
    if (compare(r.start, atTime, calendar) > 0) break;
    found = r.record;
  }
  return found;
}

/** 予告の名前を、作り替えのときと同じ区間の型で読む。形の計算は繰り返さない。 */
export function directDomainTemplateAt(
  history: FeatureHistory | undefined, ddId: FeatureId, targetId: FeatureId,
  time: TimePoint, calendar: Calendar,
): LeafFeature | undefined {
  return recordInEffectAt(directDomainRecordsOf(history,ddId,targetId,calendar),time,calendar);
}

/**
 * 使い回す直轄領 `history` の、`atTime` から始まる区間の元にする記録。所属変更のパネルが、
 * 入力欄が空のときの既定の名前として表示する。
 */
export function reusedDirectDomainRecordAt(
  history: FeatureHistory,
  targetId: FeatureId,
  atTime: TimePoint,
  calendar: Calendar,
): LeafFeature | undefined {
  return recordInEffectAt(directDomainRecordsOf(history, history.featureId, targetId, calendar), atTime, calendar);
}

export interface MaterializeOverTimeOptions {
  /**
   * 既にある直轄領を使い回す。`targetId` が使い回せる直轄領（{@link directDomainToReuse}）を
   * 持っていれば、同じ id のまま、作り替えた年の区間を足す。
   */
  readonly reuseExistingDirectDomain?: boolean;
  /**
   * 新しく作る直轄領の id の元（所属変更の提案が採番したもの）。使い回す直轄領があれば使わない。
   * id が既に使われていれば、採番し直す。名前と色は使わず、区間ごとに、その年の末端から作る。
   */
  readonly directDomainTemplate?: LeafFeature;
  /**
   * 使い回す直轄領の id。`reuseExistingDirectDomain` より優先して確認する。所属変更の確定が、編集の
   * 前から `targetId` の直轄領だったものを渡す。確定の途中の記録から探すと、いま移した、別の
   * 上位領域の直轄領を選んでしまう。
   */
  readonly reuseDirectDomainId?: FeatureId;
  /** この年より前に始まる歴史の錨には触らない。所属変更の確定が、確定の年を渡す。 */
  readonly notBefore?: TimePoint;
  /**
   * この区間に重なる歴史の錨だけを作り替える。存続期間の編集が、新しく「下位領域を持つ末端」
   * になった区間を渡す。ほかの年に同じ形があっても、変更しない。
   */
  readonly within?: readonly TimeInterval[];
  /**
   * 採番で避ける id を追加する。所属変更の確定が、編集の前のすべての id を渡す。渡された記録だけを
   * 避けると、同じ確定で消えた地物の id を、新しい地物に付けることがある。
   */
  readonly avoidIds?: ReadonlySet<string>;
  /**
   * 編集の前のすべての履歴。使い回す直轄領の、新しい区間の名前・色などをここから取る。追加の
   * 後始末は、先に直轄領を削って、覆い尽くされた年の記録を無くすので、削った後の記録からは改名を
   * 読み取れない。
   */
  readonly historiesBefore?: readonly FeatureHistory[];
  /**
   * 同じ確定で先に採番した、直轄領と下位領域の境の交点。同じ座標では採番せずに使い、
   * 年によって別の頂点にならないようにする。
   */
  readonly crossingsBefore?: readonly Vertex[];
  /**
   * 新しく作成する直轄領の区間のうち、`from` 以後に始まるものの名前（所属変更のダイアログで付けた
   * 名前）。既定の名前より優先する。区間の外の歴史の錨と、`from` より新しい年に改名した記録が
   * 効いている区間は、そのまま残す。
   */
  readonly directDomainName?: { readonly name: string; readonly from: TimePoint };
}

/**
 * 作り替えられなかった年・末端地物・止まった段階。`resolve` は末端と下位領域を合わせた形を
 * 計算できない、`area-mismatch` は作り替えの前後で面積が合わない。ほかは
 * `buildDirectDomainForLeaf` の段階。
 */
export interface DirectDomainOverTimeFailure {
  /** 作り替えられなかった区間の始まり。 */
  readonly at: TimePoint;
  /** その年の記録にある末端（`targetId`）。 */
  readonly leaf: LeafFeature;
  readonly stage: 'resolve' | 'world-circling' | 'original' | 'children' | 'diff' | 'add-up' | 'build' | 'long-edge' | 'area-mismatch';
  /**
   * その年に、面の頂点が別の面の辺の途中に乗っている所。断る際のメッセージで、原因と直し方を
   * 示すのに使う。それが原因になりうる段階で止まったときだけ探す（`stageMayComeFromMidEdge`）。
   */
  readonly contact?: MidEdgeContact;
}

/** 本体が今回作る名前の区間。指定が無いときは、新しく書く名前の全区間。保存する記録には入れない。 */
export interface GeneratedDirectDomainNamePeriod extends TimeInterval {
  readonly ownerId: FeatureId;
  readonly directDomainId: FeatureId;
}

/** {@link tryMaterializeDirectDomainOverTime} の結果。 */
export type MaterializeOverTimeResult<P extends HistoriesHolder = DomainProject> =
  | { readonly kind: 'materialized'; readonly project: P; readonly namePeriods: readonly GeneratedDirectDomainNamePeriod[] }
  /** 子を持つ末端の錨が 1 つも無い（することが無い）。 */
  | { readonly kind: 'no-children' }
  /** 形が解けない・面積が保てない錨があった（何も書き換えていない）。 */
  | { readonly kind: 'failed'; readonly failure: DirectDomainOverTimeFailure };

/**
 * `targetId` が「子を持つ末端」として記録されているすべての歴史の錨で、末端を集約地物に作り
 * 替え、直轄領を下位領域として足す。
 *
 * 直轄領は 1 つの id で、作り替えた区間ごとに歴史の錨を持つ。対象が無いか、1 つでも作り
 * 替えられない歴史の錨があれば、入力をそのまま返す。
 */
export function materializeDirectDomainOverTime<P extends HistoriesHolder>(
  input: P,
  targetId: FeatureId,
  calendar: Calendar,
  options: MaterializeOverTimeOptions = {},
): P {
  const result = tryMaterializeDirectDomainOverTime(input, targetId, calendar, options);
  return result.kind === 'materialized' ? result.project : input;
}

/** 使い回す直轄領の 1 本の記録と、その始まり。 */
interface ReusedRecord {
  readonly start: TimePoint;
  /** その記録が実際に効く終わり（終わりなしなら null）。 */
  readonly end: TimePoint | null;
  readonly record: LeafFeature;
}

/** 1 つの直轄領の区間を作った結果（主ループの小区間ごと）。 */
interface BuiltInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly directDomain: LeafFeature | undefined;
  readonly vertices: readonly Vertex[];
}

/**
 * {@link materializeDirectDomainOverTime} と同じ処理で、作り替えられなかったときに、どの年のどの
 * 段階で止まったかを返す。
 */
export function tryMaterializeDirectDomainOverTime<P extends HistoriesHolder>(
  input: P,
  targetId: FeatureId,
  calendar: Calendar,
  options: MaterializeOverTimeOptions = {},
): MaterializeOverTimeResult<P> {
  // 名指しされた系列も、使い回してよいかをもう一度確かめる。
  const reuseId = options.reuseDirectDomainId;
  const named = reuseId === undefined ? undefined : input.histories.find((h) => h.featureId === reuseId);
  const existing =
    reuseId !== undefined
      ? named !== undefined && staysDirectDomainOf(named, targetId)
        ? named
        : undefined
      : options.reuseExistingDirectDomain === true
        ? directDomainToReuse(input.histories, targetId, NO_FEATURE_IDS)
        : undefined;
  // 使い回す直轄領がどの年に居ても（古い区間の続きとして）、子には数えない。作り直す。
  const reusedId = existing?.featureId;
  // 使い回す直轄領の、区間を抜く前の系列。
  const recordSource =
    (reusedId === undefined ? undefined : options.historiesBefore?.find((h) => h.featureId === reusedId)) ?? existing;
  const reusedRecords =
    reusedId === undefined ? [] : directDomainRecordsOf(recordSource, reusedId, targetId, calendar);
  // 区間ごとの、名前・色などの元。使い回す直轄領が無ければ、その区間の末端地物から作る。
  const templateAt = (atTime: TimePoint): LeafFeature | undefined => recordInEffectAt(reusedRecords, atTime, calendar);
  // 使い回す直轄領が、名前・色などを変えた記録の開始年。新しい区間をここでも分け、その年からの
  // 名前・色を残す。
  const reusedChangeStarts = reusedRecords
    .filter(
      (r, i) =>
        i > 0 &&
        changedCarriedAttributes(carriedAttributesOf(reusedRecords[i - 1]!.record), carriedAttributesOf(r.record))
          .length > 0,
    )
    .map((r) => r.start);
  // ダイアログで付けた名前を付ける区間か。
  const namedFrom = options.directDomainName;
  // 付けた名前が利用者の選んだ名前か（確定の年の既定の名前と比べる）。
  const namedAtFrom = namedFrom === undefined ? undefined : parentLookAt(input.histories, targetId, namedFrom.from, calendar);
  const givenDefault = namedAtFrom === undefined ? undefined : defaultDirectDomainName(namedAtFrom.name);
  const reservedNames = namedFrom === undefined ? [] : nameChangeIntervalsAfter(reusedRecords, namedFrom.from, calendar);
  const takesGivenName = (atTime: TimePoint): boolean =>
    namedFrom !== undefined && compare(atTime, namedFrom.from, calendar) >= 0 &&
    !reservedNames.some((r) => isWithin(atTime, r.start, r.end, calendar));

  // 子の記録の境目の年のうち、子の居る・居ないが変わる年で親の錨を割る。
  const candidates = childBoundaryCandidates(input, targetId, calendar);
  const subCandidates = sortUniqueTimes([...candidates, ...reusedChangeStarts], calendar);
  const notBefore = options.notBefore;
  const within = options.within;
  const overlapsWithin = (start: TimeValue, end: TimeValue | null): boolean =>
    within === undefined ||
    within.some((iv) => intervalsOverlap(start, end, iv.start, iv.end, calendar));
  const inScope = (entry: AnchorEntry): boolean =>
    (notBefore === undefined || compare(entry.start, notBefore, calendar) >= 0) && overlapsWithin(entry.start, entry.end);
  const project = splitLeafWhereChildrenComeAndGo(input, targetId, reusedId, candidates, calendar, inScope);

  const mint = deterministicMint(project, options.avoidIds);
  // 直轄領の id は、どの歴史の錨でも同じ。提案の id は、確定の年の地物だけを避けて
  // 採番したものかもしれないので、ほかの年で使われていれば採番し直す。
  const templateId = options.directDomainTemplate?.id;
  const templateIdFree =
    templateId !== undefined &&
    !collectRawIds(project).has(idToString(templateId)) &&
    options.avoidIds?.has(idToString(templateId)) !== true;
  const ddId = reusedId ?? (templateIdFree ? templateId : asFeatureId(mint('f')));
  // 古い区間で採番した頂点を新しい区間へ渡し、同じ交点を同じ id にする。`mintedIds` は、
  // 採番したがまだ渡していない頂点の id。
  const mintedIds = new Set<VertexId>();
  const mintedEarlier: Vertex[] = [...(options.crossingsBefore ?? [])];
  const ports: DirectDomainMintPorts = {
    nextVertexId: () => {
      const id = asVertexId(mint('v'));
      mintedIds.add(id);
      return id;
    },
    nextRingId: () => asRingId(mint('r')),
    nextFeatureId: () => asFeatureId(mint('f')),
  };

  // 輪の id は、直轄領自身のほかの年の輪のものを優先し（近い年から）、無ければ元の面の輪のものを
  // 使う。頂点の削除は、同じ地物の記録の間だけで、同じ id の輪に反映される。元の面の
  // id を優先すると、直轄領の記録どうしで id が食い違い、削除が反映されない。
  const ownRings: RingsAt[] = existing === undefined ? [] : [...ownRingsOf(existing.series.entries, existing.featureId)];

  const promotions: LeafPromotion[] = [];
  const intervals: DirectDomainInterval[] = [];
  const namePeriods: GeneratedDirectDomainNamePeriod[] = [];
  /**
   * 作り替えたすべての区間（直轄領が要らない区間も含む）。使い回す直轄領の古い区間を、
   * ここから取り除く。
   */
  const replaced: TimeInterval[] = [];
  /** 作り替える前の `targetId` の土地。最後に、作り替えた後の土地と比べる。 */
  const landsBefore: LandBefore<P>[] = [];

  for (let hi = 0; hi < project.histories.length; hi += 1) {
    const history = project.histories[hi]!;
    for (let ei = 0; ei < history.series.entries.length; ei += 1) {
      const entry = history.series.entries[ei]!;
      const here = entry.anchor.snapshot.features.find((f) => f.id === targetId);
      if (here === undefined || here.kind !== FEATURE_KIND.Leaf) continue; // この錨では末端でない。
      if (!inScope(entry)) continue; // 触らない年の錨。

      const entryEnd = effectiveEnd(history.series.entries, ei, calendar);
      if (!overlapsWithin(entry.start, entryEnd)) continue; // 触らない年の錨（実際に効く区間で見る）。
      const first = directChildrenAt(project, targetId, reusedId, entry.start, calendar);
      if (first.childIds.length === 0) continue; // この錨では子を持たない。

      // 直轄領の区間は、子の形が変わる年ごとに分ける。使い回す直轄領の名前・色などが変わった年でも
      // 分ける。
      const subStarts: TimePoint[] = [entry.start];
      let previousKey = childShapeKey(targetId, first);
      for (const t of subCandidates) {
        if (compare(t, entry.start, calendar) <= 0) continue;
        if (entryEnd !== null && compare(t, entryEnd, calendar) >= 0) break;
        const key = childShapeKey(targetId, directChildrenAt(project, targetId, reusedId, t, calendar));
        if (key !== previousKey || includesTime(reusedChangeStarts, t, calendar)) subStarts.push(t);
        previousKey = key;
      }

      let promoted: Feature | undefined;
      const built: BuiltInterval[] = [];
      for (let si = 0; si < subStarts.length; si += 1) {
        const atTime = subStarts[si]!;
        const subEnd = subStarts[si + 1] ?? entryEnd;
        const children = si === 0 ? first : directChildrenAt(project, targetId, reusedId, atTime, calendar);
        const { features, store, childIds } = children;
        const forest = buildForest(features);

        const failed = (
          stage: DirectDomainOverTimeFailure['stage'],
          recorded: LeafFeature = here,
        ): MaterializeOverTimeResult<P> => {
          const contact = stageMayComeFromMidEdge(stage)
            ? findMidEdgeContact(recorded, forest, childIds, store)
            : undefined;
          return {
            kind: 'failed',
            failure: { at: atTime, leaf: recorded, stage, ...(contact === undefined ? {} : { contact }) },
          };
        };
        const leaf = features.find((f) => f.id === targetId);
        if (leaf === undefined || leaf.kind !== FEATURE_KIND.Leaf) return failed('resolve'); // 守り。

        // 作り替える前の土地。子を持つ末端は「元の形 ∪ 子の和」と読む。
        const landBefore = landOfFeature(forest, store, targetId);
        if (landBefore === undefined) return failed('resolve', leaf);

        const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, ports, undefined, mintedEarlier,
          ringsInOrder(ownRingsAround(ownRings, atTime, calendar), priorRingsOf(leaf.shape, store.byId)));
        // 差分が解けない → 何も書き換えない（元の形を黙って失わない）。
        if (result.kind === 'unresolved') return failed(result.stage, leaf);

        let directDomain: LeafFeature | undefined;
        let newVertices: readonly Vertex[] = [];
        if (result.kind === 'domain') {
          for (const v of result.newVertices) {
            if (!mintedIds.delete(v.id)) continue;
            mintedEarlier.push(v);
          }
          // ダイアログで付けた名前は、利用者が名前を付けた印と一緒に記録する。確定の年の既定の
          // 名前と同じ文字列なら、どの区間にも印を付けない。区間ごとの既定の名前と比べると、
          // 上位領域が新しい年に改名している場合に、改名の年からだけ印が付く。
          const template = templateAt(atTime);
          const source = template ?? result.directDomain;
          const given = namedFrom !== undefined && takesGivenName(atTime);
          // 今回の名前を実際に使う小区間を、本体の判断からそのまま伝える。名前に指定が無ければ
          // 元の記録や上位領域から名前を決めて新しく書く区間を伝える。
          if (namedFrom === undefined || given) {
            namePeriods.push({ ownerId: targetId, directDomainId: ddId, start: atTime, end: subEnd });
          }
          const attributes = given ? withName(source.attributes, namedFrom.name) : source.attributes;
          const { directDomainNamedByUser: templateNamed, ...carried } = template === undefined ? {} : commonOptionalOf(template);
          const namedByUser = given ? namedFrom.name !== givenDefault : templateNamed === true;
          directDomain = createLeafFeature(ddId, attributes, source.color, result.directDomain.shape, {
            ...carried,
            parentId: targetId,
            ...(result.directDomain.directDomain === true ? { directDomain: true as const } : {}),
            ...(namedByUser ? { directDomainNamedByUser: true as const } : {}),
          });
          newVertices = result.newVertices;
          ownRings.push(ringsAt(atTime, directDomain.shape, createVertexStore([...newVertices]).byId));
        }
        // `empty` は、子が親を覆い尽くしていて、この区間に直轄領が要らない。

        landsBefore.push({ at: atTime, land: landBefore, failed: (stage) => failed(stage, leaf) });

        if (si === 0) promoted = toShapelessAggregate(leaf);
        built.push({ start: atTime, end: subEnd, directDomain, vertices: newVertices });
      }
      if (promoted === undefined) {
        // 守り（小区間は必ず 1 つはある）。
        return { kind: 'failed', failure: { at: entry.start, leaf: here, stage: 'resolve' } };
      }

      promotions.push({ historyIndex: hi, entryIndex: ei, promoted });
      for (const b of built) {
        replaced.push({ start: b.start, end: b.end });
        if (b.directDomain === undefined) continue;
        // 直轄領の区間は、親のこの片（の小区間）が実際に効いている区間。
        intervals.push({ start: b.start, end: b.end, directDomain: b.directDomain, vertices: b.vertices });
      }
    }
  }

  if (promotions.length === 0) return { kind: 'no-children' }; // どの錨でも子を持つ末端ではなかった。

  const promotionByKey = new Map<string, Feature>();
  for (const p of promotions) promotionByKey.set(`${p.historyIndex}:${p.entryIndex}`, p.promoted);

  // 作り替えた歴史の錨は、末端を集約地物に差し替え、使わなくなった頂点を取り除く。ほかの
  // 歴史の錨は、同じオブジェクトのまま。
  const histories: FeatureHistory[] = project.histories.map((history, hi) => {
    if (!promotions.some((p) => p.historyIndex === hi)) return history;
    const entries = history.series.entries.map((entry, ei) => {
      const promoted = promotionByKey.get(`${hi}:${ei}`);
      if (promoted === undefined) return entry;
      const snap = entry.anchor.snapshot;
      const features = snap.features.map((f) => (f.id === targetId ? promoted : f));
      return {
        anchor: {
          id: entry.anchor.id,
          snapshot: createAnchorSnapshot(features, pruneVertexStore(snap.vertices, features)),
        },
        start: entry.start,
        end: entry.end,
      };
    });
    return { featureId: history.featureId, series: { entries } };
  });

  const existingIndex = reusedId === undefined ? -1 : histories.findIndex((h) => h.featureId === ddId);
  if (intervals.length > 0 || existingIndex >= 0) {
    // 直轄領は自分の系列（所属変更の作った地物と同じ）。作り替えた区間ごとに 1 本の錨。
    const sorted = [...intervals].sort((a, b) => compare(a.start, b.start, calendar));
    // 作り替えたすべての区間を、古い履歴から先に取り除く。古い区間の続きが、新しい区間の中に
    // 残らないようにするため。
    const base: readonly AnchorEntry[] =
      existingIndex < 0 ? [] : cutSeries(histories[existingIndex]!.series, ddId, replaced, calendar).entries;
    const added: AnchorEntry[] = [];
    for (const iv of sorted) {
      const store = pruneVertexStore(createVertexStore([...iv.vertices]), [iv.directDomain]);
      const anchor = withUniqueAnchorId(
        [...base, ...added],
        createAnchor(
          asAnchorId(directDomainAnchorId(ddId, iv.start)),
          createAnchorSnapshot([iv.directDomain], store),
        ),
      );
      added.push(createAnchorEntry(anchor, iv.start, iv.end));
    }
    if (existingIndex < 0) {
      histories.push({ featureId: ddId, series: { entries: added } });
    } else {
      const series = normalizeSeries([...base, ...added], calendar);
      // 全部の年で覆い尽くされたら、直轄領の系列ごと無くす（空の系列は持てない）。
      if (series.entries.length > 0) histories[existingIndex] = { featureId: ddId, series };
      else histories.splice(existingIndex, 1);
    }
  }

  const minted = new Set(mintedEarlier.map((v) => v.id));
  const synced = syncDirectDomainLooks(histories, [targetId], project.histories, calendar);
  // 下位領域の歴史の錨はほかの年にも続くので、ある年の交点が、別の年の直轄領の辺の途中に
  // 来ることがある。そこにも交点を追加する。
  const crossed = shareDirectDomainCrossings({ ...project, histories: synced }, ddId, minted, calendar);
  const settled = shareCornersOnBorder(crossed, ddId, targetId, calendar);

  // 作り替えた後の土地が、前と同じかを確かめる。土地が保たれているかの検査は、ここにしか無い。
  //
  // 比べるのは、下位領域の辺に交点を入れた後の記録。入れる前は、丸めた交点と下位領域の辺が
  // 目盛りより細い幅で重なり、集合演算が失敗することがある。丸めでできる細い片は、違いに数えない。
  for (const before of landsBefore) {
    const { features, store } = effectiveStateAt(settled, before.at, calendar);
    const after = landOfFeature(buildForest(features), store, targetId);
    if (after === undefined) return before.failed('resolve');
    if (!sameFeatureLand(before.land, after)) return before.failed('area-mismatch');
  }
  return { kind: 'materialized', project: settled, namePeriods };
}
