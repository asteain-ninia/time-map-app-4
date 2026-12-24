// 連合 P の下に、下位領域が無くてその年に存在しない国 R・Q が居る記録で、所属変更・合体（結合）を確定する（問 2 の段
// Q2-11a の審査の探針 2026-12-13）。不在の材料は読み込んだ記録として手で組む（下位領域の空の記録が延びる形。
// 画面の編集で最後の外周と歴史の錨を削除すると、B355(1) で上位領域もその間だけ切れるので不在材料にはならない。
// その形は末尾の検査で固定する。手で組んだ記録の形は `reparent/absent-destination.test.tsx`・
// `merge/merge-absent-parent.test.tsx`）。
//
//   npx vitest run src/ui/absent-aggregate-confirm.test.tsx

import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { featuresWithDestination } from '../domain/affiliation/candidates';
import {
  CREATE_TERMINAL,
  parentCreateWithTerminal,
  parentExisting,
  type ParentDecision,
} from '../domain/affiliation/decision';
import { CARRY_DESTINATION } from '../domain/affiliation/parent-carry';
import { createHistory, execute, redo, undo, type Command } from '../domain/command/index';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { leafTile } from '../domain/deletion/fixtures';
import { existenceIntervals } from '../domain/hierarchy/existence';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type ShapeToolIdPorts } from '../domain/ids';
import { propertyInherit } from '../domain/merge/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';

import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveEditBinding,
  createLiveMergeBinding,
} from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { VanishApp, F, Y, aggOf, calendar, hist, issues, preSave, project, reopen, childIdsAt, starts } from './fixtures-vanish-shape';
import { featuresAt, liveExistenceIndex, recordedFeaturesAt, verticesAt } from './live-lookup';
import { useMergeTool } from './merge/useMergeTool';
import { reparentCarryNotice } from './reparent/carry-notice';
import { useReparentTool } from './reparent/useReparentTool';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { mergeParentAbsenceNotice } from './shell/parent-absence-notice';
import { createSessionStore, TIME_CHANGE_SOURCE } from './state/store';

