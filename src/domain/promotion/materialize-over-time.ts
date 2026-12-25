// 子を持つ末端を、**全部の年で** 集約地物 ＋ 直轄領（分け残し）に作り替える（FR-37）。
//
// 読み込みの修復（`persistence/repair.ts` の MaterializeDirectDomain）と、面の中に下位領域を描いた
// 確定の後始末（`editing/settle-after-add.ts`。B39）が共有する 1 本（開発ガイド §5.44）。2026-11-08 に
// 修復の中から切り出した。中身は修復が 2026-10-04 に直した形のまま（B92・再検証 3-1）:
//
//   - 子の **集合が変わる年**（現れる年・居なくなる年・顔ぶれの入れ替わる年）で親（末端）の錨を割ってから、
//     錨ごとに見る。親の錨の途中から居る子も見落とさず（1000 年に親・1100 年に子）、子の居なくなった年から
//     後ろの片は元の末端のまま残る。子の **形だけ** が変わる年（吸着先と一緒に動く B154、名前の変更）では親を
//     割らず、直轄領の区間だけを割る（B190。2026-11-08）。
//   - 直轄領の各区間の終わりは、親のその片が **実際に効いている終わり**（書かれた終わりと、親の次の錨の
//     始まりの早いほう）。親の後ろの記録の上に古い直轄領が居残らない。
//   - 形が解けない・面積が保てないときは、入力を **そのまま** 返す（壊すより残す。教訓 5.22）。
//
// 直轄領の形は promotion の `buildDirectDomainForLeaf`（元の形 − 子の和。元の頂点 id を座標の一致で引き継ぐ）、
// 末端 → 集約地物の遷移は `promoteFeature` で作る。集合演算はここでは書かない。
//
// 採番（教訓 5.37 / 5.20）: プロジェクトの全部の id を避ける決定的な採番（時刻は 0 で固定）なので、同じ入力から
// 同じ出力になる（確定の試し当てが何度呼ばれても同じ id になる）。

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
} from '../feature';
import type { GeoMultiPolygon } from '../geometry/index';
import { firstOwnerHistories, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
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
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { defaultDirectDomainName } from './direct-domain';
import { shareDirectDomainCrossings } from './direct-domain-crossings';
import { parentLookAt, syncDirectDomainLooks } from './direct-domain-follow';
import { findMidEdgeContact, stageMayComeFromMidEdge, type MidEdgeContact } from './mid-edge-contact';
import {
  buildDirectDomainForLeaf,
  directDomainShapeKey,
  promoteFeature,
  type DirectDomainMintPorts,
} from './promote';
import { landWithinRoundingOf } from './subtract-across-seam';

/**
 * 作り替えが読むプロジェクトの部分（記録と、採番で避ける番号を持つもの）。存続期間の編集は記録だけを持つので、
 * プロジェクトの全体でなくこれを受け取る（返すのは渡したものと同じ型）。
 */
export type HistoriesHolder = Pick<
  DomainProject,
  'histories' | 'snapMarks' | 'selectionRenames' | 'bundles' | 'retiredFeatureIds'
>;

/** プロジェクトのどこかにある地物・頂点・輪の id と、別のものに付けてはいけない id を全部（採番で避ける）。 */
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
  // 吸着の書き置きが指す頂点も避ける（指す頂点が後で消えても書き置きは残る。同じ id を別の頂点に付けると、
  // 書き置きがその頂点を指してしまう。B213）。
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
  // 作業リストは、削除した地物の番号も持ち続ける。同じ番号を別の地物に付けると、その地物が作業リストの一員として
  // 出る（B640）。開いている記録は無くなった番号の覚えを持ち、開く途中の記録は作業リストそのものを持つ。
  for (const id of project.retiredFeatureIds ?? []) ids.add(idToString(id));
  for (const bundle of project.bundles ?? []) for (const m of bundle.members) ids.add(m.featureId);
  return ids;
}

