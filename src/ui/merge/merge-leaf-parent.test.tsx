// 合体（結合）の結果地物の上位領域に末端地物を選んだとき（B249。所有者の答え 2026-12-10）と、後の年に末端地物へ戻る
// 上位領域の下に置いたとき（B250。進め役の決定 2026-12-10）。どちらも所属変更フローと同じく、置き場を集約地物と直轄領に
// する（確定の年からずっと。後の年に末端地物へ戻る記録も）。候補に点情報・直轄領は出さない。
//
// 確定は画面と同じ道（その年の地物 `featuresAt` から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を
// 通し、読み込みの検査（`checkConsistency`）と保存の前の検査（`checkBeforeSave`）が何も言わないこと、取り消し・やり直し、
// 保存 → 開き直しまで確かめる。
//
//   npx vitest run src/ui/merge/merge-leaf-parent.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createPointFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  allowedMergeParentCandidates,
  buildMergeProposal,
  MERGE_STATUS,
  toMergeEditProposal,
  type MergeIdPorts,
  type MergeLaterAnchors,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { MSG_MERGE_COMMAND_LABEL } from '../../domain/merge/messages';
import { AffiliationDirectDomainError } from '../../domain/affiliation/direct-domain-refusal';
import {
  MSG_AFFILIATION_DIRECT_DOMAIN,
  MSG_AFFILIATION_PARENT_KIND,
  msgAffiliationLaterDirectDomain,
} from '../../domain/affiliation/messages';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { createCoordinate } from '../../domain/coordinate';
import { createLiveAffiliationBinding, createLiveMergeBinding, rejectionOfThrow, type DomainRoot } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/** 錨の並び `[始まり, 終わり（null は次の錨の手前まで）, 地物, 頂点]`。 */
type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === null ? null : Y(end)),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', geo: createGeoParams(40000, 0.0034), gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function at(root: DomainProject, year: number, id: string): Feature | undefined {
  return featuresAt(root, Y(year)).find((f) => String(f.id) === id);
}

function kindAt(root: DomainProject, year: number, id: string): string | undefined {
  return at(root, year, id)?.kind;
}

function parentAt(root: DomainProject, year: number, id: string): string | undefined {
  const p = at(root, year, id)?.parentId;
  return p === undefined ? undefined : String(p);
}

function childIdsAt(root: DomainProject, year: number, id: string): string[] {
  const f = at(root, year, id);
  return f?.kind === 'aggregate' ? f.childIds.map(String).sort() : [];
}

/** その年に `parentId` の下に居る直轄領の id。 */
function directDomainsAt(root: DomainProject, year: number, parentId: string): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === parentId)
    .map((f) => String(f.id))
    .sort();
}

/** どの年にも居る直轄領の id（全部の錨から）。 */
function allDirectDomainIds(root: DomainProject): string[] {
  const out = new Set<string>();
  for (const h of root.histories) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) out.add(String(f.id));
  }
  return [...out].sort();
}

function inconsistenciesOf(root: DomainProject): unknown[] {
  return checkConsistency(root, calendar).inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
}

function idPorts(): MergeIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

/** `year` 年に `targetIds` を結合して `parentId` の下に置く提案が断られたときの、種別と文。 */
function proposalRefusal(root: DomainProject, year: number, targetIds: readonly string[], parentId: string): [string, string] | null {
  const merge = buildMergeProposal({
    features: featuresAt(root, Y(year)),
    vertices: verticesAt(root, Y(year)),
    targetIds: targetIds.map(fid),
    parentDecision: parentExisting(fid(parentId)),
    propertyDecision: { kind: PROPERTY_DECISION.Inherit, sourceId: fid(targetIds[0]!) },
    ids: idPorts(),
  });
  return merge.status === MERGE_STATUS.Rejected ? [merge.kind, merge.message] : null;
}

/** `year` 年に `targetIds` を結合し、結果地物を `decision` に置いて束ねへ渡した結果。 */
function runMerge(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  decision: ParentDecision,
  laterAnchors?: MergeLaterAnchors,
): ProcessResult<DomainRoot> {
  const ids = idPorts();
  const merge = buildMergeProposal({
    features: featuresAt(root, Y(year)),
    vertices: verticesAt(root, Y(year)),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('結果', 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
    },
    ids,
    ...(laterAnchors === undefined ? {} : { laterAnchors }),
  });
  if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(merge)}`);
  return createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toMergeEditProposal(merge.proposal, Y(year)),
  );
}

function commitMerge(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  decision: ParentDecision,
  laterAnchors?: MergeLaterAnchors,
) {
  const result = runMerge(root, year, targetIds, decision, laterAnchors);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result)}`);
  return result;
}

/** 所属変更（画面と同じ束ね）で `targetIds` を `parentId` の下へ移す。 */
function reparentAt(root: DomainProject, year: number, targetIds: readonly string[], parentId: string): DomainProject {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), targetIds.map(fid), parentExisting(fid(parentId)), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  let n = 0;
  const result = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`av-${String((n += 1))}`),
    nextRingId: () => asRingId(`ar-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(built.proposal, t));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(result)}`);
  return result.state;
}

/** 保存 → 開き直し。 */
function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 確定のあと、読み込みの検査・保存の前の検査が何も言わず、取り消し・やり直し・開き直しで戻ることを確かめる。 */
function expectSound(before: DomainProject, result: ProcessResult<DomainRoot>): DomainProject {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(String(result.status));
  const after = result.state;
  expect(inconsistenciesOf(after)).toEqual([]);
  expect(checkBeforeSave(after, calendar)).toEqual([]);
  const undone = result.command.undo(after).state;
  expect(undone).toEqual(before);
  expect(result.command.redo(undone).state).toEqual(after);
  const reopened = reopen(after);
  expect(projectsEqual(reopened, after)).toBe(true);
  expect(inconsistenciesOf(reopened)).toEqual([]);
  return after;
}

