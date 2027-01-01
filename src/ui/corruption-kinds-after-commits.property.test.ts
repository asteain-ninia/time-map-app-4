// 開くときに見つける壊れ方のうち、次の 6 つを、編集の確定の直後に見る。
//   duplicate-id / time-conflict / leaf-empty-shape / missing-vertex-reference /
//   vertex-coordinate-divergence / cycle
// 既存の混在操作の検査のうち、確定のたびに全部の種類を見るのは edit-roundtrip（allKinds 16 種）と
// mixed-command-history の長い列（longKinds 14 種）だけである。mixed-command-history の短い列は
// 列の両端の開き直しだけを見る。ここでは、その確定直後の検査を通っていない操作――存続期間の編集
// （開始年の移動・終わりを打つ／外す・この年で終了する・歴史の錨の削除）、ほかの錨から写す錨編集、
// 既にある上位領域への所属変更、複数の地物の種別の一括変更、集約地物の移動、吸着の共有、
// 面の中・上位領域の下への追加、最後の外周の削除――を mixed-operations の操作と混ぜて、
// 確定の直後に 6 つだけを見る。材料には点情報・線情報と、月・日まで持つ歴上点も混ぜ、
// 結合では結果の上位領域と属性の選び方を変え、錨編集では項目ごとに写す元を変える。
// 列の終わりには、確定した命令を全部元に戻してからやり直し、途中のどの状態でも 6 つが
// 出ないことも見る。
// 確定の通し方は画面に合わせる。存続期間・錨編集・所属変更・形の編集・追加は画面と同じ
// createLive*Binding を通し、重なりの確認が出たら settle で解いて確定まで進める（解いた回数は
// 数えて下限を置く）。種別の一括変更は画面（useBulkKindLabelCommands）も
// createBulkKindLabelCommandForRoot の直呼びで、createLive*Binding は通らない。mixed は
// mixed-operations の prepare を通す（画面と同じ束ねで組み立てる既存の材料）。
// 素の当て方（own-series-after-commits のように画面の検査を通さない当て方）は使わない。画面の束ねが
// 断る形は「アプリの編集で作れた」ことにならないためである。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AFFILIATION_REJECT,
  destinationCandidateFeatures,
  isLegalNewParent,
} from '../domain/affiliation/candidates';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import type { Command } from '../domain/command/command';
import { createEditProposal } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import {
  ANCHOR_EDIT_CELL,
  ANCHOR_EDIT_SOURCE,
  anchorEditTable,
  type AnchorEditChoices,
} from '../domain/editing/anchor-edit';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import type { AnchorEditSnapshot } from '../domain/editing/apply-anchor-edit';
import {
  FEATURE_KIND,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  isAreaFeature,
  isDirectDomainLeaf,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../domain/feature';
import { absentAggregates } from '../domain/hierarchy/existence';
import { buildForest, descendantIds } from '../domain/hierarchy/forest';
import { HIERARCHY_VIOLATION } from '../domain/hierarchy/validate';
import { createIdGeneratorState } from '../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import {
  MERGE_STATUS,
  allowedMergeParentCandidates,
  propertyInherit,
  propertyNew,
  toMergeEditProposal,
  type PropertyDecision,
} from '../domain/merge/index';
import { checkRepairConsistency, INCONSISTENCY } from '../domain/persistence/consistency';
import { manifestToProject, serialize, type FeatureHistory } from '../domain/persistence/index';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { POINT_ICON, POINT_SIZE } from '../domain/point-appearance';
import { collectRawIds } from '../domain/project-ids';
import { createShape, createTerritoryRing } from '../domain/ring';
import { snapshotForDeletedFeature } from '../domain/ring-edit/confirm';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { allKinds, prepare, settle, type Kind, type Prepared } from '../test-support/mixed-operations';
import { applyToEnd } from '../test-support/apply-to-end';
import { mergeOnScreen } from '../test-support/screen-proposals';

