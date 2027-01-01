// 開くときに見つける壊れ方のうち、次の 6 つを、編集の確定の直後に見る（第 270 キュー）。
//   duplicate-id / time-conflict / leaf-empty-shape / missing-vertex-reference /
//   vertex-coordinate-divergence / cycle
// 既存の混在操作の検査のうち、確定のたびに全部の種類を見るのは edit-roundtrip（allKinds 16 種）と
// mixed-command-history の長い列（longKinds 14 種）だけである。mixed-command-history の短い列は
// 列の両端の開き直しだけを見る。ここでは、その確定直後の検査を通っていない操作――存続期間の編集
// （開始年の移動・終わりを打つ／外す・この年で終了する・歴史の錨の削除）、ほかの錨から写す錨編集、
// 既にある上位領域への所属変更、複数の地物の種別の一括変更、集約地物の移動、吸着の共有、
// 面の中・上位領域の下への追加、最後の外周の削除――を mixed-operations の操作と混ぜて、
// 確定の直後に 6 つだけを見る。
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

import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { ANCHOR_EDIT_SOURCE, type AnchorEditChoices } from '../domain/editing/anchor-edit';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import type { AnchorEditSnapshot } from '../domain/editing/apply-anchor-edit';
import {
  FEATURE_KIND,
  createLeafFeature,
  isDirectDomainLeaf,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { HIERARCHY_VIOLATION } from '../domain/hierarchy/validate';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkRepairConsistency, INCONSISTENCY } from '../domain/persistence/consistency';
import { manifestToProject, serialize } from '../domain/persistence/index';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { collectRawIds } from '../domain/project-ids';
import { createShape, createTerritoryRing } from '../domain/ring';
import { snapshotForDeletedFeature } from '../domain/ring-edit/confirm';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { allKinds, prepare, settle, type Kind, type Prepared } from '../test-support/mixed-operations';
import { applyToEnd } from '../test-support/apply-to-end';

import { createBulkKindLabelCommandForRoot } from './bulk-kind-label-command';
import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveAnchorEditBinding,
  createLiveShapeEditBinding,
} from './consistency-binding';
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
      ...GAP_OPS,
    ),
  mixedKind: fc.constantFrom(...allKinds),
  a: fc.nat({ max: 63 }),
  b: fc.nat({ max: 63 }),
  c: fc.nat({ max: 63 }),
  year: fc.constantFrom(...EDIT_YEARS),
  boundaryYear: fc.constantFrom(...BOUNDARY_YEARS),
});

