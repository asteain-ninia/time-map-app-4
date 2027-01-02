// B58 の段階 4b の性質:
// **記録を自分の歴史の錨へ揃えた形から、今の全部の確定をどう重ねても、置き場は 1 通りのまま。**
//
// 段階 4a の性質テスト（`affiliation/own-series-after-edits.property.test.ts`）は、存続期間の編集と削除だけを
// 重ねた。ここでは形を持つ材料（隣り合う四角の面。境は共有頂点でつなぐ）の上で、次の確定を乱数で重ねる。
// - 所属変更（`applyAffiliationProposal`）・合体（結合）（`applyMergeProposal`）・分割（`applySplitProposal`）・
//   穴あけ（`applyDrillProposal`）
// - 存続期間の編集の 5 つ（「この年で終了する」・開始年を動かす・終わりを打つ／外す・錨を消す。
//   `editFeatureInterval`）と、全部の年から削除（`deleteFeatureFromHistories`）
// - 面の追加（`applyAddProposal` と、画面と同じ後始末 `settleParentAfterAdd`。面の中に描く形も）・形を無くす
//   （`applyEditProposal` の削除の写し）・頂点の移動（`applyEditProposal`）
// - 辺に頂点を追加（`edgeInsert`）・集約地物の移動・吸着の共有（`sharePair`）・重なりの解決の付け替え
//   （`applyWeldSnap`）
// - 画面と同じ確定の束ねを通るもの: 重なる面を追加して既存の面を削る側にする解決（削りの書き戻し。
//   `createLiveAddBinding` の `applyResolutionsWithProgressFor`）と、種別の一括の変更（`createBulkKindLabelCommandForRoot`）
// 束ねを通るもの以外は、画面の検査（時刻・制約・重なり）を通さずに当てるので、画面で断られる形も混ざる（調べる範囲は広い側）。
// 提案の組み立てが断った操作は飛ばし、確定が投げた操作（画面では「内部エラー」の断り）も飛ばして数える。
//
// あわせて、どの確定もデータ整合性チェックの
// 食い違いを新しく作らないことも見る（B360・B369 の再計測で、削除と
// 上位領域の下に描いて重なりを解く追加のどちらでも再現しなかった形を、回帰として固定する）。
// 違反は、読み込みの検出（`detectRecordsOutsideOwnSeries`）と、錨ごとの直接の確かめ（持ち主の居ない歴史でも見る）
// の 2 つで見る。あわせて、同じ地物の歴史が 2 本にならないこと（読み込みの検査の「持ち主の重複」の形）も見る。
// 確定がこの 2 つの形を作らないので、確定の側は、ほかの地物の歴史の錨の中の記録と、同じ地物の 2 本目の歴史を
// 前提にしない（B58-4b。全部の年から削除の前の退避と、直轄領の使い回しの確かめを外した根拠）。
//
// 歴史の錨と二次錨の印（B1520。`domain/anchor-write-reason.ts`）も、同じ並びで見る。
// - 確定の後、ユーザーが編集した地物の、その年に始まる記録は歴史の錨。
// - 前からあった記録の印は、ユーザーがその年にその地物を編集したとき（二次錨から歴史の錨へ）のほかは変わらない。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchorEntry, changeStart, deleteAnchor, resolveAt, setEnd, type AnchorSeries, type SeriesResult } from '../domain/anchor-series';
import { compare } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { editFeatureInterval } from '../domain/affiliation/interval-edit';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { aggregate, anchorOf, leafTile } from '../domain/deletion/fixtures';
import { DRILL_STATUS } from '../domain/drill/drill';
import { toEditProposal as toDrillEditProposal } from '../domain/drill/proposal';
import { unexplainedSliceDifferences } from '../domain/hierarchy/fixtures-existence';
import { FEATURE_KIND, createLeafFeature, referencedVertexIds, withAttributes, withLeafShape, type Feature, type LeafFeature } from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { prepareSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { propertyInherit } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/proposal';
import { detectRecordsOutsideOwnSeries } from '../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { effectiveStateAt } from '../domain/promotion/materialize-over-time';
import { collectRawIds } from '../domain/project-ids';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex, type Vertex, type VertexStore } from '../domain/vertex';

