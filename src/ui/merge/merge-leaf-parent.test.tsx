// 合体（結合）の結果地物の上位領域に末端地物を選んだとき（B249。所有者の答え 2026-12-10）と、後の年に末端地物へ戻る
// 上位領域の下に置いたとき（B250。進め役の決定 2026-12-10）。どちらも所属変更フローと同じく、置き場を集約地物と直轄領に
// する（確定の年からずっと。後の年に末端地物へ戻る記録も）。候補に点情報・直轄領は出さない。
//
// 確定は画面と同じ道（その年の地物 `featuresAt` から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を
// 通し、読み込みの検査（`checkConsistency`）と保存の前の検査（`checkBeforeSave`）が何も言わないこと、取り消し・やり直し、
// 保存 → 開き直しまで確かめる。
//
//   npx vitest run src/ui/merge/merge-leaf-parent.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { createAnchorEntry } from '../../domain/anchor-series';
import { CREATE_TERMINAL, parentCreateWithTerminal, parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createLeafFeature, createPointFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import {
  allowedMergeParentCandidates,
  propertyInherit,
  MERGE_STATUS,
  toMergeEditProposal,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { MSG_MERGE_OPERATION_NAME } from '../../domain/merge/messages';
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
import { createLiveAffiliationBinding, createLiveMergeBinding } from '../consistency-binding';
import { rejectionOfThrow } from '../rejection-of-throw';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { REPARENT_STRINGS } from '../reparent/strings';

import { mergeDirectDomainPreview } from './merge-direct-domain-notice';
import { useMergeTool } from './useMergeTool';
import { directDomainPreviewLine } from '../reparent/DirectDomainNameField';
import { defaultDirectDomainName } from '../../domain/promotion/direct-domain';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';
import { recordedSliceAt } from '../../domain/hierarchy/existence';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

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
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function at(root: DomainProject, year: number, id: string): Feature | undefined {
  return featuresAt(root, Y(year)).find((f) => String(f.id) === id);
}

function kindAt(root: DomainProject, year: number, id: string): string | undefined {
  return at(root, year, id)?.kind;
}

// その年の実効の上位領域を取得する（上位領域がその年に存在しなければ最上位。B191。記録の所属は書き
// 換えない）。
function parentAt(root: DomainProject, year: number, id: string): string | undefined {
  const f = at(root, year, id);
  const p = f === undefined ? undefined : effectiveParentId(f, { has: (x) => at(root, year, String(x)) !== undefined });
  return p === undefined ? undefined : String(p);
}

/** その年の記録に書かれた所属（読む側の読み替えをしない）。 */
function rawParentAt(root: DomainProject, year: number, id: string): string | undefined {
  const p = at(root, year, id)?.parentId;
  return p === undefined ? undefined : String(p);
}

function childIdsAt(root: DomainProject, year: number, id: string): string[] {
  if (at(root, year, id)?.kind !== 'aggregate') return [];
  return childIdsIn(recordedSliceAt(root.histories, Y(year), calendar).features, fid(id)).map(String).sort();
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
  return checkConsistency(root, calendar)
    .inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
}

function idPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

/** `year` 年に `targetIds` を結合して `parentId` の下に置く提案が断られたときの、種別と文。 */
function proposalRefusal(root: DomainProject, year: number, targetIds: readonly string[], parentId: string): [string, string] | null {
  const merge = mergeOnScreen(root, Y(year), {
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
  directDomainNameOverride?: string,
): ProcessResult<DomainRoot> {
  const ids = idPorts();
  const merge = mergeOnScreen(root, Y(year), {
    features: featuresAt(root, Y(year)),
    vertices: verticesAt(root, Y(year)),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('結果', 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
    },
    ids,
    ...(directDomainNameOverride === undefined ? {} : { directDomainNameOverride }),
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
  directDomainNameOverride?: string,
) {
  const result = runMerge(root, year, targetIds, decision, directDomainNameOverride);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result)}`);
  return result;
}

/** 所属変更（画面と同じ束ね）で `targetIds` を `parentId` の下へ移す。 */
function reparentAt(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  parentId: string,
  directDomainNameOverride?: string,
): DomainProject {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), targetIds.map(fid), parentExisting(fid(parentId)), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
    ...(directDomainNameOverride === undefined ? {} : { directDomainNameOverride }),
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

/** 確定のあと、読み込みの検査・保存の前の検査で問題が出ず、取り消し・やり直し・開き直しで戻ることを確かめる。 */
function expectSound(
  before: DomainProject,
  result: ProcessResult<DomainRoot>,
): DomainProject {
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
const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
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
    const refusal = rejectionOfThrow(new AffiliationDirectDomainError(fid('P'), 'P', Y(3000), 'add-up', undefined, MSG_MERGE_OPERATION_NAME));
    expect(refusal.message).toBe(msgAffiliationLaterDirectDomain('3000年', 'P', MSG_MERGE_OPERATION_NAME));
    expect(refusal.message).toContain('結合を確定しませんでした');
  });
});

describe('B250: 合体の結果地物を、後の年に末端地物へ戻る上位領域の下に置くと、その年からも集約地物と直轄領のまま続く', () => {
  it('A を 3000 年で終わらせ、1000 年に A を B の下へ移し、1500 年に C と D を合体して B の下に置く', () => {
    const tiles = ['A', 'B', 'C', 'D', 'E', 'F'].reduce<ReturnType<typeof leafTile>[]>((done, id, i) => [...done, leafTile(id, i * 10, 0, 10, 10, undefined, done)], []);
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

// --- 形 4〜8: 所属変更を正解にして比べる ---------------------------------------------------------------
//
// 同じ下地で、結合する地物の和と同じ形の 1 つの面（AB）を所属変更で P の下へ移した結果を正解にする。比べるのは、
// 見る年ごとの P の種類・結果地物（所属変更では AB）の上位領域・P の直轄領の数と形（頂点の座標）。

/** その年の P の直轄領の形（頂点の座標を並べた鍵）。 */
function directDomainShapesAt(root: DomainProject, year: number, parentId: string): string[] {
  const store = verticesAt(root, Y(year));
  return featuresAt(root, Y(year))
    .filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === parentId)
    .map((f) =>
      f.kind === 'leaf'
        ? f.shape.rings
            .flatMap((r) => r.vertexIds.map((v) => store.byId.get(v)?.coordinate))
            .map((c) => (c === undefined ? '?' : `${String(c.lon)},${String(c.lat)}`))
            .sort()
            .join(' ')
        : '',
    )
    .sort();
}

/** その年の P の直轄領の名前。 */
function directDomainNamesAt(root: DomainProject, year: number, parentId: string): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === parentId)
    .map((f) => f.attributes.name)
    .sort();
}

/** その年の P の直轄領の属性と色（名前のほかも、所属変更と同じ型から取るか）。 */
function directDomainLooksAt(root: DomainProject, year: number, parentId: string): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === parentId)
    .map((f) => JSON.stringify([f.attributes, f.color]))
    .sort();
}

/** 見る年ごとの [年, P の種類, 置いた地物の上位領域, P の直轄領の形, P の直轄領の属性と色]。 */
function summary(root: DomainProject, years: readonly number[], parentId: string, placedId: string): unknown[] {
  return years.map((year) => [
    year,
    kindAt(root, year, parentId),
    parentAt(root, year, placedId),
    directDomainShapesAt(root, year, parentId),
    directDomainLooksAt(root, year, parentId),
  ]);
}

/** `histories` の A・B を、和と同じ形の 1 つの面 AB に置き換えた下地（所属変更の正解用）。 */
function withUnion(histories: readonly FeatureHistory[], union: ReturnType<typeof leafTile>, from: number): DomainProject {
  return project([
    ...histories.filter((h) => !['A', 'B'].includes(String(h.featureId))),
    hist('AB', [[from, null, [union.feature], union.vertices]]),
  ]);
}

const ab = leafTile('AB', 0, 0, 20, 10);
const years = [2999, 3000, 3200, 3400, 3500, 3600, 4000];

function placeAndCompare(pHistory: FeatureHistory, others: readonly FeatureHistory[] = []): DomainProject {
  const ah = hist('A', [[0, null, [a.feature], a.vertices]]);
  const bh = hist('B', [[0, null, [b.feature], b.vertices]]);
  const before = project([ah, bh, pHistory, ...others]);
  expect(inconsistenciesOf(before)).toEqual([]);
  const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))));
  const oracle = reparentAt(withUnion(before.histories, ab, 0), 3000, ['AB'], 'P');
  expect(inconsistenciesOf(oracle)).toEqual([]);
  expect(summary(after, years, 'P', 'RES1')).toEqual(summary(oracle, years, 'P', 'AB'));
  return after;
}

describe('形 4: P に後の年の錨がある', () => {
  it('3500 年に名前だけ変わる', () => {
    const after = placeAndCompare(hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [{ ...p.feature, attributes: { ...p.feature.attributes, name: '後の P' } }], p.vertices]]));
    expect(kindAt(after, 3600, 'P')).toBe('aggregate');
    expect(at(after, 3600, 'P')?.attributes.name).toBe('後の P');
    // 直轄領の名前を空欄で確定すると、所属変更と同じく、P のより新しい年の改名に追従する（B303。所有者の答え
    // 2026-12-11）。
    expect(directDomainNamesAt(after, 3600, 'P')).toEqual([defaultDirectDomainName('後の P')]);
    expect(directDomainNamesAt(after, 3200, 'P')).toEqual([defaultDirectDomainName(at(after, 2999, 'P')!.attributes.name)]);
  });

  it('3500 年に色だけ変わる（新しく作る直轄領の色は、所属変更と同じく区間ごとのその年の P の色。B303）', () => {
    const recolored = { ...p.feature, color: createColorInfo(false, '#aa0000', '#00aa00', '#0000aa') };
    const after = placeAndCompare(hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [recolored], p.vertices]]));
    expect(at(after, 3600, 'P')?.color).toEqual(recolored.color);
    expect(featuresAt(after, Y(3600)).find((f) => isDirectDomainLeaf(f) && String(f.parentId) === 'P')?.color).toEqual(recolored.color);
    expect(featuresAt(after, Y(3200)).find((f) => isDirectDomainLeaf(f) && String(f.parentId) === 'P')?.color).toEqual(p.feature.color);
  });

  it('3500 年に形が変わる（同じ頂点で広がる）', () => {
    const wide = leafTile('P', 40, 0, 30, 20);
    const after = placeAndCompare(hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [wide.feature], wide.vertices]]));
    expect(kindAt(after, 3600, 'P')).toBe('aggregate');
  });

  it('3600 年で終わる（結果地物はその年から最上位）', () => {
    const after = placeAndCompare(hist('P', [[0, 3600, [p.feature], p.vertices]]));
    expect(kindAt(after, 3500, 'P')).toBe('aggregate');
    expect(parentAt(after, 3600, 'RES1')).toBeUndefined();
    // 上位領域が存在しない年も、記録はその上位領域を指したまま（所属を外す歴史の錨を書かない。B191-3）。
    expect(rawParentAt(after, 3600, 'RES1')).toBe('P');
  });

  it('3300 年で途切れ、3500 年に時間的飛び地で戻る', () => {
    const after = placeAndCompare(hist('P', [[0, 3300, [p.feature], p.vertices], [3500, null, [p.feature], p.vertices]]));
    expect(parentAt(after, 3400, 'RES1')).toBeUndefined();
    expect(rawParentAt(after, 3400, 'RES1')).toBe('P');
    expect(parentAt(after, 3500, 'RES1')).toBe('P');
    expect(kindAt(after, 3500, 'P')).toBe('aggregate');
  });
});

describe('形 5: P が既に別の上位領域 Q の下位領域（入れ子になる）', () => {
  it('Q（P と S）の下の P に置く → P が Q の下の集約地物になる', () => {
    const pq = leafTile('P', 40, 0, 20, 20, 'Q');
    const sq = leafTile('S', 60, 0, 10, 20, 'Q', [pq]);
    const after = placeAndCompare(hist('P', [[0, null, [pq.feature], pq.vertices]]), [
      hist('Q', [[0, null, [aggregate('Q')], []]]),
      hist('S', [[0, null, [sq.feature], sq.vertices]]),
    ]);
    expect(parentAt(after, 3000, 'P')).toBe('Q');
    expect(childIdsAt(after, 3000, 'Q')).toEqual(['P', 'S']);
    expect(childIdsAt(after, 2999, 'Q')).toEqual(['P', 'S']);
  });
});

describe('新しく作る上位領域を、末端地物 P の下に置く（ダイアログには無い決定。確定の口は受ける）', () => {
  it('結果地物 → 新しい上位領域 N → P。P が集約地物（N と直轄領）になる', () => {
    const before = base();
    const decision = parentCreateWithTerminal({ name: 'N' }, { kind: CREATE_TERMINAL.ExistingTop, topId: fid('P') });
    const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], decision));
    // 提案は新しい上位領域 N を先に採番する（RES1）。結果地物は RES2。
    expect(parentAt(after, 3000, 'RES2')).toBe('RES1');
    expect(parentAt(after, 3000, 'RES1')).toBe('P');
    expect(kindAt(after, 3000, 'P')).toBe('aggregate');
    const dd = directDomainsAt(after, 3000, 'P');
    expect(dd).toHaveLength(1);
    expect(childIdsAt(after, 3000, 'P')).toEqual(['RES1', dd[0]!].sort());
  });
});

describe('形 8: 結合する地物が P の中にある・P と接する', () => {
  // 最上位の面情報は互いに重ならない（重なる入力は読み込みの検査が止める）ので、「P の中にある」は P の穴を埋める形で作る。
  // P（40〜60）に穴（45〜55）があり、A がその穴を埋める。A・B は P と頂点を共有する。

  /** P の外周 40〜60 と、`hole` の頂点を引く穴。 */
  function pWithHole(hole: ReturnType<typeof leafTile>['vertices']): { feature: Feature; vertices: Vertex[] } {
    const feature = createLeafFeature(
      fid('P'),
      p.feature.attributes,
      p.feature.color,
      createShape([
        createTerritoryRing(asRingId('r-P'), p.vertices.map((v) => v.id)),
        createHoleRing(asRingId('h-P'), hole.map((v) => v.id), asRingId('r-P')),
      ]),
    );
    return { feature, vertices: [...p.vertices, ...hole] };
  }

  it('A が P の穴を埋め、B が P の外で P と接する → 直轄領は穴のある P のまま、P は集約地物', () => {
    const aIn = leafTile('A', 45, 5, 10, 10);
    const pHole = pWithHole(aIn.vertices);
    // B は P の東の辺に接する（B の西の辺の両端は P の頂点 (60,0)・(60,20) を共有する）。
    const bOut = leafTile('B', 60, 0, 10, 20, undefined, [p]);
    const before = project([
      hist('A', [[0, null, [aIn.feature], aIn.vertices]]),
      hist('B', [[0, null, [bOut.feature], [...bOut.vertices]]]),
      hist('P', [[0, null, [pHole.feature], pHole.vertices]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const result = runMerge(before, 3000, ['A', 'B'], parentExisting(fid('P')));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    const after = expectSound(before, result);
    expect(kindAt(after, 3000, 'P')).toBe('aggregate');
    const dd = directDomainsAt(after, 3000, 'P');
    expect(dd).toHaveLength(1);
    expect(childIdsAt(after, 3000, 'P')).toEqual(['RES1', dd[0]!].sort());
    // 直轄領の形は穴のある P と同じ（結果地物は P と重ならないので、何も引かれない）。
    expect(directDomainShapesAt(after, 3000, 'P')).toEqual([
      [...pHole.vertices].map((v) => `${String(v.coordinate.lon)},${String(v.coordinate.lat)}`).sort().join(' '),
    ]);
  });

  it('A・B が P の穴をちょうど埋める → 結果地物は P の穴、直轄領は穴のある P', () => {
    const aIn = leafTile('A', 45, 5, 5, 10);
    const bIn = leafTile('B', 50, 5, 5, 10, undefined, [aIn]);
    // 穴の輪は A・B の外側の頂点を引く（(45,5)・(55,5)・(55,15)・(45,15) と、(50,5)・(50,15)）。
    const holeVertices = [aIn.vertices[0]!, bIn.vertices[0]!, bIn.vertices[1]!, bIn.vertices[2]!, bIn.vertices[3]!, aIn.vertices[3]!];
    const pHole = pWithHole(holeVertices);
    const before = project([
      hist('A', [[0, null, [aIn.feature], aIn.vertices]]),
      hist('B', [[0, null, [bIn.feature], bIn.vertices]]),
      hist('P', [[0, null, [pHole.feature], pHole.vertices]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))));
    expect(kindAt(after, 3000, 'P')).toBe('aggregate');
    expect(directDomainsAt(after, 3000, 'P')).toHaveLength(1);
    // 所属変更で同じ形の面（穴と同じ形の AB）を P の下へ移したときと同じ。
    const union = leafTile('AB', 45, 5, 10, 10);
    const oracleBase = project([
      hist('AB', [[0, null, [union.feature], union.vertices]]),
      hist('P', [[0, null, [pWithHole(union.vertices).feature], pWithHole(union.vertices).vertices]]),
    ]);
    expect(inconsistenciesOf(oracleBase)).toEqual([]);
    const oracle = reparentAt(oracleBase, 3000, ['AB'], 'P');
    expect(years.map((y) => [kindAt(after, y, 'P'), directDomainsAt(after, y, 'P').length])).toEqual(
      years.map((y) => [kindAt(oracle, y, 'P'), directDomainsAt(oracle, y, 'P').length]),
    );
  });
});

// 形 6・7 の下地: 国 N（州 n1・n2）、国 R（州 s1）、最上位の末端地物 K。
const n1 = leafTile('n1', 0, 0, 10, 10, 'N');
const n2 = leafTile('n2', 10, 0, 10, 10, 'N', [n1]);
const s1 = leafTile('s1', 20, 0, 10, 10, 'R', [n2]);
const k = leafTile('K', 40, 0, 20, 20);

describe('形 6: 混在の結合（集約地物と末端地物）で、置き場に末端地物を選ぶ', () => {
  it('国 N（州 n1・n2）と末端地物 A を合体して K の下に置く → 結果地物は集約地物、K は集約地物と直轄領', () => {
    const aLeaf = leafTile('A', 20, 0, 10, 10, undefined, [n2]);
    const before = project([
      hist('N', [[0, null, [aggregate('N')], []]]),
      hist('n1', [[0, null, [n1.feature], n1.vertices]]),
      hist('n2', [[0, null, [n2.feature], n2.vertices]]),
      hist('A', [[0, null, [aLeaf.feature], aLeaf.vertices]]),
      hist('K', [[0, null, [k.feature], k.vertices]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3000, ['N', 'A'], parentExisting(fid('K'))));
    expect(kindAt(after, 3000, 'RES1')).toBe('aggregate');
    expect(childIdsAt(after, 3000, 'RES1')).toEqual(['A', 'n1', 'n2']);
    expect(kindAt(after, 3000, 'K')).toBe('aggregate');
    const dd = directDomainsAt(after, 3000, 'K');
    expect(dd).toHaveLength(1);
    expect(childIdsAt(after, 3000, 'K')).toEqual(['RES1', dd[0]!].sort());
    // 所属変更で n1・n2・A を K の下へ移したときと、K の種類と直轄領の形が同じ。
    const oracle = reparentAt(before, 3000, ['n1', 'n2', 'A'], 'K');
    const shapeOf = (root: DomainProject) => years.map((y) => [kindAt(root, y, 'K'), directDomainShapesAt(root, y, 'K')]);
    expect(shapeOf(after)).toEqual(shapeOf(oracle));
  });
});

describe('形 6 の続き: 結果地物（集約地物）の下位領域が後の年に全部終わる', () => {
  it('n1・n2・A が 3400 年で終わる → 結果地物は 3400 年に終わり、K はその年から元の末端地物に戻る（所属変更と同じ）', () => {
    const ends = (tile: ReturnType<typeof leafTile>, id: string): FeatureHistory => hist(id, [[0, 3400, [tile.feature], tile.vertices]]);
    const aLeaf = leafTile('A', 20, 0, 10, 10, undefined, [n2]);
    const before = project([
      hist('N', [[0, 3400, [aggregate('N')], []]]),
      ends(n1, 'n1'),
      ends(n2, 'n2'),
      ends(aLeaf, 'A'),
      hist('K', [[0, null, [k.feature], k.vertices]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3000, ['N', 'A'], parentExisting(fid('K'))));
    expect(at(after, 3399, 'RES1')?.kind).toBe('aggregate');
    expect(at(after, 3400, 'RES1')).toBeUndefined();
    const oracle = reparentAt(before, 3000, ['n1', 'n2', 'A'], 'K');
    expect(inconsistenciesOf(oracle)).toEqual([]);
    const view = (root: DomainProject) =>
      years.map((y) => [y, kindAt(root, y, 'K'), directDomainShapesAt(root, y, 'K'), childIdsAt(root, y, 'K').filter((id) => id.startsWith('RES'))]);
    // 所属変更では K の下位領域が n1・n2・A、合体では結果地物なので、結果地物の id だけを見る。
    expect(view(after).map(([y, kind, dd]) => [y, kind, dd])).toEqual(view(oracle).map(([y, kind, dd]) => [y, kind, dd]));
    for (const y of [3400, 3600, 4000]) expect(childIdsAt(after, y, 'K')).toEqual([]);
    expect(kindAt(after, 3400, 'K')).toBe('leaf');
  });
});

describe('結果地物に終わりがある（B77。結合の主体が全部ある年までに終わる）', () => {
  it('A・B が 3400 年で終わる末端地物 → 結果地物は 3400 年に終わり、P はその年から元の末端地物に戻る（所属変更と同じ）', () => {
    const before = project([
      hist('A', [[0, 3400, [a.feature], a.vertices]]),
      hist('B', [[0, 3400, [b.feature], b.vertices]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))));
    expect(at(after, 3399, 'RES1')).toBeDefined();
    expect(at(after, 3400, 'RES1')).toBeUndefined();
    const oracle = reparentAt(
      project([...before.histories.filter((h) => !['A', 'B'].includes(String(h.featureId))), hist('AB', [[0, 3400, [ab.feature], ab.vertices]])]),
      3000,
      ['AB'],
      'P',
    );
    expect(inconsistenciesOf(oracle)).toEqual([]);
    expect(summary(after, years, 'P', 'RES1')).toEqual(summary(oracle, years, 'P', 'AB'));
    for (const y of [3400, 3600, 4000]) {
      expect(kindAt(after, y, 'P')).toBe('leaf');
      expect(directDomainsAt(after, y, 'P')).toEqual([]);
    }
  });

  it('A は 3400 年、B は 3600 年で終わる → 結果地物は遅いほうの 3600 年まで居て、P は 3600 年から末端地物に戻る', () => {
    const before = project([
      hist('A', [[0, 3400, [a.feature], a.vertices]]),
      hist('B', [[0, 3600, [b.feature], b.vertices]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
    ]);
    const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))));
    expect(kindAt(after, 3500, 'P')).toBe('aggregate');
    expect(parentAt(after, 3500, 'RES1')).toBe('P');
    expect(kindAt(after, 3600, 'P')).toBe('leaf');
    expect(directDomainsAt(after, 3600, 'P')).toEqual([]);
  });

  it('B250 の形で、結果地物が置き場の末端へ戻る年より前に終わる → 置き場は作り替えない', () => {
    const tiles = ['A', 'B', 'C', 'D'].reduce<ReturnType<typeof leafTile>[]>((done, id, i) => [...done, leafTile(id, i * 10, 0, 10, 10, undefined, done)], []);
    const root0 = project(
      tiles.map((tile) => {
        const id = String(tile.feature.id);
        return hist(id, [[0, id === 'A' ? 3000 : id === 'C' || id === 'D' ? 2500 : null, [tile.feature], tile.vertices]]);
      }),
    );
    const root = reparentAt(root0, 1000, ['A'], 'B');
    const ddBefore = allDirectDomainIds(root);
    const after = expectSound(root, commitMerge(root, 1500, ['C', 'D'], parentExisting(fid('B'))));
    expect(at(after, 2500, 'RES1')).toBeUndefined();
    expect(kindAt(after, 3000, 'B')).toBe('leaf');
    expect(allDirectDomainIds(after)).toEqual(ddBefore);
  });
});

describe('形 7: 結合で消える地物に後の年の錨があり（B218）、置き場に末端地物を選ぶ', () => {
  /**
   * 国 N（州 n1・n2）が 3500 年からの歴史の錨（名前を変えた）を持つ。`nEnd` を渡すと、N はその年に一度終わる（3500
   * 年まで時間的飛び地）。
   */
  function nWithLater(nEnd: number | null = null): DomainProject {
    const nAgg = aggregate('N');
    return project([
      hist('N', [[0, nEnd, [nAgg], []], [3500, null, [{ ...nAgg, attributes: { ...nAgg.attributes, name: '後の N' } }], []]]),
      hist('n1', [[0, null, [n1.feature], n1.vertices]]),
      hist('n2', [[0, null, [n2.feature], n2.vertices]]),
      hist('R', [[0, null, [aggregate('R')], []]]),
      hist('s1', [[0, null, [s1.feature], s1.vertices]]),
      hist('K', [[0, null, [k.feature], k.vertices]]),
    ]);
  }

  it('N は結合した年で終わる: 3500 年からも結果地物（n1・n2・s1）が K の下に居て、K は集約地物と直轄領', () => {
    const before = nWithLater();
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3200, ['N', 'R'], parentExisting(fid('K'))));
    expect(at(after, 3500, 'N')).toBeUndefined();
    expect(childIdsAt(after, 3500, 'RES1')).toEqual(['n1', 'n2', 's1']);
    for (const year of [3200, 3500, 4000]) {
      expect(kindAt(after, year, 'K')).toBe('aggregate');
      expect(parentAt(after, year, 'RES1')).toBe('K');
    }
    expect(directDomainsAt(after, 3500, 'K')).toEqual(directDomainsAt(after, 3200, 'K'));
    expect(kindAt(after, 3199, 'K')).toBe('leaf');
  });

  it('N が時間的飛び地の後に戻る: 3500 年から N が n1・n2 と一緒に戻り、結果地物は s1 だけで K の下に残る', () => {
    const before = nWithLater(3300);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3200, ['N', 'R'], parentExisting(fid('K'))));
    expect(at(after, 3400, 'N')).toBeUndefined();
    expect(at(after, 3500, 'N')?.attributes.name).toBe('後の N');
    expect(parentAt(after, 3500, 'n1')).toBe('N');
    expect(childIdsAt(after, 3500, 'RES1')).toEqual(['s1']);
    for (const year of [3200, 3500, 4000]) {
      expect(kindAt(after, year, 'K')).toBe('aggregate');
      expect(parentAt(after, year, 'RES1')).toBe('K');
    }
  });

  it('N も R も 3300 年に一度終わり 3500 年に戻る: 結果地物は 3300 年に終わり、K はその年から元の末端地物に戻る', () => {
    const base0 = nWithLater(3300);
    const rAgg = aggregate('R');
    const before = project([
      ...base0.histories.filter((h) => String(h.featureId) !== 'R'),
      hist('R', [[0, 3300, [rAgg], []], [3500, null, [{ ...rAgg, attributes: { ...rAgg.attributes, name: '後の R' } }], []]]),
    ]);
    expect(inconsistenciesOf(before)).toEqual([]);
    const after = expectSound(before, commitMerge(before, 3200, ['N', 'R'], parentExisting(fid('K'))));
    expect(at(after, 3299, 'RES1')?.kind).toBe('aggregate');
    expect(at(after, 3300, 'RES1')).toBeUndefined();
    expect(parentAt(after, 3500, 's1')).toBe('R');
    expect(kindAt(after, 3299, 'K')).toBe('aggregate');
    for (const year of [3300, 3500, 4000]) {
      expect(kindAt(after, year, 'K')).toBe('leaf');
      expect(directDomainsAt(after, year, 'K')).toEqual([]);
    }
  });
});

describe('予告と直轄領の名前: 合体のダイアログは、所属変更の板と同じ判定・同じ文・同じ欄で出す', () => {
  const previewOf = (root: DomainProject, year: number, targets: readonly string[], parentId: string) =>
    mergeDirectDomainPreview(root.histories, featuresAt(root, Y(year)), targets.map(fid), fid(parentId), Y(year), calendar);

  /** P は 1000〜2500 年に集約地物（直轄領 D「王領」だけ）、2500 年から形を持つ末端。A・B は最上位。 */
  function pWithOldDirectDomain(): DomainProject {
    const pAgg = aggregate('P');
    const d = leafTile('D', 40, 0, 20, 20, 'P');
    const dFeature = createLeafFeature(
      fid('D'),
      createBasicAttributes('王領', 0, 1),
      p.feature.color,
      createShape([createTerritoryRing(asRingId('r-D'), d.vertices.map((v) => v.id))]),
      { parentId: fid('P'), directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true },
    );
    return project([
      hist('A', [[0, null, [a.feature], a.vertices]]),
      hist('B', [[0, null, [b.feature], b.vertices]]),
      hist('P', [[1000, 2500, [pAgg], []], [2500, null, [p.feature], p.vertices]]),
      hist('D', [[1000, 2500, [dFeature], d.vertices]]),
    ]);
  }

  it('新しく直轄領を作る形: 既定の名前が確定後の直轄領の名前と同じで、予告の文は所属変更の板と同じ', () => {
    const before = base();
    const preview = previewOf(before, 3000, ['A', 'B'], 'P');
    expect(preview).toEqual({ ownerId: fid('P'), ownerName: 'leaf-P', defaultName: defaultDirectDomainName('leaf-P'), reused: false });
    expect(directDomainPreviewLine(preview!, '', 'この年')).toBe(REPARENT_STRINGS.previewDirectDomain('leaf-P', preview!.defaultName));
    const after = commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))).state;
    expect(at(after, 3000, directDomainsAt(after, 3000, 'P')[0]!)?.attributes.name).toBe(preview!.defaultName);
  });

  it('欄に入れた名前で直轄領ができ、所属変更で同じ名前を入れた結果と年ごとに一致する（取り消し・やり直し・開き直し）', () => {
    const before = base();
    const after = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P')), '  新王領  '));
    const oracle = reparentAt(withUnion(before.histories, ab, 0), 3000, ['AB'], 'P', '新王領');
    const names = (root: DomainProject) =>
      years.map((y) => [y, kindAt(root, y, 'P'), directDomainsAt(root, y, 'P').map((id) => at(root, y, id)?.attributes.name)]);
    expect(names(after)).toEqual(names(oracle));
    expect(names(after)[1]).toEqual([3000, 'aggregate', ['新王領']]);
    expect(at(reopen(after), 3000, directDomainsAt(after, 3000, 'P')[0]!)?.attributes.name).toBe('新王領');
  });

  it('P がほかの年に直轄領を持つ形: 使い回す直轄領の名前を既定にし、名前を入れるとその年からの改名になる（所属変更と同じ）', () => {
    const before = pWithOldDirectDomain();
    expect(inconsistenciesOf(before)).toEqual([]);
    const preview = previewOf(before, 3000, ['A', 'B'], 'P');
    expect(preview).toEqual({ ownerId: fid('P'), ownerName: 'leaf-P', defaultName: '王領', reused: true });
    expect(directDomainPreviewLine(preview!, '', 'この年')).toBe(REPARENT_STRINGS.previewDirectDomainReuse('leaf-P', '王領'));
    expect(directDomainPreviewLine(preview!, '新王領', 'この年')).toBe(REPARENT_STRINGS.previewDirectDomainReuseRename('leaf-P', '王領', '新王領', 'この年'));

    const plain = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P'))));
    expect(allDirectDomainIds(plain)).toEqual(['D']);
    expect(childIdsAt(plain, 3000, 'P')).toEqual(['D', 'RES1']);
    expect(at(plain, 3000, 'D')?.attributes.name).toBe('王領');

    const renamed = expectSound(before, commitMerge(before, 3000, ['A', 'B'], parentExisting(fid('P')), '新王領'));
    expect(allDirectDomainIds(renamed)).toEqual(['D']);
    expect(at(renamed, 3000, 'D')?.attributes.name).toBe('新王領');
    const nameAt = (project: DomainProject, year: number) =>
      recordedSliceAt(project.histories, Y(year), calendar).features.find(f => f.id === fid('D'))?.attributes.name;
    expect(nameAt(renamed, 2000)).toBe('王領');
    const oracle = reparentAt(withUnion(before.histories, ab, 0), 3000, ['AB'], 'P', '新王領');
    for (const y of [2000, 3000, 4000]) expect(nameAt(renamed, y)).toBe(nameAt(oracle, y));
  });

  it('画面の道（合体の道具の確定 confirmWith）でも、欄に入れた名前が確定まで届く', () => {
    const before = base();
    const at3000 = Y(3000);
    const ids = idPorts();
    const live = createLiveMergeBinding({ getRoot: () => before, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
    let committed: ProcessResult<DomainRoot> | undefined;
    const { result } = renderHook(() =>
      useMergeTool<DomainRoot>({
        resolveFeatures: () => featuresAt(before, at3000),
        resolveStore: () => verticesAt(before, at3000),
        anchorTime: () => at3000,
        ids,
        startProcess: live.startProcess,
        onCommitted: (r) => {
          committed = r;
        },
      }),
    );
    act(() => result.current.start());
    act(() => result.current.setTargets([fid('A'), fid('B')]));
    act(() =>
      result.current.confirmWith(parentExisting(fid('P')), propertyInherit(fid('A')), {
        directDomainNameOverride: '新王領',
      }),
    );
    if (committed?.status !== PROCESS_STATUS.Committed) throw new Error(String(committed?.status));
    const after = committed.state;
    expect(inconsistenciesOf(after)).toEqual([]);
    expect(directDomainsAt(after, 3000, 'P').map((id) => at(after, 3000, id)?.attributes.name)).toEqual(['新王領']);
  });

  it('置き場が確定の年に集約地物なら見込みは無く（欄も出ない）、B250 の形で名前を渡しても直轄領の名前を変えない', () => {
    const tiles = ['A', 'B', 'C', 'D'].reduce<ReturnType<typeof leafTile>[]>((done, id, i) => [...done, leafTile(id, i * 10, 0, 10, 10, undefined, done)], []);
    const root0 = project(tiles.map((tile) => hist(String(tile.feature.id), [[0, String(tile.feature.id) === 'A' ? 3000 : null, [tile.feature], tile.vertices]])));
    const root = reparentAt(root0, 1000, ['A'], 'B');
    expect(previewOf(root, 1500, ['C', 'D'], 'B')).toBeNull();
    const [dd] = allDirectDomainIds(root);
    const nameBefore = at(root, 2000, dd!)?.attributes.name;
    const after = expectSound(root, commitMerge(root, 1500, ['C', 'D'], parentExisting(fid('B')), '別の名前'));
    expect(kindAt(after, 3000, 'B')).toBe('aggregate');
    for (const y of [2000, 3000, 4000]) expect(at(after, y, dd!)?.attributes.name).toBe(nameBefore);
  });
});

describe('B359: 確定の年より古い年から下位領域の記録を持つ末端地物を置き場にしても、古い年の記録は変わらない', () => {
  // どちらの記録でも、データ整合性チェックが食い違いを報告する。読み込みで「そのまま残す」を選んだファイルにだけ
  // 含まれる。
  const x = leafTile('X', 45, 5, 5, 5, 'P');
  const y = leafTile('Y', 80, 0, 5, 5, 'G');
  /** 確定の年より古い年に効く、地物ごとの記録（始まり・種類・所属・頂点の番号）。 */
  const recordsBefore = (root: DomainProject, year: number) =>
    Object.fromEntries(
      root.histories.map((h) => [
        String(h.featureId),
        h.series.entries
          .filter((e) => e.start.year < year)
          .map((e) => [
            e.start.year,
            e.anchor.snapshot.features.map((f) => [f.kind, f.parentId, f.kind === 'leaf' ? f.shape.rings.map((r) => r.vertexIds) : null]),
          ]),
      ]).filter(([, records]) => (records as unknown[]).length > 0),
    );
  const worlds = {
    '州が置き場を指す記録': () =>
      project([...base().histories, hist('X', [[500, null, [x.feature], x.vertices]])]),
    '存在しない年の国の記録だけが置き場を指す記録': () =>
      project([
        ...base().histories,
        hist('G', [[500, 4000, [aggregate('G', 'P')], []], [4000, null, [aggregate('G')], []]]),
        hist('Y', [[4000, null, [y.feature], y.vertices]]),
      ]),
  };
  const operations = {
    合体: (root: DomainProject) => commitMerge(root, 3000, ['A', 'B'], parentExisting(fid('P'))).state,
    所属変更: (root: DomainProject) => reparentAt(root, 3000, ['A'], 'P'),
  };
  for (const [world, build] of Object.entries(worlds)) {
    it.each(Object.entries(operations))(`${world}: %s`, (_name, run) => {
      const before = build();
      const known = inconsistenciesOf(before);
      expect(known).toEqual([['leaf-with-children', ['P'], 500]]);
      const after = run(before);
      expect(recordsBefore(after, 3000)).toEqual(recordsBefore(before, 3000));
      expect(kindAt(after, 2999, 'P')).toBe('leaf');
      expect(directDomainsAt(after, 2999, 'P')).toEqual([]);
      expect(kindAt(after, 3000, 'P')).toBe('aggregate');
      expect(directDomainsAt(after, 3000, 'P')).toHaveLength(1);
      // 確定の年より古い年の食い違いは、前からのものだけが残る。
      expect(inconsistenciesOf(after).filter((i) => !known.some((k) => JSON.stringify(k) === JSON.stringify(i)))).toEqual([]);
    });
  }

  it('確定の年より古い年の形から直轄領を作れなくても、その年を理由に断らない', () => {
    // 2000 年までの P は記録が頂点を 1 つ失っていて（壊れた記録）、500 年から 2000 年まで X を下位領域に持つ。
    const before = project([
      ...base().histories.filter((h) => String(h.featureId) !== 'P'),
      hist('P', [[0, null, [p.feature], p.vertices.slice(0, 3)], [2000, null, [p.feature], p.vertices]]),
      hist('X', [[500, 2000, [x.feature], x.vertices]]),
    ]);
    const after = reparentAt(before, 3000, ['A'], 'P');
    expect(recordsBefore(after, 3000)).toEqual(recordsBefore(before, 3000));
    expect(kindAt(after, 3000, 'P')).toBe('aggregate');
  });
});
