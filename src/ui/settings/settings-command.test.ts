// バグ狩り 2026-11-08-3 の 1-4: プロジェクト名・時間軸の範囲を変えた直後の Ctrl+Z は、設定を戻さず、
// その前の別の編集（地物の改名）を黙って戻した。プロジェクト設定の変更が取り消しの履歴に載って
// いなかった（載っていたのはパレットだけ）。FR-73「すべての編集操作」と、パレットを 1 手で戻せる
// ようにした所有者の裁定に揃えて、設定の板の［保存］1 回を取り消しの 1 手にする。
//
// App.tsx の確定の漏斗（recordCommand → 履歴 → 店の applyCommandResult / applyUndoRedoResult）を、
// 店と履歴だけで組み直して確かめる（palette-recolor-integration.test.ts と同じ組み方）。

import { describe, expect, it } from 'vitest';

import {
  createHistory,
  execute as historyExecute,
  undo as historyUndo,
  redo as historyRedo,
  type History,
} from '../../domain/command/history';
import type { Command } from '../../domain/command/index';
import { createGeoParams } from '../../domain/geo/geo-params';
import { projectsEqual, type DomainProject, type UiSettings } from '../../domain/persistence/index';
import { timePointYear } from '../../domain/time/time-point';

import { createPaletteChangeCommand } from '../coloring/palette-command';
import { maybeComposeAutoRecolor } from '../coloring/recolor-binding';
import {
  fromPersistedUiSettings,
  projectSettingsOfRoot,
  toPersistedUiSettings,
} from '../file-ops/ui-settings-bridge';
import { commandLabelJa } from '../shell/command-result';
import { createSessionStore, type SessionStore } from '../state/store';
import { DEFAULT_PROJECT_SETTINGS, type ProjectSettings } from '../state/settings';
import type { StoreApi } from 'zustand/vanilla';

import { createProjectSettingsChangeCommand } from './settings-command';

const T = timePointYear(2500);

function root(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40075, 0),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: toPersistedUiSettings(DEFAULT_PROJECT_SETTINGS),
  };
}

/** App.tsx の漏斗を店と履歴だけで組み直す。 */
function makeFunnel() {
  const store: StoreApi<SessionStore<DomainProject>> = createSessionStore<DomainProject>({
    initialDomain: root(),
    domainEquals: projectsEqual,
    readDomainProjectSettings: (d) =>
      d.uiSettings === undefined ? undefined : fromPersistedUiSettings(d.uiSettings),
    initial: { currentTime: T, projectSettings: DEFAULT_PROJECT_SETTINGS },
  });
  store.getState().markProjectSaved();
  let history: History<DomainProject> = createHistory(store.getState().domain);
  const materialize = (): UiSettings => toPersistedUiSettings(store.getState().projectSettings);
  const labels: string[] = [];

  const commit = (command: Command<DomainProject> | null): boolean => {
    if (command === null) return false;
    const wrapped = maybeComposeAutoRecolor(command, history.state, T);
    labels.push(commandLabelJa(wrapped.label));
    const step = historyExecute(history, wrapped);
    history = step.history;
    store.getState().applyCommandResult(step.history.state, step.result, undefined);
    return true;
  };
  const commitSettings = (patch: Partial<ProjectSettings>): boolean =>
    commit(
      createProjectSettingsChangeCommand(
        store.getState().domain,
        { ...store.getState().projectSettings, ...patch },
        materialize,
      ),
    );
  const undo = (): void => {
    const step = historyUndo(history);
    history = step.history;
    store.getState().applyUndoRedoResult(step.history.state, step.result, undefined);
  };
  const redo = (): void => {
    const step = historyRedo(history);
    history = step.history;
    store.getState().applyUndoRedoResult(step.history.state, step.result, undefined);
  };
  return { store, commit, commitSettings, undo, redo, labels, materialize };
}