import { applyEditProposal } from '../domain/editing/apply-proposal';
import { applyWeldSnap } from '../domain/editing/vertex-remap-snap';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { applyDrillProposal, applySplitProposal } from '../domain/editing/apply-carve-proposal';
import { applyMergeProposal } from '../domain/editing/apply-merge-proposal';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../domain/editing/apply-affiliation-proposal';
import { settleParentAfterAdd } from '../domain/editing/settle-after-add';

import { createLiveAddBinding } from './consistency-binding';
import { createBulkKindLabelCommandForRoot } from './bulk-kind-label-command';
import { screenReaderMismatches } from './fixtures-screen-existence';
import { applyToEnd } from '../test-support/apply-to-end';
import { drillOnScreen, mergeOnScreen, splitOnScreen } from '../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const GEO = createGeoParams(40075, 0);
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const y = timePointYear;

/** 操作を当てる年。材料の錨は 0 年と 100 年、家族の終わりは 200 年。 */
const YEARS = [0, 50, 100, 150, 250] as const;

// --- 材料 --------------------------------------------------------------------

const COLS = 4;
const ROWS = 2;
const SIZE = 10;

/** 四角ごとの持ち主（0 = 国 P、1 = 国 Q、2 = 最上位の面）。P の四角の一部は州 S（P の下位領域）へ入れる。 */
interface WorldPlan {
  readonly owners: readonly number[];
  readonly nestInS: readonly boolean[];
  readonly renameLater: readonly boolean[];
  readonly endFamilyAt200: readonly boolean[];
}

const worldPlanArb: fc.Arbitrary<WorldPlan> = fc.record({
  owners: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: COLS * ROWS, maxLength: COLS * ROWS }),
  nestInS: fc.array(fc.boolean(), { minLength: COLS * ROWS, maxLength: COLS * ROWS }),
  renameLater: fc.array(fc.boolean(), { minLength: COLS * ROWS + 3, maxLength: COLS * ROWS + 3 }),
  endFamilyAt200: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
});

/** 1 つの地物自身の歴史の錨（0 年から。`renamed` なら 100 年に名前だけ変えた錨を追加する。`end` は終わり）。 */
function ownHistory(feature: Feature, vertices: readonly Vertex[], renamed: boolean, end: number | null): FeatureHistory {
  const id = String(feature.id);
  const endAt = end === null ? null : y(end);
  if (!renamed) {
    return { featureId: feature.id, series: { entries: [createAnchorEntry(anchorOf(`${id}@0`, [feature], vertices), y(0), endAt)] } };
  }
  const later = withAttributes(feature, createBasicAttributes(`${feature.attributes.name} 改`, 0, 1));
  return {
    featureId: feature.id,
    series: {
      entries: [
        createAnchorEntry(anchorOf(`${id}@0`, [feature], vertices), y(0), y(100)),
        createAnchorEntry(anchorOf(`${id}@100`, [later], vertices), y(100), endAt),
      ],
    },
  };
}

/**
 * 揃えた形の材料: どの地物も自分の歴史の錨だけを持つ。国 P・Q（集約地物）と州 S（P の下位領域）、最上位の面。
 * 下位領域を持たなくなる集約地物は作らない（空の国は材料から外す）。
 */
