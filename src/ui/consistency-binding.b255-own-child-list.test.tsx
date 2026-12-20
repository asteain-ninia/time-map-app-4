// B255: 集約地物自身の歴史の錨を削除する・開始年を後ろへ動かすと、新しく効くようになった歴史の錨の下位領域の一覧が
// 実際の所属と食い違っていた。存続期間の編集（`editFeatureInterval`）は、編集した地物の上位領域と、編集した地物を
// 下位領域の一覧に載せる集約地物の一覧は揃えるが、編集した集約地物自身の一覧は揃えなかった。保存の前の確認で
// 「年をまたぐ食い違い」として聞かれ、開き直すと修復を聞かれた。所有者の答え（B39）「確定でその場で整え、開き直しの
// 修復を聞かない」に合わせ、確定が自分の一覧も実際の所属（下位領域の側の所属）に揃える。
//
// 下位領域の一覧だけが 1 つ前と違う歴史の錨（所属変更が一覧を変えるために作った歴史の錨）は、消しても同じ年に同じ記録が
// またできる。記録が変わらない手は確定せず、取り消しにも積まない（教訓 5.24）。押す前の空打ちも同じ理由で断る。
//
// 見本は画面と同じ道で作る: 所属変更は提案 `buildAffiliationProposalForTargets` → 本物の束ね
// `createLiveAffiliationBinding`、存続期間の編集は本物の束ね `createLiveIntervalBinding`（押す前の空打ちは
// `previewAnchorIntervalForRoot`）。
//
//   npx vitest run src/ui/consistency-binding.b255-own-child-list.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createBasicAttributes } from '../domain/attributes';
import { FEATURE_KIND, createAggregateFeature, type Feature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId, type AnchorId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { createLiveAffiliationBinding } from './consistency-binding';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt, verticesAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildSetEndIntent,
  intervalRejectionMessage,
  type AnchorIntervalEditIntent,
} from './property/index';
import { PROPERTY_TEXT } from './property/messages';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function hist(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, features, vertices), Y(year), null)] },
  };
}

/** 集約地物 `id` の歴史に、`year` 年の歴史の錨を足す（`name` を渡せばその年から改名。渡さなければ 1 つ前と同じ中身）。 */
function withSecondAnchor(history: FeatureHistory, year: number, name?: string): FeatureHistory {
  const id = String(history.featureId);
  const first = history.series.entries[0]!.anchor.snapshot.features.find((f) => f.id === history.featureId)!;
  if (first.kind !== FEATURE_KIND.Aggregate) throw new Error(`${id} は集約地物でない`);
  const feature =
    name === undefined ? first : createAggregateFeature(first.id, createBasicAttributes(name, 0, 1), first.color, first.childIds);
  return {
    featureId: history.featureId,
    series: {
      entries: [...history.series.entries, createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, [feature], []), Y(year), null)],
    },
  };
}

/**
 * 1000 年: 国 P（州 A・B・E）と国 Q（州 C・D）。どれも自分の歴史を持つ。Q は 1500 年より前から集約地物
 * （末端地物からの作り替えを混ぜない）。P は州を 2 つ移しても州が残る（下位領域を全て失う形を混ぜない）。
 */