/** 頂点を共有する面 A・B（国 P の下）・C（国 Q の下、1020 年に角が動く）・E（最上位）。 */
function world(): DomainRoot {
  const at = (id: string, lon: number, lat: number) => [id, lon, lat] as const;
  const a = [at('a0', 0, 0), at('b0', 10, 0), at('b1', 10, 10), at('a1', 0, 10)];
  const b = [at('b0', 10, 0), at('c0', 20, 0), at('c1', 20, 10), at('b1', 10, 10)];
  const c = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 30, 10), at('c1', 20, 10)];
  const cLater = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 34, 13), at('c1', 20, 10)];
  const e = [at('d0', 30, 0), at('e0', 40, 0), at('e1', 40, 10), at('d1', 30, 10)];
  const eLater = [at('d0', 30, 0), at('e0', 40, 0), at('e1', 40, 10), at('d1', 34, 13)];
  const ids = (ring: typeof a) => ring.map(([id]) => id);
  return project([
    hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
    hist('Q', [{ year: 1000, features: [aggOf('Q')], vertices: [] }]),
    hist('A', [{ year: 1000, features: [leafOf('A', ids(a), { parent: 'P' })], vertices: verts(a) }]),
    hist('B', [{ year: 1000, features: [leafOf('B', ids(b), { parent: 'P' })], vertices: verts(b) }]),
    hist('C', [
      { year: 1000, features: [leafOf('C', ids(c), { parent: 'Q' })], vertices: verts(c) },
      { year: 1020, features: [leafOf('C', ids(cLater), { parent: 'Q' })], vertices: verts(cLater) },
    ]),
    hist('E', [
      { year: 1000, features: [leafOf('E', ids(e))], vertices: verts(e) },
      { year: 1020, features: [leafOf('E', ids(eLater))], vertices: verts(eLater) },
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
    nextFeatureId: () => asFeatureId(`q270-${String(step)}-f-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`q270-${String(step)}-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`q270-${String(step)}-r-${String((n += 1))}`),
  };
}

function pick<T>(items: readonly T[], n: number): T | undefined {
  return items.length === 0 ? undefined : items[n % items.length];
}

function leavesAt(root: DomainRoot, year: number): LeafFeature[] {
  return existingFeaturesAt(root, y(year)).filter(
    (f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.shape.rings.length > 0,
  );
}

function boxOf(leaf: LeafFeature, root: DomainRoot, year: number) {
  const store = verticesAt(root, y(year));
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
 * 画面の候補に出るかどうかは調べていない。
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
}

function applied(root: DomainRoot, done: Prepared | undefined, branches: readonly string[]): Applied | undefined {
  return done === undefined
    ? undefined
    : { state: done.command.execute(root).state, branches, asked: done.asked?.length ?? 0 };
}

/** 1 手を画面と同じ束ねで確定する。断られた・対象が無いときは undefined。 */
function applyOp(root: DomainRoot, op: Op, step: number): Applied | undefined {
  const ids = access(root, step);
  const keepEdited = step % 2 === 0;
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
      const branches: string[] =
        op.kind === 'setEnd'
          ? [
              op.c % 3 === 0 ? 'setEnd:null' : 'setEnd:year',
              withChildren ? 'setEnd:withChildren' : 'setEnd:withoutChildren',
            ]
          : op.kind === 'endHere'
            ? [withChildren ? 'endHere:withChildren' : 'endHere:withoutChildren']
            : [];
      const intent =
        op.kind === 'changeStart'
          ? buildChangeStartIntent(history.featureId, entry.anchor.id, y(op.boundaryYear))
          : op.kind === 'setEnd'
            ? buildSetEndIntent(
                history.featureId,
                entry.anchor.id,
                op.c % 3 === 0 ? null : y(op.boundaryYear),
                withChildren,
              )
            : op.kind === 'deleteAnchor'
              ? buildDeleteAnchorIntent(history.featureId, entry.anchor.id)
              : (() => {
                  const resolved = resolveAt(history.series, y(op.year), calendar);
                  return resolved.kind === 'present'
                    ? buildEndHereIntent(history.featureId, resolved.entry.anchor.id, y(op.year), withChildren)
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
      const source =
        op.c % 2 === 0 && index > 0
          ? ANCHOR_EDIT_SOURCE.Older
          : index < history.series.entries.length - 1
            ? ANCHOR_EDIT_SOURCE.Newer
            : ANCHOR_EDIT_SOURCE.Older;
      const choices: AnchorEditChoices = { shape: source, parent: source, name: source, color: source };
      const planned = createEditProposal<AnchorEditSnapshot>(history.featureId, entry.start, {
        anchorId: entry.anchor.id,
        choices,
        mintTime: step,
      });
      const binding = createLiveAnchorEditBinding(ids);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [history.featureId], keepEdited);
      return applied(root, done, [`anchorEdit:${source}`]);
    }
    case 'reparentExisting': {
      const features = existingFeaturesAt(root, y(op.year));
      const target = pick(features, op.a);
      if (target === undefined) return undefined;
      const targets = [target];
      if (op.c % 3 === 0) {
        const second = pick(features.filter((f) => f.id !== target.id), op.b);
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
          vertexStore: verticesAt(root, y(op.year)),
          reservedIds: collectRawIds(root),
        },
      );
      if (built.status !== 'proposal') return undefined;
      const planned = toAffiliationEditProposal(built.proposal, y(op.year));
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
      const features = existingFeaturesAt(root, y(op.year));
      const chosen = features.filter((_, i) => (i + op.a) % 2 === 0).map((f) => f.id);
      if (chosen.length < 2) return undefined;
      // 画面（useBulkKindLabelCommands）も同じ直呼びで、createLive*Binding は通らない。
      const built = createBulkKindLabelCommandForRoot(root, chosen, `種別${String(step)}`, y(op.year));
      // 複数の地物が実際に変わった手だけを数える。
      return built === null || built.changedIds.length < 2
        ? undefined
        : { state: built.command.execute(root).state, branches: [], asked: 0 };
    }
    case 'aggMove': {
      const features = existingFeaturesAt(root, y(op.year));
      const agg = pick(features.filter((f) => f.kind === FEATURE_KIND.Aggregate), op.a);
      if (agg === undefined) return undefined;
      const family = selfAndDescendants(features, agg.id);
      const cited = new Set(
        leavesAt(root, op.year)
          .filter((l) => family.has(l.id))
          .flatMap((l) => referencedVertexIds(l)),
      );
      const store = verticesAt(root, y(op.year));
      const d = op.c % 2 === 0 ? 0.5 : -0.5;
      const moved = [...store.byId.values()]
        .filter((v) => cited.has(v.id))
        .map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon + d, v.coordinate.lat)));
      if (moved.length === 0) return undefined;
      const planned = createEditProposal(agg.id, y(op.year), { feature: agg, vertices: moved });
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [agg.id], keepEdited);
      return applied(root, done, []);
    }
    case 'snapShare': {
      const leaves = leavesAt(root, op.year);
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
      const body = snapTo === undefined ? undefined : verticesAt(root, y(op.year)).byId.get(snapTo);
      if (snapTo === undefined || body === undefined) return undefined;
      const planned = createEditProposal(target.id, y(op.year), {
        feature: target,
        vertices: [createVertex(dragged, body.coordinate)],
        sharePair: { dragged, target: snapTo },
      });
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
      return applied(root, done, []);
    }
    case 'addInside': {
      const host = pick(leavesAt(root, op.year), op.a);
      if (host === undefined) return undefined;
      const box = boxOf(host, root, op.year);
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
      const planned = createEditProposal(featureId, y(op.year), {
        feature,
        vertices,
        sharedCandidateIds: new Map(),
      });
      const binding = createLiveAddBinding(ids);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [featureId], keepEdited);
      return applied(root, done, [inside ? 'addInside:inside' : 'addInside:outside']);
    }
    case 'vanish': {
      const target = pick(leavesAt(root, op.year), op.a);
      if (target === undefined) return undefined;
      const planned = createEditProposal(target.id, y(op.year), snapshotForDeletedFeature(target.id));
      const binding = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.RingDelete, true);
      const done = settle(binding.startProcess(planned), applyToEnd(binding, planned), [target.id], keepEdited);
      return applied(root, done, []);
    }
  }
}