function buildWorld(plan: WorldPlan): DomainProject {
  const tiles: { readonly feature: Feature; readonly vertices: Vertex[] }[] = [];
  const parentOf: (string | undefined)[] = [];
  for (let i = 0; i < COLS * ROWS; i += 1) {
    const owner = plan.owners[i] ?? 2;
    parentOf.push(owner === 0 ? (plan.nestInS[i] === true ? 'S' : 'P') : owner === 1 ? 'Q' : undefined);
  }
  for (let i = 0; i < COLS * ROWS; i += 1) {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    tiles.push(leafTile(`t${String(i)}`, col * SIZE, row * SIZE, SIZE, SIZE, parentOf[i], tiles));
  }
  const kidsOf = (p: string): string[] => tiles.filter((_, i) => parentOf[i] === p).map((t) => String(t.feature.id));
  const sKids = kidsOf('S');
  const pKids = [...kidsOf('P'), ...(sKids.length > 0 ? ['S'] : [])];
  const qKids = kidsOf('Q');
  const familyEnd = (family: number): number | null => (plan.endFamilyAt200[family] === true ? 200 : null);
  const histories: FeatureHistory[] = [];
  tiles.forEach((t, i) => {
    const p = parentOf[i];
    const family = p === 'Q' ? 1 : p === undefined ? 2 : 0;
    histories.push(ownHistory(t.feature, t.vertices, plan.renameLater[i] === true, p === undefined ? null : familyEnd(family)));
  });
  const aggs: [string, string[], string | undefined, number][] = [
    ['P', pKids, undefined, 0],
    ['S', sKids, 'P', 0],
    ['Q', qKids, undefined, 1],
  ];
  aggs.forEach(([id, kids, parent, family], k) => {
    if (kids.length === 0) return;
    histories.push(ownHistory(aggregate(id, parent), [], plan.renameLater[COLS * ROWS + k] === true, familyEnd(family)));
  });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

// --- 操作 --------------------------------------------------------------------

const OP_KINDS = [
  'reparent',
  'merge',
  'split',
  'drill',
  'endHere',
  'changeStart',
  'setEnd',
  'clearEnd',
  'deleteAnchor',
  'deleteFeature',
  'add',
  'vanish',
  'move',
  'trimAdd',
  'edgeInsert',
  'aggMove',
  'snapShare',
  'weld',
  'bulkKind',
] as const;
type OpKind = (typeof OP_KINDS)[number];

interface Op {
  readonly kind: OpKind;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly year: number;
}

const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom(...OP_KINDS),
  a: fc.nat(),
  b: fc.nat(),
  c: fc.nat(),
  year: fc.constantFrom(...YEARS),
});

/** 1 つの並びの中で使う、ぶつからない id（並びの中で数え上げる）。 */
function idMinter() {
  let n = 0;
  const next = (prefix: string): string => `${prefix}-${String((n += 1))}`;
  return {
    nextFeatureId: () => asFeatureId(next('nf')),
    nextVertexId: () => asVertexId(next('nv')),
    nextRingId: () => asRingId(next('nr')),
    counter: () => n,
  };
}
type Minter = ReturnType<typeof idMinter>;

function pick<T>(items: readonly T[], n: number): T | undefined {
  return items.length === 0 ? undefined : items[n % items.length];
}

function stateAt(root: DomainProject, year: number) {
  return effectiveStateAt(root, y(year), CAL);
}

function leavesAt(features: readonly Feature[]): LeafFeature[] {
  return features.filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.shape.rings.length > 0);
}

/** 末端地物の外周の座標の箱（外周の頂点が表に無ければ undefined）。 */
function boxOf(leaf: LeafFeature, store: VertexStore) {
  const ring = leaf.shape.rings[0];
  if (ring === undefined) return undefined;
  const coords: WorldCoordinate[] = [];
  for (const id of ring.vertexIds) {
    const v = getVertex(store, id);
    if (v === undefined) return undefined;
    coords.push(v.coordinate);
  }
  const lons = coords.map((c) => c.lon);
  const lats = coords.map((c) => c.lat);
  return { minLon: Math.min(...lons), maxLon: Math.max(...lons), minLat: Math.min(...lats), maxLat: Math.max(...lats) };
}

function square(cx: number, cy: number, r: number): WorldCoordinate[] {
  return [
    createCoordinate(cx - r, cy - r),
    createCoordinate(cx + r, cy - r),
    createCoordinate(cx + r, cy + r),
    createCoordinate(cx - r, cy + r),
  ];
}