function vacancy(multiple: boolean, bounded = false, remove = true, aLongitude = 50) {
  const f = leafTile('F', 0, 0, 5, 5, 'R');
  const g = leafTile('G', 10, 0, 5, 5, 'R');
  const h = leafTile('H', 20, 0, 5, 5, 'Q');
  const j = leafTile('J', 30, 0, 5, 5, 'Q');
  const s = leafTile('S', 40, 0, 5, 5, 'P');
  const a = leafTile('A', aLongitude, 0, 5, 5);
  const b = leafTile('B', aLongitude + 5, 0, 5, 5, undefined, [a]);
  const end = bounded ? { end: 2800 } : {};
  const app = new VanishApp(project([
    hist('P', [
      { year: 1000, features: [aggOf('P', multiple ? ['R', 'Q', 'S'] : ['R', 'S'])], vertices: [] },
      ...(bounded ? [{ year: 2800, features: [aggOf('P', ['S'])], vertices: [] }] : []),
    ]),
    hist('R', [
      { year: 1000, features: [aggOf('R', ['F'], 'P')], vertices: [] },
      ...(remove ? [{ year: 1500, features: [aggOf('R', [], 'P')], vertices: [] }] : []),
      { year: 2500, ...(remove ? {} : end), features: [aggOf('R', remove ? ['G'] : ['F', 'G'], 'P')], vertices: [] },
      ...(remove ? [{ year: 2700, ...end, features: [aggOf('R', ['F', 'G'], 'P')], vertices: [] }] : []),
    ]),
    hist('F', remove
      ? [
          { year: 1000, features: [f.feature], vertices: f.vertices },
          { year: 1500, features: [], vertices: [] },
          { year: 2700, ...end, features: [f.feature], vertices: f.vertices },
        ]
      : [1000, 1500, 2000, 2700].map((year) => ({
          year, ...(year === 2700 ? end : {}), features: [f.feature], vertices: f.vertices,
        }))),
    hist('G', [{ year: 2500, ...end, features: [g.feature], vertices: g.vertices }]),
    ...(multiple ? [
      hist('Q', [
        { year: 1000, features: [aggOf('Q', ['H'], 'P')], vertices: [] },
        ...(remove ? [{ year: 1500, features: [aggOf('Q', [], 'P')], vertices: [] }] : []),
        { year: 2500, features: [aggOf('Q', remove ? ['J'] : ['H', 'J'], 'P')], vertices: [] },
        ...(remove ? [{ year: 2700, features: [aggOf('Q', ['H', 'J'], 'P')], vertices: [] }] : []),
      ]),
      hist('H', remove
        ? [
            { year: 1000, features: [h.feature], vertices: h.vertices },
            { year: 1500, features: [], vertices: [] },
            { year: 2700, features: [h.feature], vertices: h.vertices },
          ]
        : [1000, 1500, 2000, 2700].map((year) => ({ year, features: [h.feature], vertices: h.vertices }))),
      hist('J', [{ year: 2500, features: [j.feature], vertices: j.vertices }]),
    ] : []),
    hist('S', [{ year: 1000, features: [s.feature], vertices: s.vertices }]),
    hist('A', [{ year: 1000, ...(bounded ? { end: 2300 } : {}), features: [a.feature], vertices: a.vertices }]),
    hist('B', [{ year: 1000, ...(bounded ? { end: 2400 } : {}), features: [b.feature], vertices: b.vertices }]),
  ]));
  expect(issues(app.root), '読み込みの検査（編集前）').toEqual([]);
  if (!remove) return app.root;
  expect(issues(reopen(app.root)), '読み込みの検査（不在材料）').toEqual([]);
  expect(preSave(app.root), '保存前の検査').toEqual([]);
  for (const id of multiple ? ['R', 'Q'] : ['R']) {
    expect(recordedFeaturesAt(app.root, Y(2100)).map((feature) => feature.id)).toContain(F(id));
    expect(featuresAt(app.root, Y(2100)).map((feature) => feature.id)).not.toContain(F(id));
    expect(featuresAt(app.root, Y(2500)).map((feature) => feature.id)).toContain(F(id));
  }
  return app.root;
}

it('下位領域の空の記録が延びる不在材料は、検査を通る', () => {
  const root = vacancy(true);
  expect(childIdsAt(root, 'P', 2100)).toEqual(expect.arrayContaining(['R', 'Q', 'S']));
  vacancy(false, true);
});

const viewedYear = Y(2100);

function move(root: DomainRoot, decision: ParentDecision, useRecorded = true, at = viewedYear, targetId = F('A')) {
  const live = createLiveAffiliationBinding({ getRoot: () => root });
  let committed: DomainRoot | undefined;
  let command: Command<DomainRoot> | undefined;
  const tool = renderHook(() => useReparentTool<DomainRoot>({
    resolveFeatures: () => featuresAt(root, at),
    ...(useRecorded ? { resolveRecordedFeatures: () => recordedFeaturesAt(root, at) } : {}),
    resolveStore: () => verticesAt(root, at),
    resolveReservedIds: () => collectRawIds(root),
    anchorTime: () => at,
    startProcess: (proposal) => {
      const result = live.startProcess(proposal);
      if (result.status === PROCESS_STATUS.Committed) {
        committed = result.state;
        command = result.command;
      }
      return result;
    },
  }));
  act(() => tool.result.current.start());
  act(() => tool.result.current.setTargets([targetId]));
  act(() => { tool.result.current.confirmWith(decision); });
  const message = tool.result.current.message;
  tool.unmount();
  return { committed, command, message };
}

