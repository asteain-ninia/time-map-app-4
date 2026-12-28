// 下位領域が全部よそへ移った後の年にも記録の残る国を、その前の年に、1 枚の面（末端地物）の下へ所属変更する。
// 国が存在しない年の行き先は、1 枚の面のまま変わらない（`docs/技術方針.md` §6.19）。直す前は、記録だけがある国を
// 下位領域に数え、行き先をその年からも集約地物と直轄領に作り替えていた。
//
// 確定は画面と同じ道（提案 → 本物の束ね）を通す。最後の 1 本は、所属変更の道具・確認の画面・保存・開き直しまで App を通す。
//
//   npx vitest run src/ui/reparent/move-absent-aggregate.test.tsx

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { parentCreate, parentExisting, parentNone } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf } from '../../domain/feature';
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
import type { DomainRoot } from '../consistency-context';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { buildEmptyProject } from '../file-ops/save-context';
import { loadedResponse, mountApp } from '../fixtures-app-bench';
import { featuresAt } from '../live-lookup';
import { buildDeleteAnchorIntent } from '../property/index';
import { COMMAND_ID } from '../shell/commands';
import type { SessionStore } from '../state/store';

import { commitMove } from './fixtures-commit-move';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('../state/store', async (importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const project = (histories: DomainProject['histories']): DomainProject => ({ ...buildEmptyProject(), histories });

const a = leafTile('A', 0, 0, 10, 10, 'M');
const face = leafTile('P', 10, 0, 10, 10, undefined, [a]);
const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
const x = leafTile('X', 20, 0, 10, 10, undefined, [face]);
const always = (id: string, t: typeof a) => history(id, [{ year: 1000, features: [t.feature], vertices: t.vertices }]);
const nation = () => history('M', [{ year: 1000, features: [aggregate('M')], vertices: [] }]);

/** 国 M のただ 1 つの州 A が 1500 年に最上位へ移った記録に、`others` を足したもの。M は 1500 年から存在しない。 */
function emptiedNation(others: DomainProject['histories']): DomainProject {
  return commitMove(project([nation(), always('A', a), ...others]), Y(1500), [fid('A')], parentNone);
}

/**
 * その年に存在する地物を「id:種類^読まれる上位領域」の形式で並べ替えた配列（直轄領は「直轄領^上位領域」、新しく
 * 作られた集約地物は「新」）。
 */
function standing(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  const known = new Set(['M', 'A', 'P', 'B', 'X']);
  const nameOf = (id: string): string => (known.has(id) ? id : '新');
  return features
    .map((f) => {
      const parent = f.parentId !== undefined && ids.has(f.parentId) ? nameOf(String(f.parentId)) : '-';
      return isDirectDomainLeaf(f) ? `直轄領^${parent}` : `${nameOf(String(f.id))}:${f.kind}^${parent}`;
    })
    .sort();
}

function reopened(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  return manifestToProject(parsed.manifest);
}

/** データ整合性チェックも保存の前の確認も何も言わず、保存して開き直しても同じ。 */
function expectClean(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
  const again = reopened(root);
  expect(checkConsistency(again, calendar).inconsistencies).toEqual([]);
  expect(projectsEqual(again, root)).toBe(true);
}

const FACE_ALONE = ['A:leaf^-', 'P:leaf^-'];

describe('下位領域が居なくなった後の年にも記録の残る国を、前の年に 1 枚の面の下へ移す', () => {
  it('行き先は、国が存在する間だけ集約地物と直轄領になり、国が存在しない年は 1 枚の面のまま', () => {
    const root = emptiedNation([always('P', face)]);
    const next = commitMove(root, Y(1000), [fid('M')], parentExisting(fid('P')));
    expect(standing(next, 1400)).toEqual(['A:leaf^M', 'M:aggregate^P', 'P:aggregate^-', '直轄領^P'].sort());
    expect(standing(next, 1500)).toEqual(FACE_ALONE);
    expect(standing(next, 1900)).toEqual(FACE_ALONE);
    expectClean(next);
  });

  it('行き先が途中の年から 1 枚の面に戻る集約地物でも、国が存在しない年は 1 枚の面のまま', () => {
    const root = emptiedNation([
      history('P', [
        { year: 1000, features: [aggregate('P')], vertices: [] },
        { year: 1500, features: [face.feature], vertices: face.vertices },
      ]),
      history('B', [{ year: 1000, end: 1500, features: [b.feature], vertices: b.vertices }]),
    ]);
    const next = commitMove(root, Y(1000), [fid('M')], parentExisting(fid('P')));
    expect(standing(next, 1400)).toEqual(['A:leaf^M', 'B:leaf^P', 'M:aggregate^P', 'P:aggregate^-']);
    expect(standing(next, 1500)).toEqual(FACE_ALONE);
    expectClean(next);
  });

  it.each([
    ['国を', 'M', ['A:leaf^M', 'M:aggregate^新']],
    ['州を', 'A', ['A:leaf^新']],
  ])('%s、1 枚の面の下に新しく作る上位領域へ移しても、新しい上位領域が存在しない年は 1 枚の面のまま', (_what, target, moved) => {
    const root = emptiedNation([always('P', face)]);
    const next = commitMove(root, Y(1000), [fid(target)], parentCreate({ name: '新しい国' }, parentExisting(fid('P'))));
    expect(standing(next, 1400)).toEqual([...moved, 'P:aggregate^-', '新:aggregate^P', '直轄領^P'].sort());
    expect(standing(next, 1500)).toEqual(FACE_ALONE);
    expectClean(next);
  });

  it('国の存在しない年が途中だけなら、その間だけ 1 枚の面のまま', () => {
    const root = commitMove(emptiedNation([always('P', face)]), Y(1800), [fid('A')], parentExisting(fid('M')));
    const next = commitMove(root, Y(1000), [fid('M')], parentExisting(fid('P')), CARRY_ACROSS_ABSENCE.Carry);
    const under = ['A:leaf^M', 'M:aggregate^P', 'P:aggregate^-', '直轄領^P'].sort();
    expect(standing(next, 1400)).toEqual(under);
    expect(standing(next, 1600)).toEqual(FACE_ALONE);
    expect(standing(next, 1800)).toEqual(under);
    expectClean(next);
  });

  it('一緒に移した地物が行き先の下に居続ける年は、国の記録を切らない（州を戻すと、国も行き先の下に存在する）', () => {
    const root = emptiedNation([always('P', face), always('X', x)]);
    const next = commitMove(root, Y(1000), [fid('M'), fid('X')], parentExisting(fid('P')));
    expect(standing(next, 1600)).toEqual(['A:leaf^-', 'P:aggregate^-', 'X:leaf^P', '直轄領^P'].sort());
    const left = next.histories.find((h) => h.featureId === fid('A'))!.series.entries.find((e) => e.start.year === 1500)!;
    const begun = createLiveIntervalBinding({ getRoot: () => next as DomainRoot }).start(buildDeleteAnchorIntent(fid('A'), left.anchor.id));
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.Committed) throw new Error('歴史の錨を削除できない');
    expect(standing(begun.result.state, 1600)).toEqual(['A:leaf^M', 'M:aggregate^P', 'P:aggregate^-', 'X:leaf^P', '直轄領^P'].sort());
    expectClean(begun.result.state);
  });

  it('App で移すと、国の 1500 年の記録を削除すると予告し、保存して開き直しても行き先は 1500 年から 1 枚の面のまま', async () => {
    const saved: ReturnType<typeof serialize>[] = [];
    // 国の 1500 年の歴史の錨は、すぐ前と中身が同じ。移した後は 1200 年の記録と同じ中身になる。
    const start = emptiedNation([always('P', face)]);
    const twice = history('M', [1000, 1500].map((year) => ({ year, features: [aggregate('M')], vertices: [] })));
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      { ...start, histories: start.histories.map((h) => (h.featureId === fid('M') ? twice : h)) },
      (bench) => {
        const capture = async ({ manifest }: Parameters<typeof bench.api.save>[0]) => {
          saved.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' } as const;
        };
        Object.assign(bench.api, { save: capture, saveAs: capture });
      },
    );
    await app.moveTo(1200);
    await app.click('mode-view');
    await app.click('ledger-mark-M');
    await app.click('tool-edit.reparent');
    await app.click('reparent-confirm');
    await app.click('reparent-parent-existing-pick-item-P');
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    expect(app.text('reparent-preview')).toContain('「agg-M」から1500年の記録を削除します。');
    expect(app.text('reparent-preview')).not.toContain('より新しい記録');
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    const moved = app.store.getState().domain;
    expect(standing(moved, 1400)).toEqual(['A:leaf^M', 'M:aggregate^P', 'P:aggregate^-', '直轄領^P'].sort());
    expect(standing(moved, 1500)).toEqual(FACE_ALONE);

    await app.click('menu-file');
    const saveItem = screen.getByTestId('menu-items-file').querySelector(`[data-command="${COMMAND_ID.FileSave}"]`);
    act(() => { fireEvent.click(saveItem!); });
    await app.flush();
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-dialog') || saved.length > 0).toBe(true));
    expect(app.has('pre-save-dialog')).toBe(false);
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    await waitFor(() => expect(saved).toHaveLength(1));
    app.api.next = async () => ({ ...loadedResponse(moved), manifest: saved[0]! });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(app.has('repair-dialog') || app.store.getState().domain !== moved).toBe(true));
    expect(app.has('repair-dialog')).toBe(false);
    const again = app.store.getState().domain;
    expect(standing(again, 1500)).toEqual(FACE_ALONE);
    expectClean(again);
  });
});