// 最上位の面情報 A・B（並んだ 10×10）と、離れた所の P（20×20）、点情報 T。
const a = leafTile('A', 0, 0, 10, 10);
const b = leafTile('B', 10, 0, 10, 10);
const p = leafTile('P', 40, 0, 20, 20);
const tVertex = createVertex(asVertexId('v-T'), createCoordinate(45, 5));

function base(): DomainProject {
  const point = createPointFeature(fid('T'), createBasicAttributes('T', 0, 1), p.feature.color, tVertex.id);
  return project([
    hist('A', [[0, null, [a.feature], a.vertices]]),
    hist('B', [[0, null, [b.feature], b.vertices]]),
    hist('P', [[0, null, [p.feature], p.vertices]]),
    hist('T', [[0, null, [point], [tVertex]]]),
  ]);
}

describe('B249: 合体の結果地物の上位領域に末端地物を選ぶと、所属変更と同じく集約地物と直轄領になる', () => {
  it('3000 年に A と B を合体して P の下に置く → P は 3000 年から集約地物（結果地物と直轄領）、前の年は末端地物のまま', () => {
    const before = base();
    expect(inconsistenciesOf(before)).toEqual([]);
    const result = commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P')));
    const after = expectSound(before, result);
    expect(kindAt(after, 3000, 'P')).toBe('aggregate');
    expect(parentAt(after, 3000, 'RES1')).toBe('P');
    const dd = directDomainsAt(after, 3000, 'P');
    expect(dd).toHaveLength(1);
    expect(childIdsAt(after, 3000, 'P')).toEqual(['RES1', dd[0]!].sort());
    expect(allDirectDomainIds(after)).toEqual(dd);
    expect(kindAt(after, 2999, 'P')).toBe('leaf');
    expect(kindAt(after, 5000, 'P')).toBe('aggregate');
  });

  it('候補に点情報・直轄領が出ない（末端地物の P は出る）', () => {
    // 1000 年に X を P の下へ所属変更して P の直轄領を作り、3000 年に A と B を合体する。
    const x = leafTile('X', 45, 5, 5, 5);
    const root0 = project([...base().histories, hist('X', [[0, null, [x.feature], x.vertices]])]);
    const root = reparentAt(root0, 1000, ['X'], 'P');
    const ddIds = directDomainsAt(root, 3000, 'P');
    expect(ddIds).toHaveLength(1);
    const ids = allowedMergeParentCandidates(featuresAt(root, Y(3000)), [fid('A'), fid('B')]).map((c) => String(c.featureId));
    expect(ids).not.toContain('T');
    expect(ids).not.toContain(ddIds[0]);
    expect(ids).toContain('P');
    expect(ids).toContain('X');
    // ダイアログを通らずに渡しても、提案の段で所属変更と同じ文で断る。
    expect(proposalRefusal(root, 3000, ['A', 'B'], 'T')).toEqual(['parent', MSG_AFFILIATION_PARENT_KIND]);
    expect(proposalRefusal(root, 3000, ['A', 'B'], ddIds[0]!)).toEqual(['parent', MSG_AFFILIATION_DIRECT_DOMAIN]);
  });

  it('置き場から直轄領を作れずに断るときは、「結合を確定しませんでした」と言う（所属変更の文の操作の名前だけを変える）', () => {
    const refusal = rejectionOfThrow(new AffiliationDirectDomainError(fid('P'), 'P', Y(3000), 'add-up', undefined, MSG_MERGE_COMMAND_LABEL));
    expect(refusal.message).toBe(msgAffiliationLaterDirectDomain('3000年', 'P', MSG_MERGE_COMMAND_LABEL));
    expect(refusal.message).toContain('結合を確定しませんでした');
  });
});

describe('B250: 合体の結果地物を、後の年に末端地物へ戻る上位領域の下に置くと、その年からも集約地物と直轄領のまま続く', () => {
  it('A を 3000 年で終わらせ、1000 年に A を B の下へ移し、1500 年に C と D を合体して B の下に置く', () => {
    const tiles = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => leafTile(id, i * 10, 0, 10, 10));
    const root0 = project(
      tiles.map((tile) => hist(String(tile.feature.id), [[0, String(tile.feature.id) === 'A' ? 3000 : null, [tile.feature], tile.vertices]])),
    );
    const root = reparentAt(root0, 1000, ['A'], 'B');
    expect(kindAt(root, 2000, 'B')).toBe('aggregate');
    expect(kindAt(root, 3000, 'B')).toBe('leaf');
    expect(inconsistenciesOf(root)).toEqual([]);
    const ddBefore = allDirectDomainIds(root);
    expect(ddBefore).toHaveLength(1);

    const result = commitMerge(root, 1500, ['C', 'D'], parentExisting(fid('B')));
    const after = expectSound(root, result);
    expect(parentAt(after, 3000, 'RES1')).toBe('B');
    expect(kindAt(after, 3000, 'B')).toBe('aggregate');
    // 直轄領は 1 つのまま（所属変更で作ったものを使い回す）。
    expect(allDirectDomainIds(after)).toEqual(ddBefore);
    expect(childIdsAt(after, 3000, 'B')).toEqual(['RES1', ddBefore[0]!].sort());
    expect(childIdsAt(after, 2000, 'B')).toEqual(['A', 'RES1', ddBefore[0]!].sort());
  });
});