function merge(root: DomainRoot, useRecorded = true, destination = F('R'), at = viewedYear) {
  let n = 0;
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId('merge-result-' + String(++n)),
    nextVertexId: () => asVertexId('merge-vertex-' + String(++n)),
    nextRingId: () => asRingId('merge-ring-' + String(++n)),
  };
  const live = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  let committed: DomainRoot | undefined;
  const tool = renderHook(() => useMergeTool<DomainRoot>({
    resolveFeatures: () => featuresAt(root, at),
    ...(useRecorded ? { resolveRecordedFeatures: () => recordedFeaturesAt(root, at) } : {}),
    resolveStore: () => verticesAt(root, at),
    anchorTime: () => at,
    ids,
    startProcess: (proposal) => {
      const result = live.startProcess(proposal);
      if (result.status === PROCESS_STATUS.Committed) committed = result.state;
      return result;
    },
  }));
  act(() => tool.result.current.start());
  act(() => tool.result.current.toggleTarget(F('A')));
  act(() => tool.result.current.toggleTarget(F('B')));
  act(() => tool.result.current.confirm());
  const candidates = tool.result.current.parentCandidates;
  act(() => tool.result.current.confirmWith(parentExisting(destination), propertyInherit(F('A'))));
  const message = tool.result.current.message;
  tool.unmount();
  return { committed, candidates, message };
}

it.each(['所属変更', '新しい上位領域を作る', '結合'] as const)('%s で連合の記録を壊さない', (operation) => {
  const root = vacancy(true);
  const p = F('P'); const q = F('Q'); const r = F('R');
  expect(childIdsAt(root, String(p), 2100)).toEqual(expect.arrayContaining([r, q, F('S')]));
  const execute = (useRecorded: boolean) => operation === '結合' ? merge(root, useRecorded, r) : move(root, operation === '所属変更'
    ? parentExisting(r)
    : parentCreateWithTerminal({ name: '新しい州' }, { kind: CREATE_TERMINAL.ExistingTop, topId: r }), useRecorded);
  expect(execute(false).committed).toBeUndefined();
  const { committed, message } = execute(true);
  expect(message).toBeNull();
  if (committed === undefined) throw new Error('確定できなかった');
  const diagnostics = issues(reopen(committed)).map((line) => line.replace(String(p), 'P').replace(String(q), 'Q'));
  expect(diagnostics, '確定後の読み込みの検査').toEqual([]);
  expect(starts(committed, String(p)), '連合の歴史の錨').toEqual(starts(root, String(p)));
});

it.each(['R', 'P'])('%s へ移すとき、選んでいない国 Q が再び現れることを予告しない', (parentId) => {
  const root = vacancy(true);
  const destination = { kind: CARRY_DESTINATION.Existing, parentId: F(parentId) } as const;
  const features = featuresWithDestination(
    featuresAt(root, viewedYear),
    recordedFeaturesAt(root, viewedYear),
    F(parentId),
  );
  const lines = reparentCarryNotice(root.histories, features, [F('A')], destination, viewedYear, calendar);
  expect(lines.join('\n')).not.toContain('Qの名');
  const { committed } = move(root, parentExisting(F(parentId)));
  const historyOfQ = (state: DomainRoot | undefined) => state?.histories.find((h) => h.featureId === F('Q'));
  expect(historyOfQ(committed)).toBe(historyOfQ(root));
});

it.each([
  ['R が 2100 年に存在しない', true],
  ['R が 2100 年に存在する', false],
] as const)('%s: 対象が 2400 年までに全部終わる結合では、R が 2800 年に終わっても、結果が最上位になると予告しない', (_label, remove) => {
  const root = vacancy(false, true, remove);
  const { committed, candidates, message } = merge(root);
  expect(candidates).toContainEqual({ featureId: F('R'), displayName: 'Rの名', absent: remove });
  expect(message).toBeNull();
  if (committed === undefined) throw new Error('結合を確定できなかった');
  const result = featuresAt(committed, viewedYear).find((f) => String(f.id).startsWith('merge-result-'));
  expect(result?.parentId).toBe(F('R'));
  expect(featuresAt(committed, Y(2399)).map((f) => f.id)).toContain(result?.id);
  expect(featuresAt(committed, Y(2400)).map((f) => f.id)).not.toContain(result?.id);
  const notice = (targets: readonly FeatureId[]) =>
    mergeParentAbsenceNotice(root.histories, F('R'), 'Rの名', viewedYear, targets, calendar, liveExistenceIndex(root));
  expect(notice([F('A'), F('B')])).toBeNull();
  // 終わらない地物 S も結ぶなら、結果は R より長く続くので言う。
  expect(notice([F('A'), F('S')])).toContain('2800年で終了して');
});

