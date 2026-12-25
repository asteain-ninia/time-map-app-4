// 全部の年からの削除は、下位領域を全て失った上位領域の記録を切らない（問 2 の段 Q2-10）。
//
// 連邦 F（州 a・b）で、a を 1400 年で終わらせてから b を全部の年から削除すると、F は 1400 年から存在しない。
// そのあと a の終了年を消すと、F は 1400 年からも存在する。削除が F の記録を 1400 年で切ると、a の終了年を
// 消しても F は戻らず、a は 1400 年から最上位の地物になる。
//
// 操作は画面と同じ道（存続期間の編集は `createLiveIntervalBinding`、削除は `createDeleteFeatureCommandForRoot`）で
// 確定する。
//
//   npx vitest run src/ui/delete-parent-returns.q2-10.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asRingId, asVertexId } from '../domain/ids';
import {
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
} from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';

import { createLiveIntervalBinding } from './consistency-interval-binding';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { forecastDeleteForRoot } from './delete-forecast';
import { project } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { buildEndHereIntent, buildSetEndIntent, endHereTargetOf } from './property/interval-edit';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/** 連邦 F（州 a・b。1000 年から）と、関係の無い面 X。 */
function federation(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'F');
  const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
  const x = leafTile('X', 100, 0, 10, 10);
  return project([
    history('F', [{ year: 1000, features: [aggregate('F', ['a', 'b'])], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('X', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
  ]);
}

function live(
  root: DomainProject,
  intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0],
): DomainProject {
  let n = 0;
  const begun = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
    nextRingId: () => asRingId(`ir${String((n += 1))}`),
  }).start(intent);
  if (!begun.ok) throw new Error(`確定しなかった: ${JSON.stringify(begun.reason)}`);
  if (begun.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${begun.result.status}`);
  return begun.result.state;
}

function endHere(root: DomainProject, id: string, year: number): DomainProject {
  const target = endHereTargetOf(root, fid(id), Y(year), calendar);
  if (target.kind === 'refused') throw new Error(target.message);
  return live(root, buildEndHereIntent(fid(id), target.entry.anchor.id, Y(year)));
}

/** `id` の終了年を消す（終了年を持つ歴史の錨の終了年を「なし」にする）。 */
function clearEnd(root: DomainProject, id: string): DomainProject {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.end !== null);
  if (entry === undefined) throw new Error(`${id} に終了年が無い`);
  return live(root, buildSetEndIntent(fid(id), entry.anchor.id, null));
}

function deleteAllYears(root: DomainProject, id: string) {
  const command = createDeleteFeatureCommandForRoot(root, fid(id));
  if (command === null) throw new Error(`${id} がどの年にも居ない`);
  return command;
}

/** `id` が存在する年の区間（「開始-終了」。終わりなしは終了が空）。 */
function existsIn(root: DomainProject, id: string): string[] {
  return existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

/** その年の画面の姿（存在する地物の id と、画面で効いている上位領域）。 */
function mapAt(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  return features
    .map((f) => `${String(f.id)}<${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`)
    .sort();
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

function expectSaves(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
  expect(checkConsistency(reopen(root), calendar).inconsistencies).toEqual([]);
}

describe('全部の年からの削除の後に、終わらせた州の終了年を消すと、連邦が戻る（段 Q2-10）', () => {
  it('州 a を 1400 年で終わらせ、州 b を全部の年から削除し、a の終了年を消すと、連邦 F は 1400 年からも存在する', () => {
    const ended = endHere(federation(), 'a', 1400);
    expect(existsIn(ended, 'F')).toEqual(['1000-']);

    const command = deleteAllYears(ended, 'b');
    const deleted = command.execute(ended).state;
    // 削除した直後: F は a の居る年だけ存在し、1400 年からは X だけが残る。
    expect(existsIn(deleted, 'F')).toEqual(['1000-1400']);
    expect(mapAt(deleted, 1300)).toEqual(['F<-', 'X<-', 'a<F']);
    expect(mapAt(deleted, 1500)).toEqual(['X<-']);
    expectSaves(deleted);

    const restored = clearEnd(deleted, 'a');
    expect(existsIn(restored, 'a')).toEqual(['1000-']);
    expect(existsIn(restored, 'F')).toEqual(['1000-']);
    expect(mapAt(restored, 1500)).toEqual(['F<-', 'X<-', 'a<F']);
    expectSaves(restored);

    // 保存して開き直した記録からでも同じ。
    const reopened = clearEnd(reopen(deleted), 'a');
    expect(existsIn(reopened, 'F')).toEqual(['1000-']);
    expect(mapAt(reopened, 1500)).toEqual(['F<-', 'X<-', 'a<F']);
  });

  it('削除を元に戻すと削除の前の記録に戻り、やり直すと同じ記録になる', () => {
    const ended = endHere(federation(), 'a', 1400);
    const command = deleteAllYears(ended, 'b');
    const deleted = command.execute(ended).state;
    const undone = command.undo(deleted).state;
    expect(undone.histories).toEqual(ended.histories);
    expect(command.redo(undone).state.histories).toEqual(deleted.histories);
  });

  it('削除の確認が言うこと（連邦は一部の年だけ存在しなくなる）は、確定の後の存在の差と同じ', () => {
    const ended = endHere(federation(), 'a', 1400);
    const { cascade } = forecastDeleteForRoot(ended, fid('b'));
    expect(cascade).toEqual({ autoRemovedIds: [], partlyRemoved: [{ featureId: fid('F'), remains: 'older' }] });
    const deleted = deleteAllYears(ended, 'b').execute(ended).state;
    expect(existsIn(ended, 'F')).toEqual(['1000-']);
    expect(existsIn(deleted, 'F')).toEqual(['1000-1400']);
  });

  it('連邦の上の連合 U も、記録を切らないので、a の終了年を消すと一緒に戻る', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    const root = project([
      history('U', [{ year: 1000, features: [aggregate('U', ['F'])], vertices: [] }]),
      history('F', [{ year: 1000, features: [aggregate('F', ['a', 'b'], 'U')], vertices: [] }]),
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    ]);
    const ended = endHere(root, 'a', 1400);
    const deleted = deleteAllYears(ended, 'b').execute(ended).state;
    expect([existsIn(deleted, 'F'), existsIn(deleted, 'U')]).toEqual([['1000-1400'], ['1000-1400']]);
    expectSaves(deleted);
    const restored = clearEnd(deleted, 'a');
    expect([existsIn(restored, 'F'), existsIn(restored, 'U')]).toEqual([['1000-'], ['1000-']]);
    expect(mapAt(restored, 1500)).toEqual(['F<U', 'U<-', 'a<F']);
    expectSaves(restored);
  });
});
