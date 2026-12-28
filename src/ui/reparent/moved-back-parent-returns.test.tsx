// 所属変更で下位領域を全て失った上位領域は、記録を切らず、その年に存在しないと読む（問 2 の段 Q2-8。所有者の答え
// 2026-12-11「自動の消滅は記録せず、表示のたびに読み取る」）。下位領域が元の国を指す年が増えれば、元の国も、その上の
// 連合も、その年から存在する。
//
// 所有者の例: 全土を統一した後に、1 つの省を元の国に残す。連合 U の下に国 P（省 a・b）があり、別に国 Q（省 c）が
// ある。1200 年に省 a・b を Q へ移すと（統一）、P も U も 1200 年から存在しない。その後、省 a を移した歴史の錨を
// 削除する（または開始年を後ろへ動かす・所属変更フローで P の下へ戻す）と、省 a が P を指す年に P も U も存在する。
//
// 確定は画面と同じ道（提案 → 本物の束ね）を通す。
//
//   npx vitest run src/ui/reparent/moved-back-parent-returns.test.tsx

import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE, CARRY_DESTINATION, planParentCarry } from '../../domain/affiliation/parent-carry';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt } from '../live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent, type AnchorIntervalEditIntent } from '../property/index';

import { commitMove } from './fixtures-commit-move';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function project(histories: DomainProject['histories']): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 連合 U ＞ 国 P（省 a・b）と、最上位の国 Q（省 c）。どれも 1000 年から。 */
function unionAndRival(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  const c = leafTile('c', 40, 0, 10, 10, 'Q');
  return project([
    history('U', [{ year: 1000, features: [aggregate('U')], vertices: [] }]),
    history('P', [{ year: 1000, features: [aggregate('P', 'U')], vertices: [] }]),
    history('Q', [{ year: 1000, features: [aggregate('Q')], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
  ]);
}

/** その年に存在する地物の「id^読まれる上位領域」（並べ替え済み）。 */
function standing(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  return features
    .map((f) => `${String(f.id)}^${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`)
    .sort();
}

/** その地物が存在する区間（「開始-終わり」。終わりなしは空）。 */
function existsIn(root: DomainProject, id: string): string[] {
  return existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

function editInterval(root: DomainProject, intent: AnchorIntervalEditIntent): DomainProject {
  const begun = createLiveIntervalBinding({ getRoot: () => root as DomainRoot }).start(intent);
  if (!begun.ok) throw new Error(`存続期間の編集が断られた: ${JSON.stringify(begun)}`);
  if (begun.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${begun.result.status}`);
  return begun.result.state;
}

function anchorAt(root: DomainProject, owner: string, year: number) {
  const entry = root.histories.find((h) => h.featureId === fid(owner))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${owner} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/** データ整合性チェックも保存の前の確認も何も言わず、保存して開き直しても同じ。 */
function expectClean(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  const reopened = manifestToProject(parsed.manifest);
  expect(checkConsistency(reopened, calendar).inconsistencies).toEqual([]);
  expect(projectsEqual(reopened, root)).toBe(true);
}

/** その地物の記録（歴史の錨ごとの「開始-終わり:種類^所属」）。 */
function recordsOf(root: DomainProject, id: string): string[] {
  const h = root.histories.find((x) => x.featureId === fid(id));
  return (h?.series.entries ?? []).map((e) => {
    const self = e.anchor.snapshot.features.find((f) => f.id === fid(id));
    return `${String(e.start.year)}-${e.end === null ? '' : String(e.end.year)}:${self === undefined ? '空' : `${self.kind}^${String(self.parentId ?? '-')}`}`;
  });
}

describe('全土を統一した後に、1 つの省を元の国に残す', () => {
  const unified = (): DomainProject => commitMove(unionAndRival(), Y(1200), [fid('a'), fid('b')], parentExisting(fid('Q')));

  it('省を全部ほかの国へ移すと、元の国と連合はその年から存在しない。記録は切らない', () => {
    const root = unified();
    expect(standing(root, 1100)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^P', 'c^Q']);
    expect(standing(root, 1300)).toEqual(['Q^-', 'a^Q', 'b^Q', 'c^Q']);
    expect(existsIn(root, 'P')).toEqual(['1000-1200']);
    expect(existsIn(root, 'U')).toEqual(['1000-1200']);
    // 元の国と連合の記録は、移した年で終わらない。
    expect(recordsOf(root, 'P').at(-1)).toMatch(/-:aggregate\^U$/);
    expect(recordsOf(root, 'U').at(-1)).toMatch(/-:aggregate\^-$/);
    expectClean(root);
  });

  it('1 つの省の移した歴史の錨を削除すると、元の国と連合がその年から存在する', () => {
    const root = unified();
    const next = editInterval(root, buildDeleteAnchorIntent(fid('a'), anchorAt(root, 'a', 1200)));
    expect(standing(next, 1300)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^Q', 'c^Q']);
    expect(existsIn(next, 'P')).toEqual(['1000-']);
    expect(existsIn(next, 'U')).toEqual(['1000-']);
    expectClean(next);
  });

  it('移した歴史の錨の開始年を後ろへ動かすと、元の国と連合は動かした年まで存在する', () => {
    const root = unified();
    const next = editInterval(root, buildChangeStartIntent(fid('a'), anchorAt(root, 'a', 1200), Y(1300)));
    expect(standing(next, 1250)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^Q', 'c^Q']);
    expect(standing(next, 1300)).toEqual(['Q^-', 'a^Q', 'b^Q', 'c^Q']);
    expect(existsIn(next, 'P')).toEqual(['1000-1300']);
    expect(existsIn(next, 'U')).toEqual(['1000-1300']);
    expectClean(next);
  });

  it('所属変更フローで 1 つの省を元の国の下へ移すと、元の国と連合がその年から存在する', () => {
    const root = unified();
    const next = commitMove(root, Y(1300), [fid('a')], parentExisting(fid('P')));
    expect(standing(next, 1250)).toEqual(['Q^-', 'a^Q', 'b^Q', 'c^Q']);
    expect(standing(next, 1300)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^Q', 'c^Q']);
    expect(existsIn(next, 'P')).toEqual(['1000-1200', '1300-']);
    expect(existsIn(next, 'U')).toEqual(['1000-1200', '1300-']);
    expectClean(next);
  });

  it('移した歴史の錨を全部削除すると、ほかの地物の記録は移す前と同じになる', () => {
    const before = unionAndRival();
    let root = unified();
    for (const id of ['a', 'b']) root = editInterval(root, buildDeleteAnchorIntent(fid(id), anchorAt(root, id, 1200)));
    for (const year of [1000, 1100, 1200, 1300]) expect(standing(root, year)).toEqual(standing(before, year));
    for (const id of ['U', 'P', 'Q', 'a', 'b', 'c']) expect(recordsOf(root, id)).toEqual(recordsOf(before, id));
    expectClean(root);
  });

  it('存在しない期間のある国を、その期間より古い年に移すと、再び存在する年からの所属を選べる', () => {
    // 1200 年に省を全部移し、1300 年に省 a を元の国へ戻す。国 P は 1200〜1300 年だけ存在しない（記録は続く）。
    const root = commitMove(unified(), Y(1300), [fid('a')], parentExisting(fid('P')));
    expect(existsIn(root, 'P')).toEqual(['1000-1200', '1300-']);
    // 1100 年に P を最上位へ移す。引き継ぎは、存在しない期間を越えるか止めるかを確認の画面で選ぶ（記録を切っていた版では、
    // 記録が 1200 年で途切れていたので、常に 1200 年で止まった）。
    const carry = planParentCarry(root.histories, [fid('P')], { kind: CARRY_DESTINATION.Top }, Y(1100), calendar);
    expect(carry.map((c) => c.absenceCrossings)).toEqual([[{ absentFrom: Y(1200), reappearsAt: Y(1300) }]]);
    const stopped = commitMove(root, Y(1100), [fid('P')], parentNone, CARRY_ACROSS_ABSENCE.Stop);
    expect(standing(stopped, 1150)).toEqual(['P^-', 'Q^-', 'a^P', 'b^P', 'c^Q']);
    expect(standing(stopped, 1350)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^Q', 'c^Q']);
    const carried = commitMove(root, Y(1100), [fid('P')], parentNone, CARRY_ACROSS_ABSENCE.Carry);
    expect(standing(carried, 1350)).toEqual(['P^-', 'Q^-', 'a^P', 'b^Q', 'c^Q']);
    expectClean(stopped);
    expectClean(carried);
  });

  it('省を全部最上位へ移して国がどの年にも存在しなくなると、国と連合の記録は無くなる', () => {
    const root = commitMove(unionAndRival(), Y(1000), [fid('a'), fid('b')], parentNone);
    expect(root.histories.map((h) => String(h.featureId)).sort()).toEqual(['Q', 'a', 'b', 'c']);
    expect(standing(root, 1300)).toEqual(['Q^-', 'a^-', 'b^-', 'c^Q']);
    expectClean(root);
  });
});