// 分岐・mixed の種類ごとの確定回数の下限（expect は「下限より大きい」）。
// FC_SEED_OFFSET +0〜+5 の実測の最少（記録 queue270.md）の半分ほどに置く。
// group は確定 0 回の offset があるため入れない（上の mixedAttempts の注記）。
const BRANCH_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ['setEnd:null', 1],
  ['setEnd:year', 25],
  ['setEnd:withChildren', 10],
  ['setEnd:withoutChildren', 15],
  ['endHere:withChildren', 15],
  ['endHere:withoutChildren', 12],
  ['reparentExisting:single', 25],
  ['reparentExisting:multi', 10],
  ['anchorEdit:older', 14],
  ['anchorEdit:newer', 14],
  ['addInside:inside', 20],
  ['addInside:outside', 25],
  ['mixed:add', 9],
  ['mixed:rename', 6],
  ['mixed:move', 9],
  ['mixed:insert', 9],
  ['mixed:deleteVertex', 0],
  ['mixed:hole', 6],
  ['mixed:deleteHole', 0],
  ['mixed:extend', 7],
  ['mixed:detach', 4],
  ['mixed:deleteFeature', 6],
  ['mixed:split', 9],
  ['mixed:drill', 6],
  ['mixed:merge', 7],
  ['mixed:overlap', 7],
  ['mixed:recolor', 8],
];
// 重なりの確認が出て settle で解いて確定した回数の下限。実測の最少は 183 回。
const ASKED_FLOOR = 90;
// 例外の上限。FC_SEED_OFFSET +0〜+5 の実測は 0 回だったので、1 回でも出たら落とす。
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

  it('存続期間・錨編集・所属変更・一括変更などを混ぜた列で、見た範囲では 6 つが出ない', () => {
    const committed = new Map<string, number>();
    const branches = new Map<string, number>();
    const exceptions = new Map<string, number>();
    const mixedAttempts = new Map<string, number>();
    let askedTotal = 0;
    let askedCommits = 0;
    const bump = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 10, maxLength: 18 }), (ops) => {
        let root = world();
        expect(sixKinds(root)).toEqual([]);
        ops.forEach((op, step) => {
          if (op.kind === 'mixed') bump(mixedAttempts, op.mixedKind);
          let done: Applied | undefined;
          try {
            done = applyOp(root, op, step);
          } catch {
            // 例外は数えて下で上限を置く。画面の束ねが断りに変える形も、入力の組み立てや
            // settle の呼び出しの誤りも、ここでは区別できないため、黙って捨てない。
            bump(exceptions, op.kind);
            return;
          }
          if (done === undefined) return;
          if (JSON.stringify(serialize(done.state)) === JSON.stringify(serialize(root))) return;
          bump(committed, op.kind);
          for (const branch of done.branches) bump(branches, branch);
          if (done.asked > 0) {
            askedCommits += 1;
            askedTotal += done.asked;
          }
          root = done.state;
          expect(sixKinds(root), op.kind).toEqual([]);
        });
        // 保存して開き直した記録でも 6 つが無い（開くときの検査そのもの）。
        const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
        if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`開けない: ${JSON.stringify(parsed)}`);
        expect(sixKinds(manifestToProject(parsed.manifest))).toEqual([]);
      }),
      { seed: fcSeed(270001), numRuns: 150 },
    );
    console.log(
      'q270 committed',
      JSON.stringify(Object.fromEntries([...committed].sort())),
      'branches',
      JSON.stringify(Object.fromEntries([...branches].sort())),
      'asked',
      JSON.stringify({ commits: askedCommits, total: askedTotal }),
      'exceptions',
      JSON.stringify(Object.fromEntries([...exceptions].sort())),
      'mixedAttempts',
      JSON.stringify(Object.fromEntries([...mixedAttempts].sort())),
    );
    // 空回りで通らないよう、操作ごとに確定した回数の下限を置く。
    for (const kind of GAP_OPS) expect(committed.get(kind) ?? 0, kind).toBeGreaterThan(20);
    expect(committed.get('mixed') ?? 0).toBeGreaterThan(150);
    // 操作内の分岐・mixed の種類ごと・重なり解決が実際に走った回数の下限。
    // 下限は FC_SEED_OFFSET +0〜+5 の実測の最少より低く置く（記録 queue270.md）。
    for (const [branch, floor] of BRANCH_FLOORS) {
      expect(branches.get(branch) ?? 0, branch).toBeGreaterThan(floor);
    }
    expect(askedCommits, 'settle で重なりを解いて確定した回数').toBeGreaterThan(ASKED_FLOOR);
    // mixed の各種類は引かれた回数にも下限を置く。group は確定が 0 回の offset がある
    // （親の無い面が 2 つ要るため。この材料では前提がそろいにくい）ので、確定の下限は
    // 置かず、引かれた回数だけを見る。allKinds 全種が記録を変えることは edit-roundtrip が見る。
    for (const kind of allKinds) expect(mixedAttempts.get(kind) ?? 0, `mixedAttempts:${kind}`).toBeGreaterThan(5);
    // 例外が増えたら落ちる。実測は FC_SEED_OFFSET +0〜+5 で記録 queue270.md に残す。
    const exceptionTotal = [...exceptions.values()].reduce((sum, n) => sum + n, 0);
    expect(exceptionTotal, `exceptions ${JSON.stringify(Object.fromEntries([...exceptions].sort()))}`).toBeLessThanOrEqual(
      EXCEPTION_CAP,
    );
  }, 120_000);
});

