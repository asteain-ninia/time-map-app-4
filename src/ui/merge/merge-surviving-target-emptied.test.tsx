// 混在の合体（結合）で、結合の後も続く結ぶ対象（末端地物 T）が、後の年に集約地物になって、結合で消える結ぶ対象
// （集約地物 R）だけを下位領域に持つ形。R が結合で居なくなると T はその年から下位領域を全て失い、T だけを下位領域に
// 持つ上位領域 X も存在しなくなる。直す前は、自動で消える上位領域の計画（`planMergeParentChanges`）が結ぶ対象を
// 全部見る相手から外していたので、T も X も計画に載らず、X はどの年にも存在しない記録として残った（保存の前の確認が
// 聞き、開き直すと修復を聞かれる。ダイアログの予告も何も言わなかった）。
//
// 見本は画面と同じ道で作る: 所属変更は `createLiveAffiliationBinding`、「この年で終了する」は
// `endHereTargetOf` → `createLiveIntervalBinding`、合体（結合）は `createLiveMergeBinding`。
//
//   npx vitest run src/ui/merge/merge-surviving-target-emptied.test.tsx

import { describe, expect, it } from 'vitest';

import { withName } from '../../domain/attributes';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { isDirectDomainLeaf, withAttributes } from '../../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { propertyInherit } from '../../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/proposal';
import { PARSE_OUTCOME, parseManifest } from '../../domain/persistence/boundary';
import { checkConsistency, neverExistingRecords } from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize } from '../../domain/persistence/serialize';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { timePointYear } from '../../domain/time/time-point';
import { createLiveAffiliationBinding, createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { buildEndHereIntent, endHereTargetOf } from '../property/interval-edit';
import { REPARENT_STRINGS } from '../reparent/strings';

import { mergeEmptiedNotice } from './merge-emptied-notice';
import { mergeOnScreen } from '../../test-support/screen-proposals';

const Y = timePointYear;
const MERGE_YEAR = 1000;

let serial = 0;
function access(root: DomainRoot) {
  const prefix = `s${String((serial += 1))}`;
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${prefix}-v${String((n += 1))}`),
    nextRingId: () => asRingId(`${prefix}-r${String((n += 1))}`),
  };
}

function reparent(root: DomainRoot, year: number, targetId: FeatureId, decision: ParentDecision): DomainRoot {
  const built = buildAffiliationProposalForTargets(featuresAt(root, Y(year)), [targetId], decision, {
    idState: createIdGeneratorState(0, 1000 + (serial += 1)),
    now: () => 1,
    vertexStore: verticesAt(root, Y(year)),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  const result = createLiveAffiliationBinding(access(root)).startProcess(toAffiliationEditProposal(built.proposal, Y(year)));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${result.status}`);
  return result.state;
}

