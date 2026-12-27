// B255: 集約地物自身の歴史の錨を削除する・開始年を動かすと、新しく効くようになった歴史の錨の下位領域が、実際の所属と
// 食い違っていた（記録に下位領域の一覧の写しを持っていたため）。下位領域は下位領域の側の所属だけで決まるので、所属変更で
// 上位領域の歴史の錨は増えず、集約地物自身の歴史の錨をどう編集しても、下位領域は年ごとの所属のまま変わらない。
//
// 見本は画面と同じ道で作る: 所属変更は提案 `buildAffiliationProposalForTargets` → 本物の束ね
// `createLiveAffiliationBinding`、存続期間の編集は本物の束ね `createLiveIntervalBinding`（押す前の空打ちは
// `previewAnchorIntervalForRoot`）。
//
//   npx vitest run src/ui/consistency-binding.b255-aggregate-anchor-edit.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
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
  type AnchorIntervalEditIntent,
} from './property/index';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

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
    name === undefined ? first : createAggregateFeature(first.id, createBasicAttributes(name, 0, 1), first.color);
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
      hist('P', 1000, [aggregate('P')], []),
      hist('Q', 1000, [aggregate('Q')], []),
      hist('A', 1000, [a.feature], a.vertices),
      hist('B', 1000, [b.feature], b.vertices),
      hist('E', 1000, [e.feature], e.vertices),
      hist('C', 1000, [c.feature], c.vertices),
      hist('D', 1000, [d.feature], d.vertices),
    ],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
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
 * P と Q が 1500 年に改名している記録で、1500 年に州 A を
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

/** `year` 年に `id` を所属に書いている地物（並べ替え済み）。 */
function actualAt(root: DomainRoot, id: string, year: number): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => f.parentId === fid(id))
    .map((f) => String(f.id))
    .sort();
}

const issuesOf = (root: DomainRoot): unknown[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
const preSaveOf = (root: DomainRoot): unknown[] =>
  checkBeforeSave(root, calendar).map((p) => [p.kind, String(p.featureId), p.atTime?.year]);

/** 下位領域は押す前と同じ所属のままで、保存の前の確認も、開き直した後の読み込みの検査も何も言わないことを確かめる。 */
function expectSettled(before: DomainRoot, intent: AnchorIntervalEditIntent, years: readonly number[]): DomainRoot {
  const after = commitInterval(before, intent);
  for (const id of ['P', 'Q']) {
    for (const year of years) expect([id, year, actualAt(after, id, year)]).toEqual([id, year, actualAt(before, id, year)]);
  }
  expect(after.histories.filter((h) => !before.histories.includes(h)).map((h) => h.featureId)).toEqual([intent.featureId]);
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

/** `id` の歴史の錨の始まりの年。 */
const startsOf = (root: DomainRoot, id: string): number[] =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => e.start.year);

const YEARS = [900, 950, 1000, 1200, 1499, 1500, 1549, 1550, 1599, 1600, 1700, 3000];

describe('B255: 集約地物自身の歴史の錨を編集しても、下位領域は年ごとの所属のまま', () => {
  it('1500 年に州 A を P から Q へ移しても、P と Q の記録は変わらない', () => {
    const before = base();
    const root = reparentAt(before, 1500, 'A', 'Q');
    expect(root.histories.filter((h) => !before.histories.includes(h)).map((h) => String(h.featureId))).toEqual(['A']);
    expect(issuesOf(root)).toEqual([]);
    expect(preSaveOf(root)).toEqual([]);
    expect([actualAt(root, 'P', 1499), actualAt(root, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect([actualAt(root, 'Q', 1499), actualAt(root, 'Q', 1500)]).toEqual([['C', 'D'], ['A', 'C', 'D']]);
  });

  it.each(['P', 'Q'])('改名した %s の 1500 年の歴史の錨を削除すると、名前だけが戻る', (id) => {
    const root = movedWithRename();
    expect([nameAt(root, id, 1499), nameAt(root, id, 1500)]).toEqual([`agg-${id}`, `新 ${id}`]);
    const after = expectSettled(root, buildDeleteAnchorIntent(fid(id), anchorIdOf(root, id, 1500)), YEARS);
    expect([nameAt(after, id, 1499), nameAt(after, id, 1500)]).toEqual([`agg-${id}`, `agg-${id}`]);
    expect(startsOf(after, id)).toEqual([1000]);
  });

  it.each([['P', 1200], ['Q', 1200], ['P', 1700], ['Q', 1700]] as const)('改名した %s の 1500 年の歴史の錨の開始年を %i 年へ動かすと、名前の変わる年だけが動く', (id, to) => {
    const root = movedWithRename();
    const after = expectSettled(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, 1500), Y(to)), [...YEARS, 1199, 1699]);
    expect([nameAt(after, id, to - 1), nameAt(after, id, to)]).toEqual([`agg-${id}`, `新 ${id}`]);
    expect(startsOf(after, id)).toEqual([1000, to]);
  });

  it('州がもう 1 つ移っていても（1500 年に A、1600 年に B が Q へ）、改名の歴史の錨だけが動く', () => {
    const root = reparentAt(movedWithRename(), 1600, 'B', 'Q');
    expect(startsOf(root, 'P')).toEqual([1000, 1500]);
    expect([actualAt(root, 'P', 1500), actualAt(root, 'P', 1600)]).toEqual([['B', 'E'], ['E']]);
    const deleted = expectSettled(root, buildDeleteAnchorIntent(fid('P'), anchorIdOf(root, 'P', 1500)), YEARS);
    expect(startsOf(deleted, 'P')).toEqual([1000]);
    const later = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1500), Y(1550)), YEARS);
    expect(startsOf(later, 'P')).toEqual([1000, 1550]);
  });

  it('所属変更の年に歴史の錨ができないので、P の開始年は 1500 年を越えて動かせる', () => {
    const root = moved();
    const after = commitInterval(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(1550)));
    expect(startsOf(after, 'P')).toEqual([1550]);
    expect(featuresAt(after, Y(1549)).some((f) => f.id === fid('P'))).toBe(false);
    expect(actualAt(after, 'P', 1550)).toEqual(['B', 'E']);
    expect(preSaveOf(after)).toEqual([]);
    expect(issuesOf(reopened(after))).toEqual([]);
  });

  it('開始年を前へ動かして増えた年（B74 の形）は末端地物になり、1000 年からの下位領域は変わらない', () => {
    const root = moved();
    const after = commitInterval(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(900)));
    expect(featuresAt(after, Y(950)).find((f) => f.id === fid('P'))?.kind).toBe(FEATURE_KIND.Leaf);
    expect(actualAt(after, 'P', 950)).toEqual([]);
    expect([actualAt(after, 'P', 1200), actualAt(after, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect(preSaveOf(after)).toEqual([]);
    expect(issuesOf(reopened(after))).toEqual([]);
  });
});