function base(): DomainRoot {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
  const e = leafTile('E', 20, 0, 10, 10, 'P', [b]);
  const c = leafTile('C', 40, 0, 10, 10, 'Q');
  const d = leafTile('D', 50, 0, 10, 10, 'Q', [c]);
  return {
    histories: [
      hist('P', 1000, [aggregate('P', ['A', 'B', 'E'])], []),
      hist('Q', 1000, [aggregate('Q', ['C', 'D'])], []),
      hist('A', 1000, [a.feature], a.vertices),
      hist('B', 1000, [b.feature], b.vertices),
      hist('E', 1000, [e.feature], e.vertices),
      hist('C', 1000, [c.feature], c.vertices),
      hist('D', 1000, [d.feature], d.vertices),
    ],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 画面と同じ道で、`year` に `targetId` を `parentId` の下へ所属変更する。 */
function reparentAt(root: DomainRoot, year: number, targetId: string, parentId: string): DomainRoot {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [fid(targetId)], parentExisting(fid(parentId)), {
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

/** 1500 年に州 A を P から Q へ移した記録。 */
function moved(): DomainRoot {
  return reparentAt(base(), 1500, 'A', 'Q');
}

/**
 * P と Q が 1500 年に改名している（1500 年の歴史の錨に、下位領域の一覧のほかの違いがある）記録で、1500 年に州 A を
 * P から Q へ移した記録。1500 年の歴史の錨を消すと名前が 1000 年のものに戻るので、記録が変わる。
 */
function movedWithRename(): DomainRoot {
  const root = base();
  const renamed: DomainRoot = {
    ...root,
    histories: root.histories.map((h) =>
      h.featureId === fid('P') ? withSecondAnchor(h, 1500, '新 P') : h.featureId === fid('Q') ? withSecondAnchor(h, 1500, '新 Q') : h,
    ),
  };
  return reparentAt(renamed, 1500, 'A', 'Q');
}

/** `year` 年の `id` の名前。 */
function nameAt(root: DomainRoot, id: string, year: number): string | undefined {
  return featuresAt(root, Y(year)).find((x) => x.id === fid(id))?.attributes.name;
}

/** 画面と同じ道（存続期間の編集の束ね）で確定を試した結果。 */
function startInterval(root: DomainRoot, intent: AnchorIntervalEditIntent) {
  let n = 0;
  return createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv-${String((n += 1))}`),
    nextRingId: () => asRingId(`ir-${String((n += 1))}`),
  }).start(intent);
}

/**
 * 「消しても記録が変わらない」と断ることを確かめる: 確定は断り（確定しないので取り消しに積む物も無い）、押す前の空打ちも
 * 同じ理由で断り、断りの文は文言の表の 1 本。
 */
function expectDeleteRefused(root: DomainRoot, id: string, year: number): void {
  const intent = buildDeleteAnchorIntent(fid(id), anchorIdOf(root, id, year));
  const started = startInterval(root, intent);
  expect(started.ok ? started.result.status : started.reason.code).toBe('deleteChangesNothing');
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok ? 'ok' : preview.reason.code).toBe('deleteChangesNothing');
  if (started.ok) return;
  expect(intervalRejectionMessage(started.reason)).toBe(PROPERTY_TEXT.intervalDeleteChangesNothing);
}

/** 画面と同じ道（存続期間の編集の束ね）で確定した記録。 */
function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = startInterval(root, intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  // 取り消し 1 回で元の記録に戻る。
  expect(projectsEqual(started.result.command.undo(started.result.state).state, root)).toBe(true);
  return started.result.state;
}

/** 保存して開き直した形。 */
function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** `id` の、`year` 年に始まる歴史の錨の id。 */
function anchorIdOf(root: DomainRoot, id: string, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/** `year` 年の `id` の下位領域の一覧（記録に書かれた並び）。居なければ null。 */
function listAt(root: DomainRoot, id: string, year: number): string[] | null {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id));
  if (f === undefined) return null;
  return f.kind === FEATURE_KIND.Aggregate ? f.childIds.map(String).sort() : [];
}

/** `year` 年に `id` を所属に書いている地物（実際の下位領域）。 */
function actualAt(root: DomainRoot, id: string, year: number): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => f.parentId === fid(id))
    .map((f) => String(f.id))
    .sort();
}

const issuesOf = (root: DomainRoot): unknown[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
const preSaveOf = (root: DomainRoot): unknown[] =>
  checkBeforeSave(root, calendar).map((p) => [p.kind, String(p.featureId), p.atTime?.year, p.relatedIds?.map(String)]);

/** 確定のあと、一覧が実際の所属と合い、保存の前の確認も、開き直した後の読み込みの検査も何も言わないことを確かめる。 */
function expectSettled(before: DomainRoot, intent: AnchorIntervalEditIntent, years: readonly number[]): DomainRoot {
  const after = commitInterval(before, intent);
  for (const id of ['P', 'Q']) {
    for (const year of years) {
      if (listAt(after, id, year) === null) continue;
      expect([id, year, listAt(after, id, year)]).toEqual([id, year, actualAt(after, id, year)]);
    }
  }
  expect(preSaveOf(after)).toEqual([]);
  expect(issuesOf(after)).toEqual([]);
  const again = reopened(after);
  expect(projectsEqual(again, after)).toBe(true);
  expect(issuesOf(again)).toEqual([]);
  // 押す前の空打ちは、確定と同じ記録を返す。
  const preview = previewAnchorIntervalForRoot(before, intent);
  expect(preview.ok && projectsEqual(preview.finalState, after)).toBe(true);
  return after;
}

const YEARS = [900, 950, 1000, 1200, 1499, 1500, 1549, 1550, 1599, 1600, 1700, 3000];

describe('B255: 集約地物自身の歴史の錨を編集したら、その下位領域の一覧も実際の所属に揃える', () => {
  it('見本の確かめ: 1500 年に州 A を P から Q へ移すと、P と Q に 1500 年の歴史の錨ができ、検査は何も言わない', () => {
    const root = moved();
    expect(issuesOf(root)).toEqual([]);
    expect(preSaveOf(root)).toEqual([]);
    expect([listAt(root, 'P', 1499), listAt(root, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect([listAt(root, 'Q', 1499), listAt(root, 'Q', 1500)]).toEqual([['C', 'D'], ['A', 'C', 'D']]);
    expect(resolveAt(root.histories.find((h) => h.featureId === fid('P'))!.series, Y(1500), calendar).kind).toBe('present');
  });

  it('元の上位領域 P の 1500 年の歴史の錨（改名もしている）を削除する: 1000 年の歴史の錨が延びて名前は戻るが、1500 年からの一覧に Q へ移った A を載せない', () => {
    const root = movedWithRename();
    expect([nameAt(root, 'P', 1499), nameAt(root, 'P', 1500)]).toEqual(['agg-P', '新 P']);
    const after = expectSettled(root, buildDeleteAnchorIntent(fid('P'), anchorIdOf(root, 'P', 1500)), YEARS);
    expect([nameAt(after, 'P', 1499), nameAt(after, 'P', 1500)]).toEqual(['agg-P', 'agg-P']);
    expect([listAt(after, 'P', 1499), listAt(after, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect(actualAt(after, 'Q', 1500)).toEqual(['A', 'C', 'D']);
  });

  it('行き先 Q の 1500 年の歴史の錨（改名もしている）を削除する: 1000 年の歴史の錨が延びて名前は戻るが、1500 年からの一覧に A を載せる', () => {
    const root = movedWithRename();
    const after = expectSettled(root, buildDeleteAnchorIntent(fid('Q'), anchorIdOf(root, 'Q', 1500)), YEARS);
    expect([nameAt(after, 'Q', 1499), nameAt(after, 'Q', 1500)]).toEqual(['agg-Q', 'agg-Q']);
    expect([listAt(after, 'Q', 1499), listAt(after, 'Q', 1500)]).toEqual([['C', 'D'], ['A', 'C', 'D']]);
  });

  it('P の 1000 年の歴史の錨の開始年を 1550 年にする: 1550 年からの一覧に Q へ移った A を載せない', () => {
    const root = moved();
    const after = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(1550)), YEARS);
    expect([listAt(after, 'P', 1200), listAt(after, 'P', 1500), listAt(after, 'P', 1550)]).toEqual([null, ['B', 'E'], ['B', 'E']]);
  });

  it('Q の 1000 年の歴史の錨の開始年を 1550 年にする: 1550 年からの一覧に A を載せる', () => {
    const root = moved();
    const after = expectSettled(root, buildChangeStartIntent(fid('Q'), anchorIdOf(root, 'Q', 1000), Y(1550)), YEARS);
    expect([listAt(after, 'Q', 1200), listAt(after, 'Q', 1500), listAt(after, 'Q', 1550)]).toEqual([null, ['A', 'C', 'D'], ['A', 'C', 'D']]);
  });

  it('改名もしている 2 本目の歴史の錨（1500 年）の開始年を前へ 1200 年に動かす: 1200〜1500 年の一覧は、A がまだ P の下に居る実際の所属に揃える', () => {
    // 既に存在する年を、後の年に書かれた歴史の錨が覆い直す形（開始年を前へ動かして存在する年が増える B74 の形とは別）。
    const root = movedWithRename();
    const p = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1500), Y(1200)), [...YEARS, 1199]);
    expect([listAt(p, 'P', 1199), listAt(p, 'P', 1200), listAt(p, 'P', 1499), listAt(p, 'P', 1500)]).toEqual([
      ['A', 'B', 'E'],
      ['A', 'B', 'E'],
      ['A', 'B', 'E'],
      ['B', 'E'],
    ]);
    const q = expectSettled(root, buildChangeStartIntent(fid('Q'), anchorIdOf(root, 'Q', 1500), Y(1200)), [...YEARS, 1199]);
    expect([listAt(q, 'Q', 1200), listAt(q, 'Q', 1499), listAt(q, 'Q', 1500)]).toEqual([['C', 'D'], ['C', 'D'], ['A', 'C', 'D']]);
  });

  it('改名もしている 2 本目の歴史の錨（1500 年）の開始年を後ろへ 1700 年に動かす: 1500〜1700 年は 1000 年の歴史の錨が覆うが、一覧は実際の所属に揃える', () => {
    const root = movedWithRename();
    const p = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1500), Y(1700)), [...YEARS, 1699]);
    expect([listAt(p, 'P', 1499), listAt(p, 'P', 1500), listAt(p, 'P', 1699), listAt(p, 'P', 1700)]).toEqual([
      ['A', 'B', 'E'],
      ['B', 'E'],
      ['B', 'E'],
      ['B', 'E'],
    ]);
    const q = expectSettled(root, buildChangeStartIntent(fid('Q'), anchorIdOf(root, 'Q', 1500), Y(1700)), [...YEARS, 1699]);
    expect([listAt(q, 'Q', 1499), listAt(q, 'Q', 1500), listAt(q, 'Q', 1699), listAt(q, 'Q', 1700)]).toEqual([
      ['C', 'D'],
      ['A', 'C', 'D'],
      ['A', 'C', 'D'],
      ['A', 'C', 'D'],
    ]);
  });

  it('一覧のほかに違いの無い 2 本目の歴史の錨（1500 年）は、開始年をどちらへ動かしても記録が変わらないので断る', () => {
    // 一覧は実際の所属に揃うので、動かした歴史の錨はすぐ前と同じ中身になって消え（仮決定 64）、記録は元と同じになる。
    const root = moved();
    for (const id of ['P', 'Q']) {
      for (const to of [1200, 1700]) {
        const started = startInterval(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, 1500), Y(to)));
        expect([id, to, started.ok ? started.result.status : started.reason.code]).toEqual([id, to, 'startLeavesRecordsUnchanged']);
        const preview = previewAnchorIntervalForRoot(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, 1500), Y(to)));
        expect(preview.ok ? 'ok' : preview.reason.code).toBe('startLeavesRecordsUnchanged');
      }
    }
  });

  it('延びた歴史の錨が覆う年の途中で州がもう 1 つ移っていても、その年ごとに揃える（1500 年に A、1600 年に B が Q へ）', () => {
    const root = reparentAt(movedWithRename(), 1600, 'B', 'Q');
    expect([listAt(root, 'P', 1500), listAt(root, 'P', 1600)]).toEqual([['B', 'E'], ['E']]);
    // 1500 年の歴史の錨（改名もしている）を削除する: 1000 年の歴史の錨が 1600 年の手前まで延びる。1600 年の歴史の錨は触らない。
    const first = expectSettled(root, buildDeleteAnchorIntent(fid('P'), anchorIdOf(root, 'P', 1500)), YEARS);
    expect([listAt(first, 'P', 1499), listAt(first, 'P', 1500), listAt(first, 'P', 1600)]).toEqual([['A', 'B', 'E'], ['B', 'E'], ['E']]);
    // 開始年を 1650 年にする: 1000 年の歴史の錨が 1650 年から先を覆う（1600〜1650 年は 1600 年の歴史の錨のまま）。
    const second = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(1650)), [...YEARS, 1649, 1650]);
    expect([listAt(second, 'P', 1500), listAt(second, 'P', 1600), listAt(second, 'P', 1650)]).toEqual([['B', 'E'], ['E'], ['E']]);
    expect([listAt(second, 'Q', 1600), listAt(second, 'Q', 1650)]).toEqual([['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D']]);
  });

  it('揃えるのは一覧が入れ替わった年だけ: 開始年を前へ動かして増えた年（B74 の形）は末端地物になり、一覧を持たない', () => {
    // B74（所有者の答え 2026-12-10）: 増えた 900〜1000 年は、1000 年の下位領域を合わせた形の末端地物になる。一覧を
    // 持たないので、保存の前の確認も、開き直した後の読み込みの検査も何も言わない。1000 年からの一覧は書かれたまま。
    const root = moved();
    const after = commitInterval(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(900)));
    expect(featuresAt(after, Y(950)).find((f) => f.id === fid('P'))?.kind).toBe(FEATURE_KIND.Leaf);
    expect([listAt(after, 'P', 950), actualAt(after, 'P', 950)]).toEqual([[], []]);
    expect([listAt(after, 'P', 1200), listAt(after, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect(preSaveOf(after)).toEqual([]);
    expect(issuesOf(reopened(after))).toEqual([]);
  });
});

describe('B255 の残り: 消しても記録が変わらない歴史の錨の削除は断り、取り消しに積まない', () => {
  // 所属変更が上位領域の一覧を変えるために作った歴史の錨は、名前も色も 1 つ前と同じ。消すと 1 つ前の歴史の錨が延びるが、
  // その年からの一覧を実際の所属に揃えるので、同じ年に同じ中身の歴史の錨がまたできる。直す前は確定が通り、記録が
  // 1 つも変わらないのに取り消しの 1 手が積まれていた。

  it('元の上位領域 P・行き先 Q の、所属変更が作った 1500 年の歴史の錨', () => {
    const root = moved();
    expectDeleteRefused(root, 'P', 1500);
    expectDeleteRefused(root, 'Q', 1500);
  });

  it('途中でもう 1 つ州が移る形（1500 年に A、1600 年に B）の、1500 年と 1600 年の歴史の錨', () => {
    const root = reparentAt(moved(), 1600, 'B', 'Q');
    expectDeleteRefused(root, 'P', 1500);
    expectDeleteRefused(root, 'P', 1600);
  });

  it('途切れのある集約地物（1000 年の歴史の錨を 1450 年で終わらせた P）の、後の歴史の錨（1600 年）', () => {
    const seq = reparentAt(moved(), 1600, 'B', 'Q');
    const gapped = commitInterval(seq, buildSetEndIntent(fid('P'), anchorIdOf(seq, 'P', 1000), Y(1450)));
    expect([listAt(gapped, 'P', 1460), listAt(gapped, 'P', 1500), listAt(gapped, 'P', 1600)]).toEqual([null, ['B', 'E'], ['E']]);
    expectDeleteRefused(gapped, 'P', 1600);
  });

  it('利用者が作った歴史の錨（1 つ前と同じ中身）に、後から一覧の変化だけが書かれた形: 揃え直しでできる歴史の錨は id が違うが、中身が同じなので断る', () => {
    const root0 = base();
    const withAnchor: DomainRoot = {
      ...root0,
      histories: root0.histories.map((h) => (h.featureId === fid('P') ? withSecondAnchor(h, 1500) : h)),
    };
    const root = reparentAt(withAnchor, 1500, 'A', 'Q');
    expect(String(anchorIdOf(root, 'P', 1500))).toBe('anc-P-1500');
    expect([listAt(root, 'P', 1499), listAt(root, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expectDeleteRefused(root, 'P', 1500);
  });

  it('開始年の変更でも、記録が変わらない形は同じ関門で断る（1500 年の歴史の錨の開始年を、次の歴史の錨の年 1600 年にする）', () => {
    // 1500〜1600 年は 1000 年の歴史の錨が覆うが、一覧を実際の所属に揃えるので 1500 年に同じ中身の歴史の錨ができる。
    const root = reparentAt(moved(), 1600, 'B', 'Q');
    const intent = buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1500), Y(1600));
    const started = startInterval(root, intent);
    expect(started.ok ? started.result.status : started.reason.code).toBe('startLeavesRecordsUnchanged');
    const preview = previewAnchorIntervalForRoot(root, intent);
    expect(preview.ok ? 'ok' : preview.reason.code).toBe('startLeavesRecordsUnchanged');
    if (!started.ok) expect(intervalRejectionMessage(started.reason)).toBe(PROPERTY_TEXT.intervalStartLeavesRecordsUnchanged);
  });

  it('1 つ前と違いのある歴史の錨（改名）は、今までどおり消せる', () => {
    const root = movedWithRename();
    const started = startInterval(root, buildDeleteAnchorIntent(fid('P'), anchorIdOf(root, 'P', 1500)));
    expect(started.ok && started.result.status).toBe(PROCESS_STATUS.Committed);
  });
});