function endHere(root: DomainRoot, featureId: FeatureId, year: number): DomainRoot {
  const target = endHereTargetOf(root, featureId, Y(year), CAL);
  if (target.kind !== 'present') throw new Error(`終わらせる入口が断った: ${target.message}`);
  const started = createLiveIntervalBinding(access(root)).start(buildEndHereIntent(featureId, target.entry.anchor.id, Y(year)));
  if (!started.ok) throw new Error(`終わらせる確定が断った: ${started.reason.code}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`終わらせる確定が止まった: ${started.result.status}`);
  return started.result.state;
}

function merge(root: DomainRoot): { readonly state: DomainRoot; readonly resultId: FeatureId } {
  let n = 0;
  const built = mergeOnScreen(root, Y(MERGE_YEAR), {
    features: featuresAt(root, Y(MERGE_YEAR)),
    vertices: verticesAt(root, Y(MERGE_YEAR)),
    targetIds: [fid('R'), fid('T')],
    parentDecision: parentNone,
    propertyDecision: propertyInherit(fid('R')),
    ids: {
      nextFeatureId: () => fid(`m-f${String((n += 1))}`),
      nextVertexId: () => asVertexId(`m-v${String((n += 1))}`),
      nextRingId: () => asRingId(`m-r${String((n += 1))}`),
    },
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(`結合の提案が断られた: ${built.status}`);
  const result = createLiveMergeBinding(access(root)).startProcess(toMergeEditProposal(built.proposal, Y(MERGE_YEAR)));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`結合が確定しなかった: ${result.status}`);
  return { state: result.state, resultId: built.proposal.resultFeatureId };
}

const notice = (root: DomainRoot): readonly string[] =>
  mergeEmptiedNotice(root.histories, featuresAt(root, Y(MERGE_YEAR)), [fid('R'), fid('T')], undefined, Y(MERGE_YEAR), CAL);

const existsIn = (root: DomainRoot, id: FeatureId) => existenceIntervals(existenceIndexOf(root.histories, CAL), id);
const owns = (root: DomainRoot, id: FeatureId): boolean => root.histories.some((h) => h.featureId === id);

/** 保存の前の確認もデータ整合性チェックも何も言わず、開き直しても同じ記録。 */
function expectClean(root: DomainRoot): void {
  expect(neverExistingRecords(root.histories, CAL)).toEqual([]);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, CAL)).toEqual([]);
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  expect(projectsEqual(manifestToProject(parsed.manifest), root)).toBe(true);
}

type DirectDomainFate = '終わったことにする' | '最上位へ移動' | '残す';

/**
 * 0 年から末端地物 T、国 R（下位領域 a）。2000 年に R を T の下へ移し（T は集約地物と直轄領になる）、2500 年に T を
 * 新しい上位領域 X の下へ移す。2500 年の T の直轄領の扱いは `fate` で変える。
 */
function world(fate: DirectDomainFate): { readonly root: DomainRoot; readonly xId: FeatureId } {
  const t = leafTile('T', 0, 0, 8, 8);
  const a = leafTile('a', 8, 0, 8, 8, 'R', [t]);
  let root: DomainRoot = {
    histories: [
      history('T', [{ year: 0, features: [t.feature], vertices: t.vertices }]),
      history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
      history('R', [{ year: 0, features: [aggregate('R')], vertices: [] }]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  root = reparent(root, 2000, fid('R'), parentExisting(fid('T')));
  root = reparent(root, 2500, fid('T'), parentCreate({ name: 'X' }, parentNone));
  const xId = featuresAt(root, Y(2500)).find((f) => f.attributes.name === 'X')?.id;
  const directDomainId = featuresAt(root, Y(2500)).find((f) => isDirectDomainLeaf(f) && f.parentId === fid('T'))?.id;
  if (xId === undefined || directDomainId === undefined) throw new Error('見本が組めない');
  if (fate === '終わったことにする') root = endHere(root, directDomainId, 2500);
  if (fate === '最上位へ移動') root = reparent(root, 2500, directDomainId, parentNone);
  expectClean(root);
  return { root, xId };
}

describe('混在の合体（結合）で続く結ぶ対象が、後の年に、結合で消える結ぶ対象だけを下位領域に持つ', () => {
  it.each<DirectDomainFate>(['終わったことにする', '最上位へ移動'])(
    '続く結ぶ対象とその上位領域は、下位領域が居なくなる年から居なくなり、どの年にも存在しない記録を残さない（直轄領を%s）',
    (fate) => {
      const { root, xId } = world(fate);
      expect(existsIn(root, xId)).toEqual([{ start: Y(2500), end: null }]);

      const { state, resultId } = merge(root);
      expectClean(state);
      expect(owns(state, xId)).toBe(false);
      expect(existsIn(state, fid('T'))).toEqual([{ start: Y(0), end: Y(2500) }]);
      // R の下位領域だった a は、結合した年からずっと結果地物の下に居る。
      expect(featuresAt(state, Y(2600)).find((f) => f.id === fid('a'))?.parentId).toBe(resultId);
      // 結合した年より前の記録は変わらない。
      expect(featuresAt(state, Y(500))).toEqual(featuresAt(root, Y(500)));
    },
  );

  it.each<DirectDomainFate>(['終わったことにする', '最上位へ移動'])(
    'ダイアログの予告は、確定と同じ年と地物を言う（直轄領を%s）',
    (fate) => {
      const { root } = world(fate);
      expect(notice(root)).toEqual([
        REPARENT_STRINGS.previewNowhere('X', true),
        REPARENT_STRINGS.previewEmptiedLater('leaf-T', '2500年'),
      ]);
    },
  );

  it('続く結ぶ対象は、元の上位領域の後の年の歴史の錨があっても、下位領域の居ない年には存在しない', () => {
    // T は国 N の下位領域（N にはほかに s が居る）。2000 年に R を T の下へ移して直轄領を最上位へ出し、2500 年に T を
    // 国 M へ、3000 年に N へ戻す。N は 3000 年に歴史の錨を持つ。
    const t = leafTile('T', 0, 0, 8, 8, 'N');
    const s = leafTile('s', 0, 8, 8, 8, 'N', [t]);
    const a = leafTile('a', 8, 0, 8, 8, 'R', [t]);
    const m = leafTile('m', 16, 0, 8, 8, 'M', [a]);
    let root: DomainRoot = {
      histories: [
        history('T', [{ year: 0, features: [t.feature], vertices: t.vertices }]),
        history('s', [{ year: 0, features: [s.feature], vertices: s.vertices }]),
        history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
        history('m', [{ year: 0, features: [m.feature], vertices: m.vertices }]),
        history('N', [{ year: 0, features: [aggregate('N')], vertices: [] }]),
        history('R', [{ year: 0, features: [aggregate('R')], vertices: [] }]),
        history('M', [{ year: 0, features: [aggregate('M')], vertices: [] }]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    root = reparent(root, 2000, fid('R'), parentExisting(fid('T')));
    const directDomainId = featuresAt(root, Y(2000)).find((f) => isDirectDomainLeaf(f) && f.parentId === fid('T'))?.id;
    if (directDomainId === undefined) throw new Error('見本が組めない');
    root = reparent(root, 2000, directDomainId, parentNone);
    root = reparent(root, 2500, fid('T'), parentExisting(fid('M')));
    root = reparent(root, 3000, fid('T'), parentExisting(fid('N')));
    expectClean(root);

    const { state } = merge(root);
    expectClean(state);
    expect(existsIn(state, fid('T'))).toEqual([{ start: Y(0), end: Y(2000) }]);
  });

  it('対照: 直轄領が残る年は、続く結ぶ対象もその上位領域も残る', () => {
    const { root, xId } = world('残す');
    expect(notice(root)).toEqual([]);
    const { state } = merge(root);
    expectClean(state);
    expect(existsIn(state, xId)).toEqual([{ start: Y(2500), end: null }]);
    expect(existsIn(state, fid('T'))).toEqual([{ start: Y(0), end: null }]);
  });
});

describe('結果地物の下へ移る国が、存在しない年の記録を削除される（B259）', () => {
  it('ダイアログの予告は、所属変更の確認と同じ文で、国の記録を削除する年を言う', () => {
    // 1200 年に国 M（ただ 1 つの州 a）を末端地物 R の下へ移し、1500 年に a を最上位へ移す。M は 1500 年に名前を変えた。
    const r = leafTile('R', 0, 0, 8, 8);
    const t = leafTile('T', 0, 8, 8, 8, undefined, [r]);
    const a = leafTile('a', 8, 0, 8, 8, 'M', [r]);
    let root: DomainRoot = {
      histories: [
        history('R', [{ year: 0, features: [r.feature], vertices: r.vertices }]),
        history('T', [{ year: 0, features: [t.feature], vertices: t.vertices }]),
        history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
        history('M', [
          { year: 0, features: [aggregate('M')], vertices: [] },
          { year: 1500, features: [withAttributes(aggregate('M'), withName(aggregate('M').attributes, '新M'))], vertices: [] },
        ]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    root = reparent(root, 1200, fid('M'), parentExisting(fid('R')));
    root = reparent(root, 1500, fid('a'), parentNone);
    expectClean(root);
    const startsOfM = (state: DomainRoot) => state.histories.find((h) => h.featureId === fid('M'))!.series.entries.map((e) => e.start.year);
    expect(startsOfM(root)).toEqual([0, 1200, 1500]);

    expect(notice(root)).toEqual([REPARENT_STRINGS.previewRecordsRemoved('1500年', ['新M'])]);
    const { state } = merge(root);
    expectClean(state);
    expect(startsOfM(state)).toEqual([0, 1200]);
    // 国が存在する年に、結果地物の下にある記録は残る。
    expect(existsIn(state, fid('M'))).toEqual([{ start: Y(0), end: Y(1500) }]);
  });
});