/**
 * プロジェクトの id を避ける決定的な採番（時刻は 0 で固定）。返す関数は呼ぶたびに `reserved` へ
 * 足すので、続けて呼んでも同じ id を 2 度出さない。`alsoAvoid` は、`project` にはもう無いが避ける id
 * （{@link MaterializeOverTimeOptions.avoidIds}）。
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

/** {@link deterministicMint} を、初めて採番するときに作る（記録の全部の id を集めるので、何も書かない編集では作らない）。 */
export function lazyMint(project: HistoriesHolder, alsoAvoid?: ReadonlySet<string>): (prefix: string) => string {
  let minted: ((prefix: string) => string) | undefined;
  return (prefix) => {
    minted ??= deterministicMint(project, alsoAvoid);
    return minted(prefix);
  };
}

/**
 * その年の記録の断面の全部の地物と頂点（`hierarchy/existence.ts` の `recordedSliceAt`。同じ id の地物は先に見えた
 * ほう）。呼び手は全部、確定の途中の記録を読む書く側（直轄領の作り替え・後始末・延ばした期間の形）なので、存在の
 * 読み取りを通さない（読み取った答えを記録へ書き戻さない。B191 の D8）。確定の途中には、所属変更で末端地物の下へ
 * 移した直轄領のように、読み取りでは存在しない記録がある。読み取りを通すと、その直轄領を下位領域に数えずに、
 * 行き先の作り替えが空振りして確定が投げた（問 2 の段 Q2-1 の前後の比べ）。
 */
export function effectiveStateAt(
  project: Pick<DomainProject, 'histories'>,
  atTime: TimePoint,
  calendar: Calendar,
): { readonly features: readonly Feature[]; readonly store: VertexStore } {
  const slice = recordedSliceAt(firstOwnerHistories(project.histories), atTime, calendar);
  const features: Feature[] = [];
  const seen = new Set<FeatureId>();
  for (const f of slice.features) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    features.push(f);
  }
  return { features, store: sliceVertexStore(slice) };
}

/**
 * `history` の系列を、錨の効いている区間の途中に来る `times` で割る（割った後ろの片は前の片の写しで、
 * 前の片の終わりを引き継ぐ。{@link splitSeriesAtTimes}）。`shouldSplit` が偽を返す錨は割らない。帳簿の割り方で、
 * どの年の姿も変えない。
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
 * `targetId` の子孫（どこかの錨で `targetId` を上位領域と書く地物と、そのまた下位領域、…）の id。
 * 年を問わず全部の錨から集める（候補の年を拾うため。その年に本当に子孫かは `directChildrenAt` が見る）。
 */