/** `id` とその子孫（`features` の中の）。所属変更の行き先から外す。 */
function selfAndDescendants(features: readonly Feature[], id: FeatureId): Set<FeatureId> {
  const out = new Set<FeatureId>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of features) {
      if (f.parentId !== undefined && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

/** ユーザーが編集した地物と、その年（確定の後、その年に始まる記録は歴史の錨になる）。 */
interface UserEdit {
  readonly id: FeatureId;
  readonly at: TimePoint;
}

function intervalEdit(root: DomainProject, op: Op, edits: UserEdit[]): DomainProject | null {
  const history = pick(root.histories, op.a);
  if (history === undefined) return null;
  const id = history.featureId;
  if (op.kind === 'deleteFeature') {
    const r = deleteFeatureFromHistories(root.histories, id, CAL);
    return r === null ? null : { ...root, histories: r.histories };
  }
  const entries = history.series.entries;
  if (entries.length === 0) return null;
  const at = y(op.year);
  let edit: (series: AnchorSeries) => SeriesResult;
  if (op.kind === 'endHere') {
    const r = resolveAt(history.series, at, CAL);
    if (r.kind !== 'present') return null;
    const anchorId = r.entry.anchor.id;
    edit = (series) => setEnd(series, anchorId, at, CAL);
  } else {
    const anchorId = entries[op.b % entries.length]!.anchor.id;
    // 開始年を動かした記録は、ユーザーが年を決めた記録。
    if (op.kind === 'changeStart') edits.push({ id, at: y(op.year + (op.c % 2 === 0 ? 0 : 25)) });
    edit =
      op.kind === 'changeStart'
        ? (series) => changeStart(series, anchorId, y(op.year + (op.c % 2 === 0 ? 0 : 25)), CAL)
        : op.kind === 'setEnd'
          ? (series) => setEnd(series, anchorId, at, CAL)
          : op.kind === 'clearEnd'
            ? (series) => setEnd(series, anchorId, null, CAL)
            : (series) => deleteAnchor(series, anchorId, CAL);
  }
  const result = editFeatureInterval(root.histories, id, edit, CAL);
  return result.ok ? { ...root, histories: result.histories } : null;
}

/**
 * 1 つの操作を適用する。組み立てに失敗したか、対象が無いときは null。ユーザーが編集した地物と年を
 * `edits` に追加する。
 */
function applyOp(root: DomainProject, op: Op, ids: Minter, edits: UserEdit[]): DomainProject | null {
  const at = y(op.year);
  const edited = (...featureIds: readonly FeatureId[]): void => {
    for (const id of featureIds) edits.push({ id, at });
  };
  const { features, store } = stateAt(root, op.year);
  const leaves = leavesAt(features);
  const aggregates = features.filter((f) => f.kind === FEATURE_KIND.Aggregate);
  switch (op.kind) {
    case 'reparent': {
      // 半分は集約地物も対象にする（選んだ地物そのものが移る。FR-48）。
      const target = pick(Math.floor(op.c / 4) % 2 === 0 ? leaves : features, op.a);
      if (target === undefined) return null;
      const excluded = selfAndDescendants(features, target.id);
      const destinations = aggregates.filter((f) => !excluded.has(f.id));
      const choice = op.c % 4;
      let decision: ParentDecision;
      if (choice === 0) decision = parentNone;
      else if (choice === 3) decision = parentCreate({ name: '新しい国' }, parentNone);
      else {
        const to = pick(destinations, op.b);
        if (to === undefined) return null;
        decision = parentExisting(to.id);
      }
      const r = buildAffiliationProposalForTargets(features, [target.id], decision, {
        idState: createIdGeneratorState(0, 1000 + ids.counter()),
        now: () => 1,
        vertexStore: store,
        reservedIds: collectRawIds(root),
      });
      if (r.status !== 'proposal') return null;
      edited(target.id);
      return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, at), CAL);
    }
    case 'merge': {
      const first = pick(leaves, op.a);
      if (first === undefined) return null;
      let second: Feature | undefined;
      if (op.c % 3 === 2) {
        second = pick(features.filter((f) => f.id !== first.id), op.b);
      } else {
        const mine = new Set(referencedVertexIds(first));
        second = pick(
          leaves.filter((l) => l.id !== first.id && referencedVertexIds(l).some((v) => mine.has(v))),
          op.b,
        );
      }
      if (second === undefined) return null;
      const parentChoice = Math.floor(op.c / 3) % 3;
      const parentDecision =
        parentChoice === 0
          ? parentNone
          : parentChoice === 1 && first.parentId !== undefined
            ? parentExisting(first.parentId)
            : (() => {
                const to = pick(aggregates, op.b);
                return to === undefined ? parentNone : parentExisting(to.id);
              })();
      const r = mergeOnScreen(root, at, {
        features,
        vertices: store,
        targetIds: [first.id, second.id],
        parentDecision,
        propertyDecision: propertyInherit(first.id),
        ids,
      });
      if (r.status !== MERGE_STATUS.Proposal) return null;
      edited(r.proposal.resultFeatureId);
      return applyMergeProposal(root, toMergeEditProposal(r.proposal, at), CAL);
    }
    case 'split': {
      const target = pick(leaves, op.a);
      if (target === undefined) return null;
      const box = boxOf(target, store);
      if (box === undefined) return null;
      const frac = 0.3 + 0.4 * ((op.b % 7) / 6);
      const vertical = op.c % 2 === 0;
      const line = vertical
        ? (() => {
            const x = box.minLon + (box.maxLon - box.minLon) * frac;
            return [createCoordinate(x, box.minLat - 1), createCoordinate(x, box.maxLat + 1)];
          })()
        : (() => {
            const yy = box.minLat + (box.maxLat - box.minLat) * frac;
            return [createCoordinate(box.minLon - 1, yy), createCoordinate(box.maxLon + 1, yy)];
          })();
      const result = prepareSplit(target, store, createOpenKnifeLine(line)).result;
      if (result === undefined) return null;
      const proposal = splitOnScreen(root, at, {
        target,
        store: store.byId,
        result,
        choice: createInheritanceChoiceAt(largestPieceIndex(result, GEO)),
        nonInherited: { attributes: createBasicAttributes('新しい片', op.year, 3000), color: COLOR },
        ids,
      });
      edited(proposal.inheritorFeatureId, ...proposal.newFeatures.map((f) => f.id));
      return applySplitProposal(root, toSplitEditProposal(proposal, at), CAL);
    }
    case 'drill': {
      const target = pick(leaves, op.a);
      if (target === undefined) return null;
      const box = boxOf(target, store);
      if (box === undefined) return null;
      const r = Math.min(box.maxLon - box.minLon, box.maxLat - box.minLat) * 0.15;
      const drilled = drillOnScreen(root, {
        target,
        store,
        region: square((box.minLon + box.maxLon) / 2, (box.minLat + box.maxLat) / 2, r),
        editBaseTime: at,
        newProperties: { attributes: createBasicAttributes('穴の地物', op.year, 3000), color: COLOR },
        ids,
      });
      if (drilled.status !== DRILL_STATUS.Drilled) return null;
      edited(drilled.proposal.originalFeatureId, drilled.proposal.newFeature.id);
      return applyDrillProposal(root, toDrillEditProposal(drilled.proposal, at), CAL);
    }
    case 'add': {
      const mode = op.c % 3;
      const host = mode === 2 ? pick(leaves, op.a) : undefined;
      const parent = mode === 1 ? pick(aggregates, op.a) : host;
      if (mode !== 0 && parent === undefined) return null;
      let coords: WorldCoordinate[];
      if (host !== undefined) {
        const box = boxOf(host, store);
        if (box === undefined) return null;
        const r = Math.min(box.maxLon - box.minLon, box.maxLat - box.minLat) * 0.2;
        coords = square((box.minLon + box.maxLon) / 2, (box.minLat + box.maxLat) / 2, r);
      } else {
        coords = square(60 + 12 * (op.b % 5), 5 + 12 * (op.a % 3), 4);
      }
      const vertices = coords.map((c) => createVertex(ids.nextVertexId(), c));
      const ring = createTerritoryRing(ids.nextRingId(), vertices.map((v) => v.id));
      const attrs = createBasicAttributes('足した面', op.year, 3000);
      const featureId = ids.nextFeatureId();
      const feature =
        parent === undefined
          ? createLeafFeature(featureId, attrs, COLOR, createShape([ring]))
          : createLeafFeature(featureId, attrs, COLOR, createShape([ring]), { parentId: parent.id });
      const proposal = createEditProposal(featureId, at, { feature, vertices, sharedCandidateIds: new Map() });
      edited(featureId);
      return settleParentAfterAdd(applyAddProposal(root, proposal, CAL), featureId, at, CAL);
    }
    case 'vanish': {
      const target = pick(leaves, op.a);
      if (target === undefined) return null;
      edited(target.id);
      return applyEditProposal(root, createEditProposal(target.id, at, { vertices: [], deletedFeatureId: target.id }), CAL);
    }
    case 'move': {
      const target = pick(leaves, op.a);
      if (target === undefined) return null;
      const ring = target.shape.rings[0];
      const vid = ring === undefined ? undefined : pick(ring.vertexIds, op.b);
      if (vid === undefined) return null;
      const body = getVertex(store, vid);
      if (body === undefined) return null;
      const d = op.c % 2 === 0 ? 0.25 : -0.25;
      const moved = createVertex(vid, createCoordinate(body.coordinate.lon + d, body.coordinate.lat + d / 2));
      edited(target.id);
      return applyEditProposal(root, createEditProposal(target.id, at, { feature: target, vertices: [moved] }), CAL);
    }
    case 'trimAdd': {
      // 既存の面の角に重なる新しい面を追加し、重なりを「既存の面を削る」で解消する（削りの書き
      // 戻し）。
      const host = pick(leaves, op.a);
      if (host === undefined) return null;
      const box = boxOf(host, store);
      if (box === undefined) return null;
      const coords = square(op.c % 2 === 0 ? box.maxLon : box.minLon, op.b % 2 === 0 ? box.maxLat : box.minLat, 2 + (op.b % 3));
      const vertices = coords.map((c) => createVertex(ids.nextVertexId(), c));
      const ring = createTerritoryRing(ids.nextRingId(), vertices.map((v) => v.id));
      const featureId = ids.nextFeatureId();
      // B369 の形: 描いた面を既にある上位領域の下に置いて重ねる（重なった相手の上位領域、
      // 無ければその年の集約地物のどれか）。相手の上位領域でも、その年に記録が無ければ選ばない。画面の
      // 上位領域の候補に出ず、選べない。
      const trimParentId = (aggregates.find((g) => g.id === host.parentId) ?? pick(aggregates, op.b))?.id;
      const feature = createLeafFeature(
        featureId,
        createBasicAttributes('重なる面', op.year, 3000),
        COLOR,
        createShape([ring]),
        trimParentId === undefined ? undefined : { parentId: trimParentId },
      );
      const binding = createLiveAddBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
      const proposal = createEditProposal(featureId, at, { feature, vertices, sharedCandidateIds: new Map() });
      edited(featureId);
      const pending = binding.startProcess(proposal);
      if (pending.status === PROCESS_STATUS.Committed) return pending.command.execute(root).state;
      if (pending.status !== PROCESS_STATUS.ConflictsPending) return null;
      const committed = applyToEnd(binding, proposal)(
        pending.conflicts.map((conflict) => ({
          conflictId: conflict.id,
          priorityFeatureId: featureId,
          adjustFeatureId: conflict.a.featureId === featureId ? conflict.b.featureId : conflict.a.featureId,
        })),
      );
      return committed.status === PROCESS_STATUS.Committed ? committed.command.execute(root).state : null;
    }
    case 'edgeInsert': {
      const target = pick(leaves, op.a);
      const ring = target?.shape.rings[0];
      if (target === undefined || ring === undefined || ring.vertexIds.length < 3) return null;
      const i = op.b % ring.vertexIds.length;
      const start = ring.vertexIds[i]!;
      const end = ring.vertexIds[(i + 1) % ring.vertexIds.length]!;
      const va = getVertex(store, start);
      const vb = getVertex(store, end);
      if (va === undefined || vb === undefined) return null;
      const added = createVertex(
        ids.nextVertexId(),
        createCoordinate((va.coordinate.lon + vb.coordinate.lon) / 2, (va.coordinate.lat + vb.coordinate.lat) / 2),
      );
      const newRing = createTerritoryRing(ring.id, [...ring.vertexIds.slice(0, i + 1), added.id, ...ring.vertexIds.slice(i + 1)]);
      const withAdded = withLeafShape(target, createShape([newRing, ...target.shape.rings.slice(1)]));
      edited(target.id);
      return applyEditProposal(
        root,
        createEditProposal(target.id, at, {
          feature: withAdded,
          vertices: [added],
          edgeInsert: { startVertexId: start, endVertexId: end, vertexId: added.id },
        }),
        CAL,
      );
    }
    case 'aggMove': {
      const agg = pick(aggregates, op.a);
      if (agg === undefined) return null;
      const family = selfAndDescendants(features, agg.id);
      const cited = new Set(leaves.filter((l) => family.has(l.id)).flatMap((l) => referencedVertexIds(l)));
      const d = op.c % 2 === 0 ? 0.5 : -0.5;
      const moved = [...store.byId.values()]
        .filter((v) => cited.has(v.id))
        .map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon + d, v.coordinate.lat)));
      if (moved.length === 0) return null;
      // 集約地物の形は下位領域そのものなので、変化した下位の末端地物がユーザーの編集した
      // 地物になる。
      edited(...leaves.filter((l) => family.has(l.id)).map((l) => l.id));
      return applyEditProposal(root, createEditProposal(agg.id, at, { feature: agg, vertices: moved }), CAL);
    }
    case 'snapShare':
    case 'weld': {
      const target = pick(leaves, op.a);
      const ring = target?.shape.rings[0];
      const dragged = ring === undefined ? undefined : pick(ring.vertexIds, op.b);
      if (target === undefined || dragged === undefined) return null;
      const mine = new Set(referencedVertexIds(target));
      const others = leaves.filter((l) => l.id !== target.id).flatMap((l) => referencedVertexIds(l)).filter((v) => !mine.has(v));
      const snapTo = pick(others, op.c);
      const body = snapTo === undefined ? undefined : getVertex(store, snapTo);
      if (snapTo === undefined || body === undefined) return null;
      if (op.kind === 'weld') return applyWeldSnap(root, root, { dragged, target: snapTo }, at, CAL);
      edited(target.id);
      return applyEditProposal(
        root,
        createEditProposal(target.id, at, {
          feature: target,
          vertices: [createVertex(dragged, body.coordinate)],
          sharePair: { dragged, target: snapTo },
        }),
        CAL,
      );
    }
    case 'bulkKind': {
      const chosen = features.filter((_, i) => (i + op.a) % 2 === 0).map((f) => f.id);
      const built = createBulkKindLabelCommandForRoot(root, chosen, `種別${String(op.c % 3)}`, at);
      if (built === null) return null;
      edited(...built.changedIds);
      return built.command.execute(root).state;
    }
    default:
      return intervalEdit(root, op, edits);
  }
}

