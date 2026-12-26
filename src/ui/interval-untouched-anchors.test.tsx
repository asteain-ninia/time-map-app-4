// 存続期間の編集は、編集した歴史の錨だけを変える。下位領域や、利用者がほかの年に作った歴史の錨には影響しない。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../domain/affiliation/decision';
import { resolveAt } from '../domain/anchor-series';
import { createEditProposal } from '../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asRingId, asVertexId, type AnchorId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import type { DomainProject } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y } from '../domain/time/time-point';
import { createLiveEditBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';
import { buildEmptyProject } from './file-ops/save-context';
import { withName } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { buildEndHereIntent, buildSetEndIntent } from './property/index';
import { startMove } from './reparent/fixtures-commit-move';

const calendar = getCalendar('gregorian');
const access = (root: DomainProject) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId('v-new'),
  nextRingId: () => asRingId('r-new'),
});

function anchorAt(root: DomainProject, id: string, year: number): AnchorId {
  const found = resolveAt(root.histories.find((h) => h.featureId === fid(id))!.series, Y(year), calendar);
  if (found.kind !== 'present') throw new Error(`${id}: ${String(year)} 年に歴史の錨が無い`);
  return found.entry.anchor.id;
}

function edit(root: DomainProject, intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0]): DomainProject {
  const started = createLiveIntervalBinding(access(root)).start(intent);
  if (!started.ok) throw new Error(`始められない: ${JSON.stringify(started)}`);
  if (started.result.status !== 'committed') throw new Error(`確定しない: ${started.result.status}`);
  return started.result.state;
}
const endHere = (root: DomainProject, id: string, year: number): DomainProject =>
  edit(root, buildEndHereIntent(fid(id), anchorAt(root, id, year), Y(year)));
const writeEnd = (root: DomainProject, id: string, anchorYear: number, end: number | null): DomainProject =>
  edit(root, buildSetEndIntent(fid(id), anchorAt(root, id, anchorYear), end === null ? null : Y(end)));

const recordOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id));
const yearsOf = (root: DomainProject, id: string) =>
  existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map((iv) => [iv.start.year, iv.end?.year ?? null]);

describe('国を終わらせてから終了年を消す', () => {
  /** 国 P（州 a・b）と国 Q（州 q）。a は 1300 年に Q へ移り、その後 Q が全部の年から消えて、1300 年から最上位にある。 */
  function released(): DomainProject {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 20, 0, 10, 10, 'P');
    const q = leafTile('q', 40, 0, 10, 10, 'Q');
    const start: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
        history('Q', [{ year: 1000, features: [aggregate('Q')], vertices: [] }]),
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
        history('q', [{ year: 1000, features: [q.feature], vertices: q.vertices }]),
      ],
    };
    const moved = startMove(start, Y(1300), [fid('a')], parentExisting(fid('Q')));
    if (moved.status !== 'committed') throw new Error(`移せない: ${moved.status}`);
    const removal = tryCreateDeleteFeatureCommandForRoot(moved.state, fid('Q'));
    if (removal.kind !== 'ready') throw new Error('削除できない');
    return removal.command.execute(moved.state).state;
  }

  it.each([1200, 1300, 1400])('B720: P を %i 年で終わらせて終了年を消すと、1300 年から最上位にある州も含めて元の記録に戻る', (year) => {
    const root = released();
    expect(featureByIdAt(root, Y(1300), fid('a'))?.parentId).toBeUndefined();
    const back = writeEnd(endHere(root, 'P', year), 'P', 1000, null);
    expect(back.histories).toEqual(root.histories);
  });

  it.each([1700, 1800])('国が 1700 年に終わった後、%i 年に名前を直した直轄領は、国の終了年を消しても最上位のまま残る', (year) => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const d = leafTile('D', 20, 0, 10, 10, 'P');
    const domain: Feature = { ...withName(d.feature, 'ピー 直轄領'), directDomain: true };
    const start: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('P', [{ year: 1000, end: 1700, features: [withName(aggregate('P'), 'ピー')], vertices: [] }]),
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('D', [{ year: 1000, features: [domain], vertices: d.vertices }]),
      ],
    };
    const shown = featureByIdAt(start, Y(year), fid('D'))!;
    const renamed = createLiveEditBinding(access(start), '名前').startProcess(
      createEditProposal(fid('D'), Y(year), { feature: withName(shown, '旧領'), vertices: d.vertices }),
    );
    if (renamed.status !== 'committed') throw new Error(`直せない: ${renamed.status}`);
    const back = writeEnd(renamed.state, 'P', 1000, null);
    const at = featureByIdAt(back, Y(1900), fid('D'));
    expect([at?.attributes.name, at?.parentId, at?.kind === 'leaf' ? at.directDomain : null]).toEqual(['旧領', undefined, undefined]);
    expect(recordOf(back, 'D')).toEqual(recordOf(renamed.state, 'D'));
  });
});

describe('集約地物の歴史の錨に終了年を書く', () => {
  it('B721: 利用者が後の年に作った歴史の錨は、国が存在しない年にあって中身が同じでも消えない', () => {
    const c = leafTile('c', 0, 0, 10, 10, 'P');
    const start: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
        history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
      ],
    };
    const created = createLiveEditBinding(access(start), '歴史の錨を作成').startProcess(
      createEditProposal(fid('P'), Y(1500), { feature: featureByIdAt(start, Y(1500), fid('P'))!, vertices: [] }),
    );
    if (created.status !== 'committed') throw new Error(`作成できない: ${created.status}`);
    const ended = endHere(created.state, 'c', 1400);
    const cut = writeEnd(ended, 'P', 1000, 1200);
    expect(recordOf(cut, 'P')!.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[1000, 1200], [1500, null]]);
    expect(recordOf(cut, 'P')!.series.entries[1]).toEqual(recordOf(created.state, 'P')!.series.entries[1]);
    expect(yearsOf(cut, 'P')).toEqual([[1000, 1200]]);
    // 州の終了年を消すと、書いた終了年と、1500 年の歴史の錨のとおりに存在する。
    const back = writeEnd(cut, 'c', 1000, null);
    expect(yearsOf(back, 'P')).toEqual([[1000, 1200], [1500, null]]);
    expect(checkConsistency(back, calendar).inconsistencies).toEqual([]);
  });
});