describe('プロジェクト設定の変更は取り消しの 1 手（1-4）', () => {
  it('プロジェクト名を変えた直後の取り消しは、名前を戻し、その前の編集は戻さない', () => {
    const f = makeFunnel();
    // その前の編集（パレットの変更。取り消せる別の編集）。
    f.commit(
      createPaletteChangeCommand(
        f.store.getState().domain,
        { defaultPaletteTheme: 'ocean', customPalette: ['#112244'] },
        f.materialize,
      ),
    );
    expect(f.commitSettings({ projectName: '三回目の名前' })).toBe(true);
    expect(f.store.getState().projectSettings.projectName).toBe('三回目の名前');
    expect(f.store.getState().projectDirty).toBe(true);

    f.undo();
    expect(f.store.getState().projectSettings.projectName).toBe('');
    // その前の編集（パレット）は戻っていない。
    expect(f.store.getState().projectSettings.defaultPaletteTheme).toBe('ocean');

    f.redo();
    expect(f.store.getState().projectSettings.projectName).toBe('三回目の名前');
  });

  it('時間軸の範囲を変えて取り消すと、範囲と時間軸の端が元に戻る', () => {
    const f = makeFunnel();
    f.commitSettings({ timelineMinYear: 3000, timelineMaxYear: 5000 });
    let s = f.store.getState();
    expect(s.timelineMin).toEqual(timePointYear(3000));
    expect(s.timelineMax).toEqual(timePointYear(5000));
    expect(s.currentTime).toEqual(timePointYear(3000)); // 範囲の外だった 2500 年は丸まる

    f.undo();
    s = f.store.getState();
    expect(s.projectSettings.timelineMinYear).toBe(0);
    expect(s.projectSettings.timelineMaxYear).toBe(10000);
    expect(s.timelineMin).toEqual(timePointYear(0));
    expect(s.timelineMax).toEqual(timePointYear(10000));
  });

  it('保存した中身へ取り消しで戻ると、未保存の印が消える', () => {
    const f = makeFunnel();
    f.commitSettings({ projectName: '別名', zoomMax: 30 });
    expect(f.store.getState().projectDirty).toBe(true);
    f.undo();
    expect(f.store.getState().projectDirty).toBe(false);
  });

  it('何も変わらなければ命令を作らない（取り消しに空の 1 手を積まない）', () => {
    const f = makeFunnel();
    expect(f.commitSettings({})).toBe(false);
  });

  it('状態行と取り消しで言う操作名は「設定の変更」、パレットだけなら「配色の変更」', () => {
    const f = makeFunnel();
    f.commitSettings({ projectName: 'x' });
    f.commitSettings({ defaultPaletteTheme: 'ocean' });
    expect(f.labels).toEqual(['設定の変更', '配色の変更']);
  });
});

// バグ狩り 2026-11-08-4 の 1-4: 背景地図の差し替えも設定の変更と同じ 1 つの命令に入れる。
describe('背景地図の差し替えも取り消しの 1 手（4 回目の 1-4）', () => {
  const NEXT_MAP = {
    source: 'assets/basemap.img',
    meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
  };

  it('設定が変わっていなくても命令を作り、取り消しで元の参照へ戻り、やり直しで差し替えへ進む', () => {
    const f = makeFunnel();
    const before = f.store.getState().domain.baseMap;
    const command = createProjectSettingsChangeCommand(
      f.store.getState().domain,
      f.store.getState().projectSettings,
      f.materialize,
      NEXT_MAP,
    );
    expect(command).not.toBeNull();
    f.commit(command);
    expect(f.store.getState().domain.baseMap).toBe(NEXT_MAP);
    expect(f.labels).toEqual(['背景地図の差し替え']);
    expect(f.store.getState().projectDirty).toBe(true);

    f.undo();
    expect(f.store.getState().domain.baseMap).toBe(before);
    expect(f.store.getState().projectDirty).toBe(false);

    f.redo();
    expect(f.store.getState().domain.baseMap).toBe(NEXT_MAP);
  });

  it('設定の変更と同時でも 1 手で、操作名は「設定の変更」', () => {
    const f = makeFunnel();
    const before = f.store.getState().domain.baseMap;
    f.commit(
      createProjectSettingsChangeCommand(
        f.store.getState().domain,
        { ...f.store.getState().projectSettings, projectName: '同時' },
        f.materialize,
        NEXT_MAP,
      ),
    );
    expect(f.labels).toEqual(['設定の変更']);
    f.undo();
    expect(f.store.getState().domain.baseMap).toBe(before);
    expect(f.store.getState().projectSettings.projectName).toBe('');
  });
});

// GPT の審査（1-4）: ui の節を持たない有効なプロジェクトで名前だけ変えて取り消すと、取り消しの戻り先に
// 新しい uiSettings を足していたので、保存した中身（uiSettings 無し）と一致せず未保存の印が残った。
describe('ui の節を持たないプロジェクト（1-4）', () => {
  it('名前を変えて取り消すと、元の形（uiSettings 無し）へ戻り、未保存の印が消える', () => {
    const { uiSettings: _omit, ...noUi } = root();
    void _omit;
    const store: StoreApi<SessionStore<DomainProject>> = createSessionStore<DomainProject>({
      initialDomain: noUi,
      domainEquals: projectsEqual,
      readDomainProjectSettings: projectSettingsOfRoot,
      initial: { currentTime: T, projectSettings: DEFAULT_PROJECT_SETTINGS },
    });
    store.getState().markProjectSaved();
    let history: History<DomainProject> = createHistory(store.getState().domain);
    const command = createProjectSettingsChangeCommand(
      store.getState().domain,
      { ...DEFAULT_PROJECT_SETTINGS, projectName: '名前' },
      () => toPersistedUiSettings(store.getState().projectSettings),
    );
    const step = historyExecute(history, command!);
    history = step.history;
    store.getState().applyCommandResult(step.history.state, step.result, undefined);
    expect(store.getState().projectSettings.projectName).toBe('名前');
    expect(store.getState().projectDirty).toBe(true);

    const back = historyUndo(history);
    store.getState().applyUndoRedoResult(back.history.state, back.result, undefined);
    expect(back.history.state.uiSettings).toBeUndefined();
    expect(store.getState().projectSettings.projectName).toBe('');
    expect(store.getState().projectDirty).toBe(false);
  });
});