/** どの歴史の錨にも、その歴史の持ち主のほかの地物が載っていない。載っていれば、最初の 1 件を返す。 */
function firstGuest(histories: readonly FeatureHistory[]): string | null {
  for (const h of histories) {
    for (const e of h.series.entries) {
      const guest = e.anchor.snapshot.features.find((f) => f.id !== h.featureId);
      if (guest !== undefined) return `${String(guest.id)} in ${String(h.featureId)}@${String(e.anchor.id)}`;
    }
  }
  return null;
}

/** 同じ地物を持ち主とする歴史が 2 本以上あれば、その地物の id。無ければ null。 */
function firstDuplicateHistory(histories: readonly FeatureHistory[]): string | null {
  const seen = new Set<string>();
  for (const h of histories) {
    const id = String(h.featureId);
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return null;
}

/** 確定の前後の記録から、印の決まりに合わない記録を「地物@年: 理由」で返す（B1520）。 */
function markViolations(before: DomainProject, after: DomainProject, edits: readonly UserEdit[]): string[] {
  const out: string[] = [];
  const editedAt = (id: FeatureId, start: TimePoint): boolean =>
    edits.some((e) => e.id === id && compare(e.at, start, CAL) === 0);
  for (const history of after.histories) {
    const was = before.histories.find((h) => h.featureId === history.featureId)?.series.entries ?? [];
    for (const entry of history.series.entries) {
      const label = `${String(history.featureId)}@${String(entry.start.year)}`;
      const userEdited = editedAt(history.featureId, entry.start);
      if (userEdited && entry.secondary) out.push(`${label}: ユーザーが編集した年の記録が二次錨`);
      const old = was.find((e) => compare(e.start, entry.start, CAL) === 0);
      if (old === undefined || old.secondary === entry.secondary) continue;
      if (!old.secondary) out.push(`${label}: 歴史の錨が二次錨に変わった`);
      else if (!userEdited) out.push(`${label}: ユーザーが編集していない二次錨が歴史の錨に変わった`);
    }
  }
  return out;
}

/** 確定の前後で、二次錨から歴史の錨に変わった記録の数と、新しくできた二次錨の数。 */
function markChanges(before: DomainProject, after: DomainProject): { readonly promoted: number; readonly added: number } {
  let promoted = 0;
  let added = 0;
  for (const history of after.histories) {
    const was = before.histories.find((h) => h.featureId === history.featureId)?.series.entries ?? [];
    for (const entry of history.series.entries) {
      const old = was.find((e) => compare(e.start, entry.start, CAL) === 0);
      if (old === undefined && entry.secondary) added += 1;
      if (old?.secondary === true && !entry.secondary) promoted += 1;
    }
  }
  return { promoted, added };
}

describe('揃えた形から今の全部の確定を重ねても、置き場は 1 通りのまま（性質）', () => {
  it('どの確定の後も、置き場の違反の検出が 0 件で、どの錨にも持ち主だけが載り、同じ地物の歴史は 1 本', () => {
    // 検査が空回りしていないことを数える（操作の種類ごとに、確定まで進んだ回数と、確定で例外が
    // 投げられた回数）。
    const applied = new Map<OpKind, number>();
    const threw = new Map<OpKind, number>();
    // 二次錨が作られ、歴史の錨に変わる流れが実行されたことを数える（印の検査が
    // 空振りにならないようにする）。
    let secondaryAdded = 0;
    let secondaryPromoted = 0;
    fc.assert(
      fc.property(worldPlanArb, fc.array(opArb, { minLength: 1, maxLength: 8 }), (plan, ops) => {
        let root = buildWorld(plan);
        expect(detectRecordsOutsideOwnSeries(root.histories)).toEqual([]);
        expect(firstGuest(root.histories)).toBeNull();
        expect(firstDuplicateHistory(root.histories)).toBeNull();
        const ids = idMinter();
        for (const op of ops) {
          let next: DomainProject | null;
          const edits: UserEdit[] = [];
          try {
            next = applyOp(root, op, ids, edits);
          } catch {
            // 画面では確定の守り（`runGuarded`）が「内部エラー」の断りに変える。記録は変わらない。
            threw.set(op.kind, (threw.get(op.kind) ?? 0) + 1);
            continue;
          }
          if (next === null || next === root) continue;
          applied.set(op.kind, (applied.get(op.kind) ?? 0) + 1);
          // B1520: 編集した地物のその年の記録は歴史の錨。前からあった記録の印は、ユーザーの編集でだけ変わる。
          expect(markViolations(root, next, edits), op.kind).toEqual([]);
          const changes = markChanges(root, next);
          secondaryAdded += changes.added;
          secondaryPromoted += changes.promoted;
          root = next;
          expect(detectRecordsOutsideOwnSeries(root.histories), op.kind).toEqual([]);
          expect(firstGuest(root.histories), op.kind).toBeNull();
          expect(firstDuplicateHistory(root.histories), op.kind).toBeNull();
          // 問 2 の段 Q2-1: 存在する地物の断面は、データ整合性チェックが指摘する形を除き、
          // 記録の断面と同じ。
          expect(unexplainedSliceDifferences(root.histories, CAL), op.kind).toEqual([]);
          // 問 2 の段 Q2-2: 画面の読み取り結果（右の欄の見出しと「続く」の行・押せるか・選んでいる印）は地図と同じ
          // 年を返し、その年の表示から外れる地物のほかは、記録の区間と同じ文になる。
          expect(screenReaderMismatches(root, CAL), op.kind).toEqual([]);
        }
      }),
      { numRuns: 400, seed: fcSeed(58042) },
    );
    for (const kind of OP_KINDS) {
      expect(applied.get(kind) ?? 0, kind).toBeGreaterThan(0);
      expect(threw.get(kind) ?? 0, kind).toBeLessThan(applied.get(kind) ?? 0);
    }
    expect(secondaryAdded).toBeGreaterThan(0);
    expect(secondaryPromoted).toBeGreaterThan(0);
  });
});