it('確定、取り消し、やり直し、年の移動と別のファイルで地物と頂点と存在する期間をその都度読み直す', () => {
  const root = vacancy(false);
  const { committed, command } = move(root, parentExisting(F('R')));
  if (committed === undefined || command === undefined) throw new Error('所属変更を確定できなかった');
  function verify(state: DomainRoot, year: number, rExists: boolean, aInR: boolean, aLongitude = 50) {
    const time = Y(year);
    expect(recordedFeaturesAt(state, time).map((f) => f.id)).toContain(F('R'));
    expect(featuresAt(state, time).some((f) => f.id === F('R'))).toBe(rExists);
    expect(featuresAt(state, time).find((f) => f.id === F('A'))?.parentId).toBe(aInR ? F('R') : undefined);
    const vertices = verticesAt(state, time).byId;
    expect(vertices.get(asVertexId('v-A-0'))?.coordinate.lon).toBe(aLongitude);
    expect(vertices.has(asVertexId('v-G-0'))).toBe(year >= 2500);
  }
  const store = createSessionStore<DomainRoot>({ initialDomain: root });
  const read = () => store.getState().domain;
  function jump(year: number) {
    store.getState().setCurrentTime(Y(year), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().currentTime.year).toBe(year);
  }
  const beforeIndex = liveExistenceIndex(root);
  jump(2100);
  verify(read(), 2100, false, false);
  const applied = execute(createHistory(root), command);
  store.getState().applyCommandResult(applied.history.state, applied.result);
  verify(read(), 2100, true, true);
  expect(liveExistenceIndex(committed)).not.toBe(beforeIndex);
  expect(existenceIntervals(liveExistenceIndex(committed), F('R')).map((iv) => iv.start.year)).toContain(2100);
  const undone = undo(applied.history);
  store.getState().applyUndoRedoResult(undone.history.state, undone.result);
  verify(read(), 2100, false, false);
  expect(liveExistenceIndex(read())).toBe(beforeIndex);
  const redone = redo(undone.history);
  store.getState().applyUndoRedoResult(redone.history.state, redone.result);
  verify(read(), 2100, true, true);
  jump(2050);
  verify(read(), 2050, false, false);
  jump(2500);
  verify(read(), 2500, true, true);
  const opened = reopen(vacancy(false, false, true, 70));
  store.getState().reflectLoadedProject(opened, {});
  jump(2100);
  verify(read(), 2100, false, false, 70);
  expect(liveExistenceIndex(opened)).not.toBe(beforeIndex);
  expect(existenceIntervals(liveExistenceIndex(opened), F('R')).map((iv) => iv.start.year)).not.toContain(2100);
  expect(starts(redone.history.state, 'P')).toEqual(starts(root, 'P'));
});