function descendantIdsEver(project: HistoriesHolder, targetId: FeatureId): ReadonlySet<FeatureId> {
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
 * `targetId` の子孫の記録の境目の年（子孫を載せる錨の **始まり** と **実際に効く終わり**）。
 * 子の集合や形が変わりうるのはこの年だけ。昇順で重複なし。純粋。
 *
 * 直接の子だけでなく孫以下の錨も見る（子が集約地物で孫の形だけが後の年で変わる形。候補が増えても、子の形の鍵
 * （`childShapeKey`）が同じ年では直轄領を割らないので、錨は増えない。GPT の審査 2026-11-08 の 1）。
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

/** `atTime` に効いている地物・頂点と、`targetId` の直接の子（作り直す直轄領 `excludeId` は数えない）。 */
interface ChildrenAt {
  readonly features: readonly Feature[];
  readonly store: VertexStore;
  /** 階層の森が数える直接の子（親がその年に居るときだけ。直轄領を作るときに引く並び）。 */
  readonly childIds: readonly FeatureId[];
  /** `targetId` を上位領域と書いている地物（親がその年に居なくても数える。集合の変わる年の判定に使う）。 */
  readonly declaredChildIds: readonly FeatureId[];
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
  const declaredChildIds = features.filter((f) => f.id !== targetId && f.parentId === targetId).map((f) => f.id);
  return { features, store: state.store, childIds, declaredChildIds };
}

/** 子の **集合** の鍵（id の並び。順序に依らない。区切り文字に依らない形で直列化する）。 */
function childSetKey(childIds: readonly FeatureId[]): string {
  return JSON.stringify(childIds.map(idToString).sort());
}

/**
 * 子の **形** の鍵: その年の直接の子から作る直轄領の形（座標と、その点で引く頂点 id）。作る 1 本
 * （`buildDirectDomainForLeaf`）をそのまま通す `promote.ts` の `directDomainShapeKey` なので、この鍵が同じ年の間は
 * 直轄領の形も引く id も同じ。和の内側の継ぎ目の点が動くだけでは割らず（B200）、子の頂点の id だけが同じ座標で
 * 付け替わる年は割る（B205）。子の並びも作るときと同じ（並べ替えると、同じ座標に別 id の子の頂点があるとき、
 * 鍵と作る直轄領で勝つ id が違った。GPT の審査）。作れない形はその旨を鍵にする（作るときに失敗して入力をそのまま返す）。
 *
 * 後始末の手順 2（`editing/settle-after-add.ts` の `shapeTimesThatChangeCarve`）は、既にある直轄領を新しい面 1 つで
 * **削った** 結果を比べる。ここは直轄領を **作る** ために、その年に効いている全部の子から作る形を比べる（どの系列に書かれた子も、
 * 集約地物の子も含む）。組み立てる元が違うので別の関数だが、組み立てた形から鍵を作る所は同じ 1 本
 * （`direct-domain.ts` の `builtDirectDomainShapeKey`。id と座標の両方を見る）。
 */
function childShapeKey(targetId: FeatureId, children: ChildrenAt): string {
  const leaf = children.features.find((f): f is LeafFeature => f.id === targetId && f.kind === FEATURE_KIND.Leaf);
  if (leaf === undefined) return 'unresolved';
  return directDomainShapeKey(leaf, buildForest(children.features), children.store, children.childIds) ?? 'unresolved';
}

/**
 * `targetId` が **末端として** 載っている錨を、`targetId` の **子の集合が変わる年** で割る（子が現れる年・
 * 居なくなる年・顔ぶれが入れ替わる年）。子の居る片だけが「子を持つ末端」として作り替えの対象になり、子の居なく
 * なった年から後ろの片は元の末端のまま残る（2026-10-04、B39 の戻しの再検証 3-1・2-1）。
 *
 * 子の錨の境目でも **集合の変わらない年では割らない**（B190。子の形が変わる・名前が変わるだけの年で親の錨を
 * 割ると、利用者が置いていない錨が親の時間軸に増えた）。子の形が変わる年は直轄領の区間だけを割る
 * （{@link materializeDirectDomainOverTime} の主ループ）。`forced` は、直轄領の要る・要らないが片の途中で
 * 変わるとき（子が親を覆い尽くすようになる年）に、集約地物の子の並びを揃えるために割る年。純粋。
 */
function splitLeafAtChildSetChanges<P extends HistoriesHolder>(
  project: P,
  targetId: FeatureId,
  excludeId: FeatureId | undefined,
  candidates: readonly TimePoint[],
  forced: readonly TimePoint[],
  calendar: Calendar,
  inScope: (entry: AnchorEntry) => boolean,
): P {
  const boundaries: TimePoint[] = [...forced];
  // 比べるのは「`targetId` を上位領域と書いている地物」の集合。親の居ない年（親より前から居る子。修復の入力）でも
  // 子を数え、親が現れる年を集合の変化と読み違えない（GPT の審査）。
  let previousKey = childSetKey([]);
  for (const t of candidates) {
    const key = childSetKey(directChildrenAt(project, targetId, excludeId, t, calendar).declaredChildIds);
    if (key !== previousKey) boundaries.push(t);
    previousKey = key;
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

/** 修復が作った直轄領の錨の id（直轄領の id と始まりの年で一意）。 */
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
  readonly land: GeoMultiPolygon;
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
 * `history`（直轄領の自分の系列）を、`targetId` の直轄領として使い回してよいか。作り替えは使い回す直轄領の
 * **自分の系列だけ** を書き換えるので、自分の系列に `targetId` の直轄領でない記録がある（別の上位領域へ所属変更
 * された年がある。2026-11-08 の GPT の審査 1。B219 の審査 1）と、その年からの記録（別の上位領域の下位領域としての
 * 記録）を新しい区間で上書きする。そのときは新しい直轄領を採番する（直轄領が 2 つになるが、記録は残る）。
 * 地物の記録は自分の系列の 1 本だけにある（記録の置き場は 1 通りで、同じ地物の歴史は 2 本にならない。B58。
 * 読み込みの検査の「持ち主の重複」の行は、修復で 1 本にしないと開かない）ので、ほかの系列は見ない。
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
 * `targetId` の直轄領として使い回す系列。**条件を満たす候補のうち、記録の並びで最初のもの**（直轄領は作られるときに
 * 必ず自分の系列を持つ。所属変更・読み込みの修復・追加の後始末）。いま移す地物（`moving`）だった直轄領と、
 * 使い回せない系列（{@link staysDirectDomainOf}）は飛ばして次を見る（無ければ undefined。新しく作る）。
 * 追加の後始末（{@link MaterializeOverTimeOptions.reuseExistingDirectDomain}）、所属変更の確定（**編集の前の** 記録に
 * 当てて {@link MaterializeOverTimeOptions.reuseDirectDomainId} に渡す）、押す前の所属変更のダイアログの予告が、
 * この 1 本で選ぶ。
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

/**
 * `atTime` から始まる区間の型: その区間の **直前に効いていた** 直轄領の記録（始まりが `atTime` 以前の、最後の
 * 記録）。保存した名前・色は後ろの記録へ引き継がれるので（`editing/carry-forward.ts`）、後からできる区間も同じ
 * 向きに読む。前に記録が無い区間（直轄領より前の年）だけ、直後の記録。系列の最初の記録を全部の区間の型にすると、
 * 直轄領を改名した後にできる区間が、改名の前の名前・色に戻った。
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
 * 使い回す直轄領 `history`（{@link directDomainToReuse}）の、`atTime` から始まる区間に入る記録（名前・色などの型）。
 * 作り替えが新しい区間に入れるものと同じ。所属変更の板が、空欄のときの名前として見せる。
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
   * **既にある直轄領を使い回す**（B39。所有者の裁定 2026-11-03「直轄領を 1 つに保つ」）。`targetId` が
   * ほかの年に使い回せる直轄領（{@link directDomainToReuse}）を既に持っていれば、その id のまま、作り替えた年の区間を
   * その系列へ足す（名前・色などは、足す区間の直前に効いていたその直轄領の記録のもの。前に記録が無ければ
   * 直後の記録）。無ければ新しく作る。読み込みの修復は渡さない
   * （いままでどおり毎回新しく作る）。
   */
  readonly reuseExistingDirectDomain?: boolean;
  /**
   * **新しく作る直轄領の id**（所属変更の確定。提案が採番した id を運ぶ。B199）。使い回す直轄領があればそちらが勝つ。
   * id がプロジェクトのどこかで使われていれば、id だけ採番し直す。渡さなければ採番する。名前・色は運ばない: 新しく
   * 作る区間の名前・色は、区間ごとのその年の末端から作る（`directDomainLookOf`。名前は最後に上位領域のその年の名前に
   * 揃える。B303。`direct-domain-follow.ts`）。ダイアログで付けた名前は {@link directDomainName}。
   */
  readonly directDomainTemplate?: LeafFeature;
  /**
   * **使い回す直轄領を id で名指しする**（`reuseExistingDirectDomain` より先に見る）。所属変更の確定が、編集の
   * **前から** `targetId` の直轄領だったものを渡す。確定の途中の記録から探すと、いま `targetId` の下へ移した
   * 地物が別の上位領域の直轄領だった（印を持つ）とき、それを使い回す相手に選んで形を書き換えてしまう。
   */
  readonly reuseDirectDomainId?: FeatureId;
  /**
   * **この年より前に始まる錨には触らない**（割りもしない）。所属変更の確定が確定の年を渡す。確定の年より前の
   * 記録に「子を持つ末端」が残っていても（読み込みで「そのまま残す」を選んだ形）、今回の操作では作り替えない。
   */
  readonly notBefore?: TimePoint;
  /**
   * **この区間に重なる錨だけを作り替える**（割るのも、この区間に重なる錨だけ）。存続期間の編集が、その編集で新しく「下位領域を
   * 持つ末端」になった区間を渡す（問 2 の段 Q2-12a。`affiliation/leaf-parent-settle.ts`）。同じ上位領域が編集の前から別の年に
   * この形を持っていても（読み込みで「そのまま残す」を選んだファイル）、その年は今回の編集では触らない。割るかどうかは錨の
   * 書かれた終わりで見る（次の錨の始まりで先に終わる錨も割る候補に入るが、割られるのは子の集合が変わる年だけ）。
   */
  readonly within?: readonly TimeInterval[];
  /**
   * **採番で避ける id を足す**（渡した記録の id に加えて避ける）。所属変更の確定が、**編集の前の** 全部の id
   * （`collectRawIds`）を渡す。確定は、空になった上位領域を消した後の記録を渡してくるので、渡された記録だけを
   * 避けると、同じ確定で消えた地物の id を新しい直轄領・頂点・輪に振りうる（1 つの操作の前後で、同じ id が別の
   * 地物を指す）。`directDomainTemplate` の id も、ここにあれば使わずに採番し直す。
   */
  readonly avoidIds?: ReadonlySet<string>;
  /**
   * **編集の前の全部の系列**（使い回す直轄領の新しい区間の名前・色などの型を、渡した記録ではなく、ここにある
   * その直轄領の系列から引く）。追加の後始末は、作り替える前に既にある直轄領から新しい面を削り、覆い尽くされた年の
   * 記録を無くす。その記録で改名していたら、削った後の系列からは読めない。どの直轄領を使い回すかは、今までどおり
   * 渡した記録から決める（ここに使い回す直轄領の系列が無ければ、渡した記録から引く）。
   */
  readonly historiesBefore?: readonly FeatureHistory[];
  /**
   * **この作り替えが新しく書く直轄領の区間のうち、`from` 以後に始まるものの名前**（所属変更のダイアログで付けた名前。
   * B219）。使い回す直轄領の記録から取った名前・提案の型の名前・既定名称より勝つ。区間の外にある編集の前からの錨は
   * 書き換えない（後の年の改名を消さない。B219 の審査 3 回目の 1）。新しく書く区間どうしでは、区間ごとの既定名称
   * （その年の親の名前から作る）の違いに負けない（同 2）。使い回す直轄領の、`from` より後に改名した記録が効いている
   * 年の区間（作り替えで作り直す編集の前からの錨）は、その記録の名前のまま（同 3）。
   */
  readonly directDomainName?: { readonly name: string; readonly from: TimePoint };
}

/**
 * 作り替えられなかった年と、その年の末端と、止まった段。`resolve` は末端と子を合わせた形が解けない、
 * `area-mismatch` は作り替えの前後で面積が合わない。ほかは `buildDirectDomainForLeaf` の段（`children` は
 * 子の形が解けない。ほかは末端の形か、末端から子を引く計算）。
 */
export interface DirectDomainOverTimeFailure {
  /** 作り替えられなかった区間の始まり。 */
  readonly at: TimePoint;
  /** その年の記録にある末端（`targetId`）。 */
  readonly leaf: LeafFeature;
  readonly stage: 'resolve' | 'world-circling' | 'original' | 'children' | 'diff' | 'add-up' | 'build' | 'long-edge' | 'area-mismatch';
  /**
   * その年に、面情報の頂点が別の面情報の辺の途中に乗っている所（T 字。B198）があれば 1 つ。断りの文が原因と
   * 直し方を言うのに使う。T 字が原因になりうる段で止まったときだけ探す（`stageMayComeFromMidEdge`）。
   */
  readonly contact?: MidEdgeContact;
}

/** {@link tryMaterializeDirectDomainOverTime} の結果。 */
export type MaterializeOverTimeResult<P extends HistoriesHolder = DomainProject> =
  | { readonly kind: 'materialized'; readonly project: P }
  /** 子を持つ末端の錨が 1 つも無い（することが無い）。 */
  | { readonly kind: 'no-children' }
  /** 形が解けない・面積が保てない錨があった（何も書き換えていない）。 */
  | { readonly kind: 'failed'; readonly failure: DirectDomainOverTimeFailure };

/**
 * `targetId` が「子を持つ末端」として載っている **全部の錨** で、末端を集約地物に作り替え、直轄領
 * （元の形 − 子の和）を下位領域として足す。直轄領は 1 つの id で、作り替えた区間ごとに錨を持つ自分の系列。
 * 子を持つ末端の錨が無ければ、または形が解けない・面積が保てない錨が 1 つでもあれば、入力を **そのまま**
 * 返す。純粋。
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

/**
 * {@link materializeDirectDomainOverTime} と同じ 1 本で、作り替えられなかったときに **どの年のどの段で**
 * 止まったかを返す（所属変更の確定が、断る文に年と地物の名前を入れるのに使う）。
 */
export function tryMaterializeDirectDomainOverTime<P extends HistoriesHolder>(
  input: P,
  targetId: FeatureId,
  calendar: Calendar,
  options: MaterializeOverTimeOptions = {},
): MaterializeOverTimeResult<P> {
  return materializeWithForcedSplits(input, targetId, calendar, options, []);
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
 * {@link materializeDirectDomainOverTime} の本体。`forced` は親の錨を追加で割る年（直轄領の要る・要らないが
 * 片の途中で変わるときだけ、その年を足してやり直す。足す年は入力の候補の年から取る有限個で、既に足した年では
 * やり直さないので、必ず止まる）。
 */
function materializeWithForcedSplits<P extends HistoriesHolder>(
  input: P,
  targetId: FeatureId,
  calendar: Calendar,
  options: MaterializeOverTimeOptions,
  forced: readonly TimePoint[],
): MaterializeOverTimeResult<P> {
  // 使い回すのは、使い回してよい系列だけ（`staysDirectDomainOf`）。
  // 名指しされた系列も、渡した記録でもう一度確かめる。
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
  // 使い回す直轄領の記録（**区間を抜く前** の系列）。新しい区間の名前・色などの型にする。呼び出し側が
  // 編集の前の系列を渡していれば、そちらから引く（`historiesBefore`）。
  const recordSource =
    (reusedId === undefined ? undefined : options.historiesBefore?.find((h) => h.featureId === reusedId)) ?? existing;
  const reusedRecords =
    reusedId === undefined ? [] : directDomainRecordsOf(recordSource, reusedId, targetId, calendar);
  // 区間ごとの型。使い回すときは、その区間の直前に効いていた直轄領の記録（`recordInEffectAt`）。無ければ区間ごとの末端
  // から作る。
  const templateAt = (atTime: TimePoint): LeafFeature | undefined => recordInEffectAt(reusedRecords, atTime, calendar);
  // 使い回す直轄領が名前・色などを変えた記録の始まり。新しい区間をここでも割り、その年からの名前・色を残す（作り替えの
  // 範囲の中で変えていた記録を、区間の始まりの記録で上書きして消さない。B219 の審査 3 回目の 3）。
  const reusedChangeStarts = reusedRecords
    .filter(
      (r, i) =>
        i > 0 &&
        changedCarriedAttributes(carriedAttributesOf(reusedRecords[i - 1]!.record), carriedAttributesOf(r.record))
          .length > 0,
    )
    .map((r) => r.start);
  // 付けた名前（`directDomainName`）を付ける区間か。`from` 以後に始まる区間で、ただし使い回す直轄領の、`from` より後に
  // 改名した記録が効いている年の区間（作り替えで作り直す編集の前からの錨）は、その記録の名前を残す。
  const namedFrom = options.directDomainName;
  // 付けた名前が利用者の選んだ名前か（確定の年の既定の名前と比べる）。
  const namedAtFrom = namedFrom === undefined ? undefined : parentLookAt(input.histories, targetId, namedFrom.from, calendar);
  const givenDefault = namedAtFrom === undefined ? undefined : defaultDirectDomainName(namedAtFrom.name);
  const takesGivenName = (atTime: TimePoint): boolean => {
    if (namedFrom === undefined || compare(atTime, namedFrom.from, calendar) < 0) return false;
    return !reusedRecords.some(
      (r, i) =>
        i > 0 &&
        reusedRecords[i - 1]!.record.attributes.name !== r.record.attributes.name &&
        compare(r.start, namedFrom.from, calendar) > 0 &&
        isWithin(atTime, r.start, r.end, calendar),
    );
  };

  // 子の記録の境目の年のうち、子の集合が変わる年で親の錨を割る（B190）。
  const candidates = childBoundaryCandidates(input, targetId, calendar);
  const subCandidates = sortUniqueTimes([...candidates, ...reusedChangeStarts], calendar);
  const notBefore = options.notBefore;
  const within = options.within;
  const overlapsWithin = (start: TimePoint, end: TimePoint | null): boolean =>
    within === undefined ||
    within.some((iv) => intervalsOverlap(start, end, iv.start, iv.end, calendar));
  const inScope = (entry: AnchorEntry): boolean =>
    (notBefore === undefined || compare(entry.start, notBefore, calendar) >= 0) && overlapsWithin(entry.start, entry.end);
  const project = splitLeafAtChildSetChanges(input, targetId, reusedId, candidates, forced, calendar, inScope);

  const mint = deterministicMint(project, options.avoidIds);
  // 1 つの末端につき直轄領の id は 1 つ（どの錨でも同じ id）。
  // 型の id は、プロジェクトのどこにも無いときだけ使う。所属変更の提案は、全部の年の id を渡されなければ確定の年の
  // 地物だけを避けて採番するので（`BuildProposalOptions.reservedIds`。画面は渡す）、ほかの年にだけ居る地物と同じ
  // id になりうる（同じ持ち主の系列が 2 本になる。GPT の審査）。そのときは採番し直す。避ける id（`avoidIds`）に
  // あるときも同じ。
  const templateId = options.directDomainTemplate?.id;
  const templateIdFree =
    templateId !== undefined &&
    !collectRawIds(project).has(idToString(templateId)) &&
    options.avoidIds?.has(idToString(templateId)) !== true;
  const ddId = reusedId ?? (templateIdFree ? templateId : asFeatureId(mint('f')));
  // 区間を作る順（親の錨の古い順・小区間の古い順）に、前の区間で採番した頂点を後の区間へ渡す（同じ交点を同じ id に
  // する。`buildDirectDomainForLeaf` の `earlierMinted`）。`mintedIds` は採番したがまだ渡していない頂点の id。
  const mintedIds = new Set<VertexId>();
  const mintedEarlier: Vertex[] = [];
  const ports: DirectDomainMintPorts = {
    nextVertexId: () => {
      const id = asVertexId(mint('v'));
      mintedIds.add(id);
      return id;
    },
    nextRingId: () => asRingId(mint('r')),
    nextFeatureId: () => asFeatureId(mint('f')),
  };

  const promotions: LeafPromotion[] = [];
  const intervals: DirectDomainInterval[] = [];
  /** 作り替えた全部の区間（直轄領の要らない区間も含む）。使い回す直轄領の古い区間をここで抜く。 */
  const replaced: TimeInterval[] = [];
  /** 直轄領の要る・要らないが片の途中で変わった年（親の錨をここで割ってやり直す）。 */
  const extraForced: TimePoint[] = [];
  /** 作り替えた区間ごとの、作り替える前の `targetId` の土地。最後に、作り替えた後の土地と比べる。 */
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

      // 直轄領の区間は、親のこの片の中で **子の形が変わる年** でさらに割る（吸着先と一緒に動いて広がった子と、
      // 描いた年の形で作った直轄領が重ならないように。B154・B190）。集合は片の中では変わらない（上で割った）。
      // 使い回す直轄領が名前・色などを変えた年でも割る（`reusedChangeStarts`）。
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
      let firstKind: 'domain' | 'empty' | undefined;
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

        // 作り替える前の面積: 子を持つ末端は「元の形 ∪ 子の和」に解ける（resolve-shape）。
        const areaBefore = resolveFeatureArea(forest, store, targetId);
        if (areaBefore.status !== 'ok') return failed('resolve', leaf);

        const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, ports, undefined, mintedEarlier);
        // 差分が解けない → 何も書き換えない（元の形を黙って失わない）。
        if (result.kind === 'unresolved') return failed(result.stage, leaf);

        let directDomain: LeafFeature | undefined;
        let newVertices: readonly Vertex[] = [];
        let promotedChildIds: readonly FeatureId[] = childIds;
        if (result.kind === 'domain') {
          for (const v of result.newVertices) {
            if (!mintedIds.delete(v.id)) continue;
            mintedEarlier.push(v);
          }
          // どの錨でも同じ id で作り直す。分け残しの印は生成元（buildDirectDomainForLeaf）に従う
          // （所属変更と同じ印。裁定 2026-09-07）。使い回すときは名前・色などをその直轄領から取る。
          // ダイアログで付けた名前は、利用者が名前を付けた印と一緒に書く（印の無い記録の名前は、最後に上位領域のその年の
          // 名前に揃える。B303）。確定の年の既定の名前と同じ文字なら、どの区間にも印は立てない（右の欄で既定の名前に戻した
          // ときと同じ。区間ごとの既定の名前と比べると、上位領域が後の年に改名済みのとき改名の年から先だけ印が立った）。
          const template = templateAt(atTime);
          const source = template ?? result.directDomain;
          const given = namedFrom !== undefined && takesGivenName(atTime);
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
          promotedChildIds = [...childIds, ddId];
        }
        // result.kind === 'empty' → 子が親を覆い尽くす → 直轄領の要らない集約地物。

        const promotedHere = promoteFeature(leaf, promotedChildIds);

        landsBefore.push({ at: atTime, land: areaBefore.area, failed: (stage) => failed(stage, leaf) });

        // 片の中で直轄領の要る・要らないや子の顔ぶれが変わったら、集約地物の子の並びが 1 本の錨では表せない。
        // その年で親の錨も割ってやり直す。
        if (si === 0) {
          promoted = promotedHere;
          firstKind = result.kind;
        } else if (result.kind !== firstKind || childSetKey(childIds) !== childSetKey(first.childIds)) {
          extraForced.push(atTime);
        }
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
        // 直轄領の区間は、親のこの片（の小区間）が実際に効いている区間（B92）。
        intervals.push({ start: b.start, end: b.end, directDomain: b.directDomain, vertices: b.vertices });
      }
    }
  }

  const newForced = extraForced.filter((t) => !includesTime(forced, t, calendar));
  if (newForced.length > 0) {
    return materializeWithForcedSplits(input, targetId, calendar, options, [...forced, ...newForced]);
  }

  if (promotions.length === 0) return { kind: 'no-children' }; // どの錨でも子を持つ末端ではなかった。

  const promotionByKey = new Map<string, Feature>();
  for (const p of promotions) promotionByKey.set(`${p.historyIndex}:${p.entryIndex}`, p.promoted);

  // 作り替えた錨: 末端を集約地物に差し替え、引かなくなった形の頂点を落とす（教訓 5.21。元の形は直轄領の
  // 系列が持つ）。触らない錨は同じ参照のまま（FR-55）。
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
    // 使い回すときは、作り替えた **全部の** 区間（子が覆い尽くして直轄領の要らない区間も）を古い系列から先に
    // 抜いてから足す（古い区間の続きが新しい区間の中に居残らない。GPT の審査）。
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

  // 直轄領に新しく採番した頂点（上位領域の辺と、はみ出した下位領域の辺の交点）を、下位領域の辺にも入れる（B324 の C-1）。
  const minted = new Set(mintedEarlier.map((v) => v.id));
  // 直轄領の名前・色を上位領域のその年の名前・色に揃える（B303。作り方によらず同じ決まり）。
  const synced = syncDirectDomainLooks(histories, [targetId], project.histories, calendar);
  // 下位領域の歴史の錨はほかの年にも続くので、ある年の交点が別の年の直轄領の辺の途中にも来る。そこにも入れる（入れない
  // と、その年の境が共有頂点でつながらず、丸めの分だけ重なる。B641）。
  const settled = shareDirectDomainCrossings({ ...project, histories: synced }, ddId, minted, calendar, {
    vertices: mintedEarlier,
    into: ddId,
  });

  // 作り替えた後の土地 = 直轄領 ∪ 子 = 元の形 ∪ 子の和。前と同じであることを確かめる（土地の守りはここだけ。
  // 読み込みの検査は集約地物を前の末端の形と比べない）。比べるのは、下位領域の辺に交点を入れた後の、返す記録の
  // 土地。入れる前は、目盛りへ丸めた交点と下位領域のまっすぐな辺が目盛りより細く重なり、和の輪郭が自分と交わって
  // 集合演算に断られる形がある。交点は丸めてあるので、丸めでできる細片は違いと数えない（B641）。どちらの向きにも、
  // はみ出しが細片だけのとき同じ土地とする。
  for (const before of landsBefore) {
    const { features, store } = effectiveStateAt(settled, before.at, calendar);
    const after = resolveFeatureArea(buildForest(features), store, targetId);
    if (after.status !== 'ok') return before.failed('resolve');
    if (!landWithinRoundingOf(before.land, after.area) || !landWithinRoundingOf(after.area, before.land)) {
      return before.failed('area-mismatch');
    }
  }
  return { kind: 'materialized', project: settled };
}