import { createBulkKindLabelCommandForRoot } from './bulk-kind-label-command';
import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveAnchorEditBinding,
  createLiveMergeBinding,
  createLiveShapeEditBinding,
  createVertexDeleteBinding,
} from './consistency-binding';
import { tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';
import { buildVertexDeletePlan } from './vertex-delete';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { aggOf, calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { existingFeaturesAt, verticesAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
} from './property/index';
import { UI_COMMAND_LABEL } from './shell/command-result';

const y = timePointYear;
const COLOR = createColorInfo(false, '#101010', '#202020', '#303030');
const EDIT_YEARS = [1000, 1010, 1020, 1030] as const;
const BOUNDARY_YEARS = [985, 995, 1005, 1015, 1025, 1035, 1045] as const;

const GAP_OPS = [
  'changeStart',
  'setEnd',
  'endHere',
  'deleteAnchor',
  'anchorEdit',
  'reparentExisting',
  'bulkKind',
  'aggMove',
  'snapShare',
  'addInside',
  'vanish',
  'pointLine',
  'mergeVariant',
] as const;
type GapOp = (typeof GAP_OPS)[number];

interface Op {
  readonly kind: 'mixed' | GapOp;
  readonly mixedKind: Kind;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly year: number;
  readonly boundaryYear: number;
}

const opArb: fc.Arbitrary<Op> = fc.record({
  // mixed は状態を散らすために多めに引く。
  kind: fc.constantFrom(
      'mixed' as const, 'mixed' as const, 'mixed' as const,
      'anchorEdit' as const, 'anchorEdit' as const, 'setEnd' as const, 'snapShare' as const,
      'pointLine' as const, 'pointLine' as const,
      ...GAP_OPS,
    ),
  mixedKind: fc.constantFrom(...allKinds),
  a: fc.nat({ max: 63 }),
  b: fc.nat({ max: 63 }),
  c: fc.nat({ max: 63 }),
  year: fc.constantFrom(...EDIT_YEARS),
  boundaryYear: fc.constantFrom(...BOUNDARY_YEARS),
});

interface TimedEntry {
  readonly start: TimePoint;
  readonly end?: TimePoint;
  readonly features: readonly Feature[];
  readonly vertices: ReturnType<typeof verts>;
}

/** 月・日まで持つ開始・終わりで歴史を組む（`hist` は年だけ）。 */
function histAtTime(owner: string, entries: readonly TimedEntry[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((entry, i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(i)}`), {
            features: entry.features,
            vertices: createVertexStore(entry.vertices),
          }),
          entry.start,
          entry.end ?? null,
        ),
      ),
    },
  };
}

/**
 * 頂点を共有する面 A・B（国 P の下）・C（国 Q の下、1020 年 6 月 15 日に角が動く）・E（最上位）と、
 * 点 PT、頂点を共有する線 LN・LN2。A・PT・LN は錨が 3 つあり、名前・色・種別・所属（A）・
 * 点の見た目（PT）が錨ごとに違うので、錨編集で項目ごとに写す元を変えられる。
 * 開始と終わりには月・日まで持つものも混ぜる。
 */
function world(): DomainRoot {
  const at = (id: string, lon: number, lat: number) => [id, lon, lat] as const;
  const a = [at('a0', 0, 0), at('b0', 10, 0), at('b1', 10, 10), at('a1', 0, 10)];
  const b = [at('b0', 10, 0), at('c0', 20, 0), at('c1', 20, 10), at('b1', 10, 10)];
  const c = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 30, 10), at('c1', 20, 10)];
  const cLater = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 34, 13), at('c1', 20, 10)];
  const e = [at('d0', 30, 0), at('e0', 40, 0), at('e1', 40, 10), at('d1', 30, 10)];
  const eLater = [at('d0', 30, 0), at('e0', 40, 0), at('e1', 40, 10), at('d1', 34, 13)];
  const ids = (ring: typeof a) => ring.map(([id]) => id);
  const leafA = (name: string, parent: string, fill: string, kindLabel: string): LeafFeature =>
    createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes(name, 0, 9999),
      createColorInfo(false, fill, '#202020', '#303030'),
      createShape([createTerritoryRing(asRingId('r-A'), ids(a).map(asVertexId))]),
      { parentId: asFeatureId(parent), kindLabel, referenceName: `${name}参照`, detailDocument: `${name}メモ` },
    );
  const point = (
    name: string,
    icon: (typeof POINT_ICON)[keyof typeof POINT_ICON],
    size: (typeof POINT_SIZE)[keyof typeof POINT_SIZE],
    fill: string,
  ): PointFeature =>
    createPointFeature(
      asFeatureId('PT'),
      createBasicAttributes(name, 0, 9999),
      pointLineColorOf(createColorInfo(false, fill, '#202020', '#303030')),
      asVertexId('pt0'),
      {
        kindLabel: '都市',
        referenceName: `${name}参照`,
        detailDocument: `${name}メモ`,
        pointIcon: icon,
        pointSize: size,
      },
    );
  const line = (name: string, fill: string): LineFeature =>
    createLineFeature(
      asFeatureId('LN'),
      createBasicAttributes(name, 0, 9999),
      pointLineColorOf(createColorInfo(false, fill, '#202020', '#303030')),
      ['ln0', 'ln1', 'ln2', 'ln3'].map(asVertexId),
      { kindLabel: '街道', referenceName: `${name}参照`, detailDocument: `${name}メモ` },
    );
  const ln = [at('ln0', 2, 12), at('ln1', 12, 12), at('ln2', 22, 12), at('ln3', 32, 12)];
  const lnMid = [at('ln0', 2, 12), at('ln1', 12, 14), at('ln2', 22, 12), at('ln3', 32, 12)];
  const lnLater = [at('ln0', 2, 12), at('ln1', 12, 14), at('ln2', 22, 15), at('ln3', 32, 12)];
  return project([
    hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
    hist('Q', [{ year: 1000, features: [aggOf('Q')], vertices: [] }]),
    histAtTime('A', [
      { start: y(1000), features: [leafA('A旧', 'P', '#101010', '州')], vertices: verts(a) },
      {
        start: timePointYearMonthDay(1010, 3, 10),
        features: [leafA('A中', 'Q', '#404040', '県')],
        vertices: verts(a),
      },
      { start: y(1020), features: [leafA('A新', 'P', '#707070', '府')], vertices: verts(a) },
    ]),
    hist('B', [{ year: 1000, features: [leafOf('B', ids(b), { parent: 'P' })], vertices: verts(b) }]),
    histAtTime('C', [
      { start: y(1000), features: [leafOf('C', ids(c), { parent: 'Q' })], vertices: verts(c) },
      {
        start: timePointYearMonthDay(1020, 6, 15),
        features: [leafOf('C', ids(cLater), { parent: 'Q' })],
        vertices: verts(cLater),
      },
    ]),
    histAtTime('E', [
      { start: y(1000), features: [leafOf('E', ids(e))], vertices: verts(e) },
      {
        start: timePointYearMonthDay(1020, 6, 15),
        features: [leafOf('E', ids(eLater))],
        vertices: verts(eLater),
      },
    ]),
    histAtTime('PT', [
      {
        start: y(1000),
        features: [point('PT旧', POINT_ICON.Star, POINT_SIZE.Large, '#101010')],
        vertices: verts([at('pt0', 5, 5)]),
      },
      {
        start: timePointYearMonth(1010, 3),
        features: [point('PT中', POINT_ICON.Square, POINT_SIZE.Small, '#404040')],
        vertices: verts([at('pt0', 6, 6)]),
      },
      {
        start: timePointYearMonthDay(1020, 6, 15),
        end: timePointYearMonth(1035, 9),
        features: [point('PT新', POINT_ICON.Triangle, POINT_SIZE.Medium, '#707070')],
        vertices: verts([at('pt0', 7, 5)]),
      },
    ]),
    histAtTime('LN', [
      { start: y(1000), features: [line('LN旧', '#101010')], vertices: verts(ln) },
      { start: timePointYearMonth(1015, 7), features: [line('LN中', '#404040')], vertices: verts(lnMid) },
      { start: y(1025), features: [line('LN新', '#707070')], vertices: verts(lnLater) },
    ]),
    hist('LN2', [
      {
        year: 1000,
        features: [
          createLineFeature(
            asFeatureId('LN2'),
            createBasicAttributes('LN2の名', 0, 9999),
            pointLineColorOf(COLOR),
            ['ln2', 'm0', 'm1'].map(asVertexId),
          ),
        ],
        vertices: verts([at('ln2', 22, 12), at('m0', 22, 20), at('m1', 32, 20)]),
      },
      {
        // LN と共有する ln2 が 1025 年に動くので、こちらも同じ座標で記録する。
        year: 1025,
        features: [
          createLineFeature(
            asFeatureId('LN2'),
            createBasicAttributes('LN2の名', 0, 9999),
            pointLineColorOf(COLOR),
            ['ln2', 'm0', 'm1'].map(asVertexId),
          ),
        ],
        vertices: verts([at('ln2', 22, 15), at('m0', 22, 20), at('m1', 32, 20)]),
      },
    ]),
  ]);
}

/**
 * 開くときの検査のうち、見る 6 つだけを「種類/詳細:地物@年」で返す。
 * 開くときに使うのは checkRepairConsistency である（consistency.ts の説明）。
 * checkConsistency との違いは、知らせるだけの行（unshared-seam・broken-territory-ring・
 * world-circling-ring・line-zero-length-edge）を足すかどうかだけで、inconsistencies は
 * 同じ runConsistency が作る。6 つはどれも知らせるだけの行ではないので、どちらの呼び方でも
 * 同じ行が出る。duplicate-id / cycle は HIERARCHY_VIOLATION の定数を参照する。
 * leaf-empty-shape には定数が無く、consistency.ts の detail リテラルをそのまま書く。
 * フィルタが空回りしないことは、下の陽性確認の検査で 6 つとも拾えることを見る。
 */
function sixKinds(root: DomainRoot): string[] {
  return checkRepairConsistency(root, calendar).inconsistencies
    .filter(
      (row) =>
        row.kind === INCONSISTENCY.TimeConflict ||
        row.kind === INCONSISTENCY.MissingVertexReference ||
        row.kind === INCONSISTENCY.VertexCoordinateDivergence ||
        (row.kind === INCONSISTENCY.TreeTopology &&
          (row.detail === HIERARCHY_VIOLATION.DuplicateId || row.detail === HIERARCHY_VIOLATION.Cycle)) ||
        (row.kind === INCONSISTENCY.ShapePreservation && row.detail === 'leaf-empty-shape'),
    )
    .map((row) => `${row.kind}/${row.detail ?? ''}:${row.featureIds.join(',')}@${String(row.atTime?.year)}`);
}

function access(root: DomainRoot, step: number) {
  let n = 0;
  return {
    getRoot: () => root,
    nextFeatureId: () => asFeatureId(`six-kinds-${String(step)}-f-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`six-kinds-${String(step)}-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`six-kinds-${String(step)}-r-${String((n += 1))}`),
  };
}

function pick<T>(items: readonly T[], n: number): T | undefined {
  return items.length === 0 ? undefined : items[n % items.length];
}

/** 操作する歴上点。年だけ・年月・年月日のどれかは `a` で決める。 */
function timeOf(op: Op): TimePoint {
  const month = 1 + (op.b % 12);
  if (op.a % 3 === 1) return timePointYearMonth(op.year, month);
  if (op.a % 3 === 2) return timePointYearMonthDay(op.year, month, 1 + (op.c % 28));
  return y(op.year);
}

/** 存続期間の境界に使う歴上点。月・日まで持つ形も混ぜる。 */
function boundaryTimeOf(op: Op): TimePoint {
  const month = 1 + (op.c % 12);
  if (op.b % 3 === 1) return timePointYearMonth(op.boundaryYear, month);
  if (op.b % 3 === 2) return timePointYearMonthDay(op.boundaryYear, month, 1 + (op.a % 28));
  return y(op.boundaryYear);
}

function leavesAt(root: DomainRoot, at: TimePoint): LeafFeature[] {
  return existingFeaturesAt(root, at).filter(
    (f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.shape.rings.length > 0,
  );
}

/** その歴上点の記録に載っている地物（存在しない集約地物も含む）。 */
function recordedFeaturesAt(root: DomainRoot, at: TimePoint): Feature[] {
  return root.histories.flatMap((h) => {
    const resolved = resolveAt(h.series, at, calendar);
    return resolved.kind === 'present' ? resolved.entry.anchor.snapshot.features : [];
  });
}

function boxOf(leaf: LeafFeature, root: DomainRoot, at: TimePoint) {
  const store = verticesAt(root, at);
  const ring = leaf.shape.rings[0];
  if (ring === undefined) return undefined;
  const coords = ring.vertexIds.map((id) => store.byId.get(id)?.coordinate);
  if (coords.some((c) => c === undefined)) return undefined;
  const lons = coords.map((c) => c!.lon);
  const lats = coords.map((c) => c!.lat);
  return { minLon: Math.min(...lons), maxLon: Math.max(...lons), minLat: Math.min(...lats), maxLat: Math.max(...lats) };
}

/**
 * `id` とその下位領域。所属変更の行き先の候補から生成の側で外す分である。
 * 画面では、候補の木の行としては出るが選べない（下の検査で確かめる）。
 */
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

/**
 * 1 手の確定結果。`branches` は操作内の分岐（確定して記録が変わった手だけ数える）、
 * `asked` は重なりの確認が出て settle で解いた件数。
 */
interface Applied {
  readonly state: DomainRoot;
  readonly branches: readonly string[];
  readonly asked: number;
  /** 確定した命令。列の終わりに元に戻す・やり直しで往復させる。 */
  readonly command: Command<DomainRoot>;
}

function applied(root: DomainRoot, done: Prepared | undefined, branches: readonly string[]): Applied | undefined {
  return done === undefined
    ? undefined
    : {
        state: done.command.execute(root).state,
        branches,
        asked: done.asked?.length ?? 0,
        command: done.command,
      };
}

/** 1 手を画面と同じ束ねで確定する。断られた・対象が無いときは undefined。 */
function applyOp(root: DomainRoot, op: Op, step: number): Applied | undefined {
  const ids = access(root, step);
  const keepEdited = step % 2 === 0;
  const at = timeOf(op);
  const boundary = boundaryTimeOf(op);
  switch (op.kind) {
    case 'mixed': {
      const done = prepare(root, { kind: op.mixedKind, target: op.a, year: op.year }, step);
      return applied(root, done, [`mixed:${op.mixedKind}`]);
    }
    case 'changeStart':
    case 'setEnd':
    case 'endHere':
    case 'deleteAnchor': {
      const history = pick(root.histories, op.a);
      if (history === undefined || history.series.entries.length === 0) return undefined;
      const entry = pick(history.series.entries, op.b)!;
      const withChildren = op.c % 2 === 0;
      const targetKind = entry.anchor.snapshot.features.find((f) => f.id === history.featureId)?.kind;
      const branches: string[] = [
        ...(targetKind === FEATURE_KIND.Point || targetKind === FEATURE_KIND.Line
          ? [`interval:${targetKind}`]
          : []),
        ...(op.kind === 'setEnd'
          ? [
              op.c % 3 === 0 ? 'setEnd:null' : 'setEnd:year',
              withChildren ? 'setEnd:withChildren' : 'setEnd:withoutChildren',
            ]
          : op.kind === 'endHere'
            ? [withChildren ? 'endHere:withChildren' : 'endHere:withoutChildren']
            : []),
      ];
      const intent =
        op.kind === 'changeStart'
          ? buildChangeStartIntent(history.featureId, entry.anchor.id, boundary)
          : op.kind === 'setEnd'
            ? buildSetEndIntent(
                history.featureId,
                entry.anchor.id,
                op.c % 3 === 0 ? null : boundary,
                withChildren,
              )
            : op.kind === 'deleteAnchor'
              ? buildDeleteAnchorIntent(history.featureId, entry.anchor.id)
              : (() => {
                  const resolved = resolveAt(history.series, at, calendar);
                  return resolved.kind === 'present'
                    ? buildEndHereIntent(history.featureId, resolved.entry.anchor.id, at, withChildren)
                    : undefined;
                })();
      if (intent === undefined) return undefined;
      const binding = createLiveIntervalBinding(ids);
      const begun = binding.start(intent);
      if (!begun.ok) return undefined;
      const done = settle(begun.result, applyToEnd(binding, begun.proposal), [history.featureId], keepEdited);
      return applied(root, done, branches);
    }
    case 'anchorEdit': {
      const candidates = root.histories.filter((h) => h.series.entries.length >= 2);
      const history = pick(candidates, op.a);
      if (history === undefined) return undefined;
      const index = op.b % history.series.entries.length;
      const entry = history.series.entries[index]!;
      // 画面では、値が違う項目だけ写す元を選べる（AnchorEditDialog）。項目ごとに、
      // そのまま・古い錨から・新しい錨からを乱数で選ぶ。真ん中の錨では、古い側と
      // 新しい側を同じ回に混ぜる形も出る。
      const table = anchorEditTable(history.series, history.featureId, entry.anchor.id, {
        histories: root.histories,
        calendar,
      });
      if (table === undefined) return undefined;
      const choices: Partial<Record<string, (typeof ANCHOR_EDIT_SOURCE)[keyof typeof ANCHOR_EDIT_SOURCE]>> = {};
      table.rows.forEach(({ item, cells }, i) => {
        const sources = [ANCHOR_EDIT_SOURCE.Older, ANCHOR_EDIT_SOURCE.Newer].filter(
          (source) => cells[source] === ANCHOR_EDIT_CELL.Differs,
        );
        if (sources.length === 0) return;
        const roll = (op.a >> (i % 6)) + (op.b >> (i % 5)) + (op.c >> (i % 4)) + i;
        if (roll % 3 === 0) return;
        choices[item] = sources[roll % sources.length]!;
      });
      if (Object.keys(choices).length === 0) {
        const first = table.rows.find(({ cells }) =>
          [ANCHOR_EDIT_SOURCE.Older, ANCHOR_EDIT_SOURCE.Newer].some(
            (source) => cells[source] === ANCHOR_EDIT_CELL.Differs,
          ),
        );
        if (first === undefined) return undefined;
        choices[first.item] =
          first.cells[ANCHOR_EDIT_SOURCE.Older] === ANCHOR_EDIT_CELL.Differs
            ? ANCHOR_EDIT_SOURCE.Older
            : ANCHOR_EDIT_SOURCE.Newer;
      }
      const chosen = Object.entries(choices);
      const branches = [
        ...(chosen.some(([, source]) => source === ANCHOR_EDIT_SOURCE.Older) ? ['anchorEdit:older'] : []),
        ...(chosen.some(([, source]) => source === ANCHOR_EDIT_SOURCE.Newer) ? ['anchorEdit:newer'] : []),
        ...(chosen.some(([, source]) => source === ANCHOR_EDIT_SOURCE.Older) &&
        chosen.some(([, source]) => source === ANCHOR_EDIT_SOURCE.Newer)
          ? ['anchorEdit:mixedSources']
          : []),
        ...chosen.map(([item]) => `anchorEditItem:${item}`),
      ];
      const planned = createEditProposal<AnchorEditSnapshot>(history.featureId, entry.start, {
        anchorId: entry.anchor.id,
        choices: choices as AnchorEditChoices,
        mintTime: step,
      });
      const binding = createLiveAnchorEditBinding(ids);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [history.featureId], keepEdited);
      return applied(root, done, branches);
    }
    case 'reparentExisting': {
      const features = existingFeaturesAt(root, at);
      // 上位領域を持てるのは面だけなので、移す対象も面に限る。
      const target = pick(features.filter(isAreaFeature), op.a);
      if (target === undefined) return undefined;
      const targets = [target];
      if (op.c % 3 === 0) {
        const second = pick(features.filter(isAreaFeature).filter((f) => f.id !== target.id), op.b);
        if (second !== undefined) targets.push(second);
      }
      const excluded = new Set<FeatureId>();
      for (const t of targets) for (const id of selfAndDescendants(features, t.id)) excluded.add(id);
      const destinations = features.filter(
        (f) => f.kind === FEATURE_KIND.Aggregate && !excluded.has(f.id) && targets.some((t) => t.parentId !== f.id),
      );
      const destination = pick(destinations, op.b);
      if (destination === undefined) return undefined;
      const built = buildAffiliationProposalForTargets(
        features,
        targets.map((t) => t.id),
        parentExisting(destination.id),
        {
          idState: createIdGeneratorState(step, 0),
          now: () => step,
          vertexStore: verticesAt(root, at),
          reservedIds: collectRawIds(root),
        },
      );
      if (built.status !== 'proposal') return undefined;
      const planned = toAffiliationEditProposal(built.proposal, at);
      const binding = createLiveAffiliationBinding(ids);
      const done = settle(
        binding.startProcess(planned),
        applyToEnd(binding, planned),
        targets.map((t) => t.id),
        keepEdited,
      );
      return applied(root, done, [targets.length >= 2 ? 'reparentExisting:multi' : 'reparentExisting:single']);
    }
    case 'bulkKind': {
      const features = existingFeaturesAt(root, at);
      const chosen = features.filter((_, i) => (i + op.a) % 2 === 0).map((f) => f.id);
      if (chosen.length < 2) return undefined;
      // 画面（useBulkKindLabelCommands）も同じ直呼びで、createLive*Binding は通らない。
      const built = createBulkKindLabelCommandForRoot(root, chosen, `種別${String(step)}`, at);
      // 複数の地物が実際に変わった手だけを数える。
      return built === null || built.changedIds.length < 2
        ? undefined
        : { state: built.command.execute(root).state, branches: [], asked: 0, command: built.command };
    }
    case 'aggMove': {
      const features = existingFeaturesAt(root, at);
      const agg = pick(features.filter((f) => f.kind === FEATURE_KIND.Aggregate), op.a);
      if (agg === undefined) return undefined;
      const family = selfAndDescendants(features, agg.id);
      const cited = new Set(
        leavesAt(root, at)
          .filter((l) => family.has(l.id))
          .flatMap((l) => referencedVertexIds(l)),
      );
      const store = verticesAt(root, at);
      const d = op.c % 2 === 0 ? 0.5 : -0.5;
      const moved = [...store.byId.values()]
        .filter((v) => cited.has(v.id))
        .map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon + d, v.coordinate.lat)));
      if (moved.length === 0) return undefined;
      const planned = createEditProposal(agg.id, at, { feature: agg, vertices: moved });
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [agg.id], keepEdited);
      return applied(root, done, []);
    }
    case 'snapShare': {
      const leaves = leavesAt(root, at);
      const target = pick(leaves, op.a);
      const ring = target?.shape.rings[0];
      const dragged = ring === undefined ? undefined : pick(ring.vertexIds, op.b);
      if (target === undefined || dragged === undefined) return undefined;
      const mine = new Set(referencedVertexIds(target));
      const others = leaves
        .filter((l) => l.id !== target.id)
        .flatMap((l) => referencedVertexIds(l))
        .filter((v) => !mine.has(v));
      const snapTo = pick(others, op.c);
      const body = snapTo === undefined ? undefined : verticesAt(root, at).byId.get(snapTo);
      if (snapTo === undefined || body === undefined) return undefined;
      const planned = createEditProposal(target.id, at, {
        feature: target,
        vertices: [createVertex(dragged, body.coordinate)],
        sharePair: { dragged, target: snapTo },
      });
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
      return applied(root, done, []);
    }
    case 'addInside': {
      const host = pick(leavesAt(root, at), op.a);
      if (host === undefined) return undefined;
      const box = boxOf(host, root, at);
      if (box === undefined) return undefined;
      const inside = op.c % 2 === 0;
      const cx = inside ? (box.minLon + box.maxLon) / 2 : box.maxLon;
      const cy = inside ? (box.minLat + box.maxLat) / 2 : box.maxLat;
      const r = inside
        ? Math.min(box.maxLon - box.minLon, box.maxLat - box.minLat) * 0.2
        : 2 + (op.b % 3);
      const coords = [
        createCoordinate(cx - r, cy - r),
        createCoordinate(cx + r, cy - r),
        createCoordinate(cx + r, cy + r),
        createCoordinate(cx - r, cy + r),
      ];
      const vertices = coords.map((c) => createVertex(ids.nextVertexId(), c));
      const featureId = ids.nextFeatureId();
      // 画面で面の中に描いたときの上位領域の既定は、描いた点をすべて含む面のうち選べる
      // いちばん内側のもの（useAddTool の defaultParentId）。候補には末端地物も入るが
      // 直轄領は入らない（domain/add/parent-candidates.ts）ので、直轄領の中に描いた面は
      // その上位領域の下に並ぶ。ここも同じにする。吸着で頂点を共有する形は作らないので
      // sharedCandidateIds は空で、画面で吸着せずに描いた場合に当たる。
      const parentId = inside && !isDirectDomainLeaf(host) ? host.id : host.parentId;
      const feature = createLeafFeature(
        featureId,
        createBasicAttributes('足した面', op.year, op.year),
        COLOR,
        createShape([createTerritoryRing(ids.nextRingId(), vertices.map((v) => v.id))]),
        parentId === undefined ? undefined : { parentId },
      );
      const planned = createEditProposal(featureId, at, {
        feature,
        vertices,
        sharedCandidateIds: new Map(),
      });
      const binding = createLiveAddBinding(ids);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [featureId], keepEdited);
      return applied(root, done, [inside ? 'addInside:inside' : 'addInside:outside']);
    }
    case 'vanish': {
      const target = pick(leavesAt(root, at), op.a);
      if (target === undefined) return undefined;
      const planned = createEditProposal(target.id, at, snapshotForDeletedFeature(target.id));
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.RingDelete, true);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
      return applied(root, done, []);
    }
    case 'pointLine': {
      // 点情報・線情報の追加・移動・頂点の削除・削除・存続期間の編集。
      // 上位領域は持たない。線の追加では、既にある線の頂点へ吸着して共有する形も混ぜる
      // （画面の吸着は線は線どうしだけ。点は頂点を共有しない）。
      const sub = op.c % 5;
      const features = existingFeaturesAt(root, at);
      const pointLines = features.filter(
        (f): f is PointFeature | LineFeature =>
          f.kind === FEATURE_KIND.Point || f.kind === FEATURE_KIND.Line,
      );
      if (sub === 0) {
        const isPoint = op.b % 2 === 0;
        const lon = -70 + (op.a % 10) * 6;
        const lat = -30 + (op.b % 6) * 7;
        const featureId = ids.nextFeatureId();
        const lines = pointLines.filter((f): f is LineFeature => f.kind === FEATURE_KIND.Line);
        const hostLine = isPoint ? undefined : pick(lines, op.a);
        const sharedId =
          hostLine === undefined ? undefined : pick(hostLine.vertexIds, op.b);
        const sharedBody =
          sharedId === undefined ? undefined : verticesAt(root, at).byId.get(sharedId);
        const coords = isPoint
          ? [createCoordinate(lon, lat)]
          : [
              createCoordinate(lon, lat),
              createCoordinate(lon + 5, lat + 2),
              createCoordinate(lon + 9, lat - 1),
            ];
        const vertices = coords.map((coord, i) =>
          i === 0 && sharedId !== undefined && sharedBody !== undefined
            ? sharedBody
            : createVertex(ids.nextVertexId(), coord),
        );
        const feature = isPoint
          ? createPointFeature(
              featureId,
              createBasicAttributes('足した点', op.year, op.year),
              pointLineColorOf(COLOR),
              vertices[0]!.id,
              { pointIcon: POINT_ICON.Star, pointSize: POINT_SIZE.Large },
            )
          : createLineFeature(
              featureId,
              createBasicAttributes('足した線', op.year, op.year),
              pointLineColorOf(COLOR),
              vertices.map((v) => v.id),
            );
        const planned = createEditProposal(featureId, at, {
          feature,
          vertices,
          sharedCandidateIds:
            sharedId !== undefined && sharedBody !== undefined && hostLine !== undefined
              ? new Map([[sharedId, hostLine.id]])
              : new Map(),
        });
        const binding = createLiveAddBinding(ids);
        const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [featureId], keepEdited);
        return applied(root, done, [
          isPoint ? 'pointLine:addPoint' : 'pointLine:addLine',
          ...(sharedId !== undefined && sharedBody !== undefined ? ['pointLine:addLineShared'] : []),
        ]);
      }
      const target = pick(pointLines, op.a);
      if (target === undefined) return undefined;
      if (sub === 1) {
        const vertexId = pick(referencedVertexIds(target), op.b);
        const body = vertexId === undefined ? undefined : verticesAt(root, at).byId.get(vertexId);
        if (vertexId === undefined || body === undefined) return undefined;
        const d = op.b % 2 === 0 ? 0.5 : -0.5;
        const planned = createEditProposal(target.id, at, {
          feature: target,
          vertices: [createVertex(vertexId, createCoordinate(body.coordinate.lon + d, body.coordinate.lat + d))],
        });
        const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
        const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
        return applied(root, done, [`pointLine:move-${target.kind}`]);
      }
      if (sub === 2) {
        const vertexId = pick(referencedVertexIds(target), op.b);
        if (vertexId === undefined) return undefined;
        const plan = buildVertexDeletePlan(
          { getRoot: () => root, getTime: () => at },
          { ownerFeatureId: target.id, vertexIds: new Set([vertexId]) },
        );
        if (plan === null || plan.kind === 'refused') return undefined;
        const planned = createEditProposal(plan.featureId, at, plan.snapshot);
        const binding = createVertexDeleteBinding(ids);
        const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
        return applied(root, done, [`pointLine:deleteVertex-${target.kind}`, `pointLine:deleteVertex-${plan.kind}`]);
      }
      if (sub === 3) {
        const built = tryCreateDeleteFeatureCommandForRoot(root, target.id);
        if (built.kind !== 'ready') return undefined;
        return {
          state: built.command.execute(root).state,
          branches: [`pointLine:delete-${target.kind}`],
          asked: 0,
          command: built.command,
        };
      }
      // 存続期間の編集。対象は点・線の歴史に限る。
      const histories = root.histories.filter((h) =>
        h.series.entries.some((entry) =>
          entry.anchor.snapshot.features.some(
            (f) => f.id === h.featureId && (f.kind === FEATURE_KIND.Point || f.kind === FEATURE_KIND.Line),
          ),
        ),
      );
      const history = pick(histories, op.a);
      if (history === undefined) return undefined;
      const entry = pick(history.series.entries, op.b)!;
      const withChildren = op.b % 2 === 0;
      const intent =
        op.b % 4 === 0
          ? buildChangeStartIntent(history.featureId, entry.anchor.id, boundary)
          : op.b % 4 === 1
            ? buildSetEndIntent(history.featureId, entry.anchor.id, op.a % 3 === 0 ? null : boundary, withChildren)
            : op.b % 4 === 2
              ? buildDeleteAnchorIntent(history.featureId, entry.anchor.id)
              : (() => {
                  const resolved = resolveAt(history.series, at, calendar);
                  return resolved.kind === 'present'
                    ? buildEndHereIntent(history.featureId, resolved.entry.anchor.id, at, withChildren)
                    : undefined;
                })();
      if (intent === undefined) return undefined;
      const binding = createLiveIntervalBinding(ids);
      const begun = binding.start(intent);
      if (!begun.ok) return undefined;
      const done = settle(begun.result, applyToEnd(binding, begun.proposal), [history.featureId], keepEdited);
      const historyKind = history.series.entries
        .flatMap((e) => e.anchor.snapshot.features)
        .find((f) => f.id === history.featureId)?.kind;
      return applied(root, done, [`pointLine:interval-${String(historyKind)}`]);
    }
    case 'mergeVariant': {
      // 結合で、結果の上位領域（既にあるもの・新しく作るもの・最上位）と属性
      // （結合する地物のどちらかから引き継ぐ・新しい値）の選び方を変える。
      const leaves = leavesAt(root, at);
      const first = pick(leaves, op.a);
      if (first === undefined) return undefined;
      const mine = new Set(referencedVertexIds(first));
      const neighbors = leaves.filter(
        (f) => f.id !== first.id && referencedVertexIds(f).some((id) => mine.has(id)),
      );
      const second = pick(neighbors.length > 0 ? neighbors : leaves.filter((f) => f.id !== first.id), op.b);
      if (second === undefined) return undefined;
      const features = existingFeaturesAt(root, at);
      const targetIds = [first.id, second.id];
      const parentCandidates = allowedMergeParentCandidates(features, targetIds, absentAggregates(recordedFeaturesAt(root, at)));
      const parentChoice = op.c % 3;
      const existingParent = pick(parentCandidates, op.b);
      let parentDecision: ParentDecision;
      let parentBranch: string;
      if (parentChoice === 0 && existingParent !== undefined) {
        parentDecision = parentExisting(existingParent.featureId);
        parentBranch = 'mergeVariant:parentExisting';
      } else if (parentChoice === 1) {
        parentDecision = parentCreate(
          { name: `結合の上位${String(step)}` },
          existingParent !== undefined && op.a % 2 === 0
            ? parentExisting(existingParent.featureId)
            : parentNone,
        );
        parentBranch = 'mergeVariant:parentCreate';
      } else {
        parentDecision = parentNone;
        parentBranch = 'mergeVariant:parentNone';
      }
      const inherit = op.b % 2 === 0;
      const propertyDecision: PropertyDecision = inherit
        ? propertyInherit(op.a % 2 === 0 ? first.id : second.id)
        : propertyNew({
            attributes: createBasicAttributes(`結合${String(step)}`, op.year, op.year),
            color: COLOR,
          });
      const merged = mergeOnScreen(root, at, {
        features,
        vertices: verticesAt(root, at),
        targetIds,
        parentDecision,
        propertyDecision,
        ids,
      });
      if (merged.status !== MERGE_STATUS.Proposal) return undefined;
      const planned = toMergeEditProposal(merged.proposal, at);
      const binding = createLiveMergeBinding(ids);
      const done = settle(
        binding.startProcess(planned),
        applyToEnd(binding, planned),
        [merged.proposal.resultFeatureId],
        keepEdited,
      );
      return applied(root, done, [
        parentBranch,
        inherit ? 'mergeVariant:propertyInherit' : 'mergeVariant:propertyNew',
      ]);
    }
  }
}

// 分岐・mixed の種類ごとの確定回数の下限（expect は「下限より大きい」）。
// 下限は、FC_SEED_OFFSET +0〜+20 の実測の最少の半分（切り捨て）に置く。
// group・deleteHole・deleteVertex は確定 0 回の offset があるため入れない（下の注記）。
const BRANCH_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ['setEnd:null', 0],
  ['setEnd:year', 18],
  ['setEnd:withChildren', 10],
  ['setEnd:withoutChildren', 8],
  ['endHere:withChildren', 15],
  ['endHere:withoutChildren', 12],
  ['reparentExisting:single', 19],
  ['reparentExisting:multi', 8],
  ['anchorEdit:older', 37],
  ['anchorEdit:newer', 38],
  ['anchorEdit:mixedSources', 11],
  ['anchorEditItem:shape', 24],
  ['anchorEditItem:parent', 9],
  ['anchorEditItem:name', 24],
  ['anchorEditItem:color', 26],
  ['anchorEditItem:kindLabel', 15],
  ['anchorEditItem:referenceName', 26],
  ['anchorEditItem:detailDocument', 24],
  ['anchorEditItem:pointIcon', 8],
  ['anchorEditItem:pointSize', 7],
  ['addInside:inside', 19],
  ['addInside:outside', 15],
  ['interval:point', 7],
  ['interval:line', 14],
  ['pointLine:addPoint', 8],
  ['pointLine:addLine', 10],
  ['pointLine:addLineShared', 10],
  ['pointLine:move-point', 6],
  ['pointLine:move-line', 16],
  ['pointLine:deleteVertex-point', 6],
  ['pointLine:deleteVertex-line', 14],
  ['pointLine:deleteVertex-survive', 13],
  ['pointLine:deleteVertex-delete-feature', 6],
  ['pointLine:delete-point', 6],
  ['pointLine:delete-line', 13],
  ['pointLine:interval-point', 2],
  ['pointLine:interval-line', 5],
  ['mergeVariant:parentExisting', 10],
  ['mergeVariant:parentCreate', 10],
  ['mergeVariant:parentNone', 10],
  ['mergeVariant:propertyInherit', 17],
  ['mergeVariant:propertyNew', 17],
  ['time:monthDay', 371],
  ['boundary:monthDay', 103],
  // 元に戻す・やり直しは、確定した命令の全部について数える。
  ['undo:changeStart', 16],
  ['redo:changeStart', 16],
  ['undo:setEnd', 20],
  ['redo:setEnd', 20],
  ['undo:endHere', 29],
  ['redo:endHere', 29],
  ['undo:deleteAnchor', 17],
  ['redo:deleteAnchor', 17],
  ['undo:anchorEdit', 66],
  ['redo:anchorEdit', 66],
  ['undo:reparentExisting', 32],
  ['redo:reparentExisting', 32],
  ['undo:bulkKind', 39],
  ['redo:bulkKind', 39],
  ['undo:aggMove', 36],
  ['redo:aggMove', 36],
  ['undo:snapShare', 25],
  ['redo:snapShare', 25],
  ['undo:addInside', 41],
  ['redo:addInside', 41],
  ['undo:vanish', 38],
  ['redo:vanish', 38],
  ['undo:pointLine', 121],
  ['redo:pointLine', 121],
  ['undo:mergeVariant', 38],
  ['redo:mergeVariant', 38],
  ['mixed:add', 5],
  ['mixed:rename', 4],
  ['mixed:move', 6],
  ['mixed:insert', 6],
  ['mixed:hole', 5],
  ['mixed:extend', 4],
  ['mixed:detach', 3],
  ['mixed:deleteFeature', 5],
  ['mixed:split', 3],
  ['mixed:drill', 4],
  ['mixed:merge', 5],
  ['mixed:overlap', 5],
  ['mixed:recolor', 4],
];
// 重なりの確認が出て settle で解いて確定した回数の下限。
// FC_SEED_OFFSET +0〜+20 の実測の最少 133 回の半分（切り捨て）に置く。
const ASKED_FLOOR = 66;
// 例外の上限。FC_SEED_OFFSET +0〜+20 の実測は 0 回だったので、1 回でも出たら落とす。
const EXCEPTION_CAP = 0;

describe('確定の直後に、開くときの壊れ方 6 つが無い（性質）', () => {
  it('6 つのフィルタが、壊れた入力を合成すると 6 つとも拾える（陽性確認）', () => {
    const square = (id: string, lon: number) =>
      [
        [`${id}0`, lon, 0],
        [`${id}1`, lon + 10, 0],
        [`${id}2`, lon + 10, 10],
        [`${id}3`, lon, 10],
      ] as const;
    const face = (id: string, lon: number, parent?: string) => ({
      year: 1000,
      features: [leafOf(id, square(id, lon).map(([v]) => v), parent === undefined ? {} : { parent })],
      vertices: verts(square(id, lon)),
    });
    const broken: ReadonlyArray<readonly [string, DomainRoot]> = [
      [
        'tree-topology/duplicate-id:',
        project([hist('A', [face('A', 0)]), hist('B', [{ ...face('A', 20), features: [leafOf('A', square('A', 20).map(([v]) => v))] }])]),
      ],
      [
        'time-conflict/',
        project([
          hist('A', [
            { ...face('A', 0), end: 1030 },
            { ...face('A', 0), year: 1010 },
          ]),
        ]),
      ],
      [
        'shape-preservation/leaf-empty-shape:',
        project([
          hist('A', [
            {
              year: 1000,
              features: [createLeafFeature(asFeatureId('A'), createBasicAttributes('空', 0, 9999), COLOR, createShape([]))],
              vertices: [],
            },
          ]),
        ]),
      ],
      [
        'missing-vertex-reference/',
        project([hist('A', [{ year: 1000, features: [leafOf('A', ['x0', 'x1', 'x2', 'x3'])], vertices: [] }])]),
      ],
      [
        'vertex-coordinate-divergence/',
        project([
          hist('A', [face('A', 0)]),
          hist('B', [
            {
              year: 1000,
              features: [leafOf('B', ['A1', 'b1', 'b2', 'A2'])],
              vertices: verts([
                ['A1', 11, 0],
                ['b1', 20, 0],
                ['b2', 20, 10],
                ['A2', 10, 10],
              ]),
            },
          ]),
        ]),
      ],
      [
        'tree-topology/cycle:',
        project([
          hist('P', [{ year: 1000, features: [aggOf('P', 'Q')], vertices: [] }]),
          hist('Q', [{ year: 1000, features: [aggOf('Q', 'P')], vertices: [] }]),
          hist('A', [face('A', 0, 'P')]),
        ]),
      ],
    ];
    for (const [prefix, root] of broken) {
      expect(
        sixKinds(root).some((row) => row.startsWith(prefix)),
        `${prefix}: ${JSON.stringify(sixKinds(root))}`,
      ).toBe(true);
    }
  });

  it('所属変更の候補では、自分と自分の下位領域は選べない', () => {
    // 画面（ReparentToolController）は、その年に存在する地物と存在しない集約地物を
    // destinationCandidateFeatures で並べ、行ごとに isLegalNewParent で選べるかを決める。
    // 候補の木の行としては出るが、選べる形では出ないことを、候補を作る関数で確かめる。
    const root = world();
    for (const at of [y(1000), timePointYearMonthDay(1010, 3, 10), y(1020)]) {
      const existing = existingFeaturesAt(root, at);
      const recorded = recordedFeaturesAt(root, at);
      const candidates = destinationCandidateFeatures(existing, absentAggregates(recorded));
      const forest = buildForest(candidates);
      for (const target of existing.filter(isAreaFeature)) {
        const self = isLegalNewParent(forest, target.id, target.id);
        expect(self.ok, `${String(target.id)} 自身`).toBe(false);
        if (!self.ok) expect(self.reason).toBe(AFFILIATION_REJECT.SameFeature);
        for (const descendant of descendantIds(forest, target.id)) {
          const verdict = isLegalNewParent(forest, target.id, descendant);
          expect(verdict.ok, `${String(target.id)} の下位 ${String(descendant)}`).toBe(false);
          if (!verdict.ok) {
            // 点・線は種別の理由で先に断られる。面の下位領域は循環の理由で断られる。
            expect([AFFILIATION_REJECT.Cycle, AFFILIATION_REJECT.ParentKind]).toContain(verdict.reason);
          }
        }
      }
    }
  });

  it('存続期間・錨編集・所属変更・一括変更などを混ぜた列で、見た範囲では 6 つが出ない', () => {
    const committed = new Map<string, number>();
    const branches = new Map<string, number>();
    const exceptions = new Map<string, number>();
    const exceptionMessages = new Map<string, string>();
    const mixedAttempts = new Map<string, number>();
    let askedTotal = 0;
    let askedCommits = 0;
    const bump = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 10, maxLength: 18 }), (ops) => {
        let root = world();
        const initial = root;
        const history: Array<{ readonly kind: string; readonly command: Command<DomainRoot> }> = [];
        expect(sixKinds(root)).toEqual([]);
        ops.forEach((op, step) => {
          if (op.kind === 'mixed') bump(mixedAttempts, op.mixedKind);
          let done: Applied | undefined;
          try {
            done = applyOp(root, op, step);
          } catch (error) {
            // 例外は数えて下で上限を置く。画面の束ねが断りに変える形も、入力の組み立てや
            // settle の呼び出しの誤りも、ここでは区別できないため、黙って捨てない。
            bump(exceptions, op.kind);
            if (!exceptionMessages.has(op.kind)) {
              exceptionMessages.set(op.kind, error instanceof Error ? error.message : String(error));
            }
            return;
          }
          if (done === undefined) return;
          if (JSON.stringify(serialize(done.state)) === JSON.stringify(serialize(root))) return;
          bump(committed, op.kind);
          for (const branch of done.branches) bump(branches, branch);
          if (op.kind !== 'mixed' && timeOf(op).granularity !== 'year') bump(branches, 'time:monthDay');
          if (
            (op.kind === 'changeStart' || op.kind === 'setEnd' || op.kind === 'pointLine') &&
            boundaryTimeOf(op).granularity !== 'year'
          ) {
            bump(branches, 'boundary:monthDay');
          }
          if (done.asked > 0) {
            askedCommits += 1;
            askedTotal += done.asked;
          }
          root = done.state;
          history.push({ kind: op.kind, command: done.command });
          expect(sixKinds(root), op.kind).toEqual([]);
        });
        // 保存して開き直した記録でも 6 つが無い（開くときの検査そのもの）。
        const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
        if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`開けない: ${JSON.stringify(parsed)}`);
        expect(sixKinds(manifestToProject(parsed.manifest))).toEqual([]);
        // 確定した命令を全部元に戻してからやり直す。途中のどの状態でも 6 つが出ないことと、
        // 両端の記録が元と一致することを見る。
        const final = root;
        for (let i = history.length - 1; i >= 0; i -= 1) {
          root = history[i]!.command.undo(root).state;
          bump(branches, `undo:${history[i]!.kind}`);
          expect(sixKinds(root), `undo:${history[i]!.kind}`).toEqual([]);
        }
        expect(JSON.stringify(serialize(root))).toBe(JSON.stringify(serialize(initial)));
        for (const entry of history) {
          root = entry.command.redo(root).state;
          bump(branches, `redo:${entry.kind}`);
          expect(sixKinds(root), `redo:${entry.kind}`).toEqual([]);
        }
        expect(JSON.stringify(serialize(root))).toBe(JSON.stringify(serialize(final)));
      }),
      { seed: fcSeed(270001), numRuns: 150 },
    );
    console.log(
      'six-kinds committed',
      JSON.stringify(Object.fromEntries([...committed].sort())),
      'branches',
      JSON.stringify(Object.fromEntries([...branches].sort())),
      'asked',
      JSON.stringify({ commits: askedCommits, total: askedTotal }),
      'exceptions',
      JSON.stringify(Object.fromEntries([...exceptions].sort())),
      JSON.stringify(Object.fromEntries([...exceptionMessages].sort())),
      'mixedAttempts',
      JSON.stringify(Object.fromEntries([...mixedAttempts].sort())),
    );
    // 空回りで通らないよう、操作ごとに確定した回数の下限を置く。下限 16 は、
    // FC_SEED_OFFSET +0〜+20 でいちばん少なかった操作（changeStart の 33 回）の
    // 半分（切り捨て）である。
    for (const kind of GAP_OPS) expect(committed.get(kind) ?? 0, kind).toBeGreaterThan(16);
    expect(committed.get('mixed') ?? 0).toBeGreaterThan(150);
    // 操作内の分岐・mixed の種類ごと・重なり解決が実際に走った回数の下限。
    // 下限は、FC_SEED_OFFSET +0〜+20 の実測の最少の半分（切り捨て）に置く。
    for (const [branch, floor] of BRANCH_FLOORS) {
      expect(branches.get(branch) ?? 0, branch).toBeGreaterThan(floor);
    }
    expect(askedCommits, 'settle で重なりを解いて確定した回数').toBeGreaterThan(ASKED_FLOOR);
    // mixed の各種類は引かれた回数にも下限を置く。group（親の無い面が 2 つ要る）と
    // deleteHole（穴を持つ面がその年に要る）と deleteVertex（頂点が 5 つ以上の面が要る）は
    // 確定が 0 回の offset があるので、確定の
    // 下限は置かず、引かれた回数だけを見る。allKinds 全種が記録を変えることは
    // edit-roundtrip が見る。下限 3 は、FC_SEED_OFFSET +0〜+20 でいちばん少なかった
    // 種類（split の 7 回）の半分（切り捨て）である。
    for (const kind of allKinds) expect(mixedAttempts.get(kind) ?? 0, `mixedAttempts:${kind}`).toBeGreaterThan(3);
    // 例外が増えたら落ちる。
    const exceptionTotal = [...exceptions.values()].reduce((sum, n) => sum + n, 0);
    expect(exceptionTotal, `exceptions ${JSON.stringify(Object.fromEntries([...exceptions].sort()))}`).toBeLessThanOrEqual(
      EXCEPTION_CAP,
    );
  }, 120_000);
});