function drawAndEditMaterial() {
  let root = project([]);
  const access = { getRoot: () => root };
  const add = createLiveAddBinding(access);
  const makeAnchor = createLiveEditBinding(access, UI_COMMAND_LABEL.CreateAnchor);
  for (const [id, x] of [['F', 0], ['G', 10], ['H', 20], ['J', 30], ['S', 40], ['A', 50], ['B', 55]] as const) {
    const a = leafTile('A', 50, 0, 5, 5);
    const tile = leafTile(id, x, 0, 5, 5, undefined, id === 'B' ? [a] : []);
    const result = add.startProcess(createEditProposal(F(id), Y(id === 'G' || id === 'J' ? 2500 : 1000), {
      ...tile,
      sharedCandidateIds: new Map(),
    }));
    expect(result.status, '面を描く ' + id).toBe(PROCESS_STATUS.Committed);
    if (result.status === PROCESS_STATUS.Committed) root = result.state;
  }
  function reparent(targetId: FeatureId, year: number, decision: ParentDecision): FeatureId {
    const { committed, message } = move(root, decision, false, Y(year), targetId);
    expect(message, '所属を変更する ' + String(targetId)).toBeNull();
    if (committed === undefined) throw new Error('所属変更を確定できなかった');
    root = committed;
    const parentId = featuresAt(root, Y(year)).find((f) => f.id === targetId)?.parentId;
    if (parentId === undefined) throw new Error('上位領域が無い');
    return parentId;
  }
  const p = reparent(F('S'), 1000, parentCreateWithTerminal({ name: '連合 P' }, { kind: CREATE_TERMINAL.NewTop }));
  const r = reparent(F('F'), 1000, parentCreateWithTerminal({ name: '国 R' }, { kind: CREATE_TERMINAL.ExistingTop, topId: p }));
  const q = reparent(F('H'), 1000, parentCreateWithTerminal({ name: '国 Q' }, { kind: CREATE_TERMINAL.ExistingTop, topId: p }));
  reparent(F('G'), 2500, parentExisting(r));
  reparent(F('J'), 2500, parentExisting(q));
  for (const id of ['F', 'H']) {
    for (const year of [1500, 2000, 2700]) {
      const f = featuresAt(root, Y(year)).find((feature) => feature.id === F(id));
      if (f === undefined) throw new Error('地物が無い');
      const result = makeAnchor.startProcess(createEditProposal(F(id), Y(year), { feature: f, vertices: [] }));
      expect(result.status, 'この年に歴史の錨を作成 ' + id + ':' + String(year)).toBe(PROCESS_STATUS.Committed);
      if (result.status === PROCESS_STATUS.Committed) root = result.state;
    }
  }

  const pStartsBefore = starts(root, String(p));
  const app = new VanishApp(root);
  for (const id of ['F', 'H']) {
    expect(app.deleteLastOuter(id, 1500)).toBe('committed');
    expect(app.deleteAnchor(id, 2000)).toBe('committed');
  }
  expect(issues(reopen(app.root)), '画面の編集だけで作った材料を開き直す').toEqual([]);
  expect(preSave(app.root)).toEqual([]);
  // B355(1): 最後の外周と後の歴史の錨を削除すると、下位領域を全て失う国 R・Q も
  // その間だけ切れる（記録にも残らない）。不在材料は読み込んだ記録でしか生まれない。
  expect(recordedFeaturesAt(app.root, viewedYear).map((f) => f.id)).not.toContain(r);
  expect(recordedFeaturesAt(app.root, viewedYear).map((f) => f.id)).not.toContain(q);
  expect(featuresAt(app.root, viewedYear).map((f) => f.id)).not.toContain(r);
  expect(featuresAt(app.root, viewedYear).map((f) => f.id)).not.toContain(q);
  // 別の下位領域が入る 2500 年からは戻る。
  expect(featuresAt(app.root, Y(2500)).map((f) => f.id)).toContain(r);
  expect(featuresAt(app.root, Y(2500)).map((f) => f.id)).toContain(q);
  return { root: app.root, p, q, r, pStartsBefore };
}

it('面の追加から画面と同じ確定処理で作った材料では、国が切れても連合に余計な歴史の錨を作らない', () => {
  const { root, p, pStartsBefore } = drawAndEditMaterial();
  // 国 R・Q が切れる年と戻る年で、連合 P の下位領域の一覧が変わる錨が入る。
  expect(pStartsBefore).toEqual(['1000']);
  expect(starts(root, String(p)), '連合 P の歴史の錨').toEqual(['1000', '1500', '2500']);
});

it('B362: その年に存在しない集約地物の下へ面を追加すると、その年から存在する', () => {
  const root = vacancy(false);
  const add = createLiveAddBinding({ getRoot: () => root });
  const tile = leafTile('N', 60, 0, 5, 5, 'R');
  const result = add.startProcess(createEditProposal(F('N'), viewedYear, {
    ...tile,
    sharedCandidateIds: new Map(),
  }));
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) return;
  const after = result.state;
  expect(featuresAt(after, viewedYear).map((f) => f.id)).toContain(F('R'));
  expect(featuresAt(after, viewedYear).find((f) => f.id === F('N'))?.parentId).toBe(F('R'));
  expect(childIdsAt(after, 'R', 2100)).toContain('N');
  expect(issues(reopen(after)), '開き直しの検査').toEqual([]);
  expect(preSave(after), '保存前の検査').toEqual([]);
});
