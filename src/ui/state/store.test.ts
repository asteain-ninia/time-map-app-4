// 存在の判定にはテスト用の実装を注入する。再実装していないことを確認する（受け入れ基準 3 / 5、
// 単一の情報源）。

import { describe, expect, it, vi } from 'vitest';

import { createCommandResult } from '../../domain/command/result';
import { asAnchorId, asFeatureId, asVertexId, type FeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';

import type { ExistenceResolver } from './existence';
import type { DisplayGrabbabilityResolver } from './grabbability';
import {
  APP_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
  SETTINGS_SCOPE,
  classifySettingKey,
  DEFAULT_APP_SETTINGS,
  DEFAULT_PROJECT_SETTINGS,
} from './settings';
import { EDIT_MODE, asToolId, type EditMode, type ToolId } from './session';
import { ALL_TOOLS, TOOL_ID, modeForTool, toolShowsVertexHandles } from '../shell/tools';
import {
  FEATURE_KIND_AXIS,
  KIND_LABEL_TOGGLE,
  LEDGER_MODE,
} from '../discovery/index';
import { EMPTY_HIT, IDLE_TRANSIENT, addVertices, replaceVertices, toggleVertex } from '../../domain/selection';
import { POINTER_PHASE, withTransient } from '../../domain/selection/state';
// A5 の結合テストで「その mode だと地図の左クリックがどこへ行くか」まで確認するため、U40 の振り分け
// 処理（同じ 1 本）を呼び出す。行き先を自前で書き写すと情報源が二重になる。
import { DISPATCH_TARGET, POINTER_BUTTON, decideDispatch } from '../map/dispatch';
import {
  TIME_CHANGE_SOURCE,
  type NavigationDestination,
  type NavigationDraftGate,
  type ReplaceNavigationTime,
  type TimeChangeSource,
  createSessionStore,
} from './store';

// A trivial opaque domain-state root for the bridge tests (U03 owns the real
// shape; the store treats S opaquely).
interface TestDomain {
  readonly tag: string;
}

const f = (s: string) => asFeatureId(s);
const v = (s: string) => asVertexId(s);

function resolverWith(
  presentFeatures: ReadonlySet<string>,
  presentVertices: ReadonlySet<string>,
  /** どの年かに記録がある地物（省略時は答えない＝消えたとは言わない）。 */
  anyYearFeatures?: ReadonlySet<string>,
): ExistenceResolver {
  return {
    featureExistsAt: (fid) => presentFeatures.has(fid),
    vertexExistsAt: (_fid, vid) => presentVertices.has(vid),
    ...(anyYearFeatures === undefined
      ? {}
      : { featureExistsInAnyYear: (fid: FeatureId) => anyYearFeatures.has(fid) }),
  };
}

/** 頂点を選んでいられるのは「頂点」のツールのあいだだけ（B114）。 */
const VERTEX_TOOL = { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex } as const;

function makeStore(
  existence?: ExistenceResolver,
  initial?: Parameters<typeof createSessionStore<TestDomain>>[0]['initial'],
) {
  return createSessionStore<TestDomain>({
    initialDomain: { tag: 'd0' },
    ...(existence ? { existence } : {}),
    ...(initial ? { initial } : {}),
  });
}

describe('受け入れ基準 1: UI/session state held thinly', () => {
  it('holds selection, mode, tool, time, camera, centerLon', () => {
    const store = makeStore();
    const s = store.getState();
    expect(s.activeFeature).toBeNull();
    expect(s.vertexSelection).toBeNull();
    expect(s.mode).toBe(EDIT_MODE.View);
    expect(s.activeTool).toBeNull();
    expect(s.currentTime).toBeDefined();
    expect(s.camera.zoom).toBe(1);
    expect(s.centerLon).toBe(0);
  });

  it('stores only a domain REFERENCE, not a copy of the truth', () => {
    const domain = { tag: 'shared' };
    const store = createSessionStore<TestDomain>({ initialDomain: domain });
    expect(store.getState().domain).toBe(domain);
  });
});

describe('受け入れ基準 2: domain bridge via subscribe', () => {
  it('subscribers observe a new domain state when it is swapped', () => {
    const store = makeStore();
    const observed: string[] = [];
    store.subscribe((state) => observed.push(state.domain.tag));

    store.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({}));
    store.getState().applyCommandResult({ tag: 'd2' }, createCommandResult({}));

    expect(observed).toEqual(['d1', 'd2']);
    expect(store.getState().domain.tag).toBe('d2');
  });

  it('a LOAD / NEW (reflectLoadedProject) swaps domain AND discards old session state atomically (finding 4)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
      mode: EDIT_MODE.Edit,
      activeTool: asToolId('add'),
      displayControl: {
        globalDepth: 3,
        focus: { originId: f('A'), depth: 2, emphasize: true },
      },
    });
    store.getState().updateProjectSetting('gridSpacingDeg', 7);
    expect(store.getState().projectDirty).toBe(true);

    store.getState().reflectLoadedProject({ tag: 'loaded' }, {});

    const s = store.getState();
    expect(s.domain.tag).toBe('loaded');
    expect(s.activeFeature).toBeNull();
    expect(s.vertexSelection).toBeNull();
    expect(s.activeTool).toBeNull();
    expect(s.mode).toBe(EDIT_MODE.View);
    expect(s.displayControl.focus.originId).toBeNull();
    // The project-independent global depth N is preserved (教訓 5.13).
    expect(s.displayControl.globalDepth).toBe(3);
    expect(s.projectDirty).toBe(false);
  });

  it('re-resolves selection from a command result (NOT a blanket clear, 教訓 5.11)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1'), v('v2')]) },
    });

    const result = createCommandResult({
      survived: [f('A'), v('v2')],
      created: [f('C')],
      deleted: [f('B'), v('v1')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result);

    const s = store.getState();
    expect(s.domain.tag).toBe('d1');
    expect(s.activeFeature).toBe(f('A'));
    expect(s.vertexSelection).not.toBeNull();
    expect([...s.vertexSelection!.vertexIds]).toEqual([v('v2')]);
  });

  it('drops the active feature when the command deletes it', () => {
    const store = makeStore(undefined, { activeFeature: f('A') });
    const result = createCommandResult({ deleted: [f('A')] });
    store.getState().applyCommandResult({ tag: 'd1' }, result);
    expect(store.getState().activeFeature).toBeNull();
  });

  it('resolves the vertex context away when its owner feature is deleted', () => {
    const store = makeStore(undefined, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
    });
    const result = createCommandResult({ deleted: [f('A')] });
    store.getState().applyCommandResult({ tag: 'd1' }, result);
    expect(store.getState().vertexSelection).toBeNull();
  });

  // 次に選ぶ地物は、消えた id を外すだけでは決まらない。確定の結果から選び直して決める（教訓 5.11）。
  it('promotes the command preference as the next active feature (教訓 5.11 次対象昇格)', () => {
    // 外すだけの見直しでは null のままになる。昇格で M が選ばれることを見る。
    const store = makeStore(undefined, { activeFeature: null });
    const result = createCommandResult({
      deleted: [f('A'), f('B')],
      created: [f('M')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result, {
      featureId: f('M'),
    });
    expect(store.getState().activeFeature).toBe(f('M'));
  });

  it.each([
    ['分割', createCommandResult({ survived: [f('A'), f('B'), v('bv')], created: [f('A2')] })],
    ['合体', createCommandResult({ survived: [f('B'), v('bv')], created: [f('A')], deleted: [f('C'), f('D')] })],
    ['輪の削除', createCommandResult({ survived: [f('A'), f('B'), v('bv')], deleted: [v('av')] })],
    ['所属変更', createCommandResult({ survived: [f('A'), f('B'), v('bv')] })],
  ] as const)('B1117: %s の確定で次の操作対象が替われば、別の地物の頂点を外す', (_, result) => {
    const store = makeStore(undefined, {
      ...VERTEX_TOOL, activeFeature: f('B'),
      vertexSelection: { ownerFeatureId: f('B'), vertexIds: new Set([v('bv')]) },
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result, { featureId: f('A') });
    const next = store.getState();
    expect(next.activeFeature).toBe(f('A'));
    expect(next.selection.vertexOwner).toBeNull();
    expect(next.vertexSelection).toBeNull();
  });

  it('promotes a preferred created vertex set (教訓 5.11), keying off created/touched', () => {
    const store = makeStore(undefined, { ...VERTEX_TOOL, activeFeature: null });
    const result = createCommandResult({
      survived: [f('S')],
      created: [v('nv1'), v('nv2')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result, {
      vertexSelection: { ownerFeatureId: f('S'), vertexIds: new Set([v('nv1'), v('nv2')]) },
    });
    const vs = store.getState().vertexSelection!;
    expect(vs.ownerFeatureId).toBe(f('S'));
    expect([...vs.vertexIds]).toEqual([v('nv1'), v('nv2')]);
  });

  // 頂点削除後も地物が残る場合、結果は地物だけを survived とし、消えた頂点 id は result.deleted に
  // 入らない。そのため再確認では外せず、明示的に選択を空にして外す必要がある。
  it('a survive vertex-delete leaves a ghost vertex id that the explicit clear must drop (HOLE-1)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('gone')]) },
    });
    const result = createCommandResult({ survived: [f('A')] });
    store.getState().applyCommandResult({ tag: 'd1' }, result, { featureId: f('A') });

    const mid = store.getState();
    expect(mid.activeFeature).toBe(f('A'));
    expect(mid.vertexSelection).not.toBeNull();
    expect([...mid.vertexSelection!.vertexIds]).toEqual([v('gone')]);

    // 明示の空選択で外す（空にすると所有者も落ちる）。
    store.getState().replaceVertexSelection(f('A'), []);
    const after = store.getState();
    expect(after.activeFeature).toBe(f('A'));
    expect(after.vertexSelection).toBeNull();
  });

  it('keeps the stored SelectionState in lockstep with the derived mirrors (single truth)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1'), v('v2')]) },
    });
    const s = store.getState();
    expect(s.selection.activeFeature).toBe(s.activeFeature);
    expect(s.selection.vertexOwner).toBe(s.vertexSelection!.ownerFeatureId);
    expect([...s.selection.vertexIds]).toEqual([...s.vertexSelection!.vertexIds]);
  });

  // 確定の結果は地物の単位なので、いまの年にだけ無い頂点は結果からは分からない。
  // ストアがいまの年の存在を見て外す。地物の選択を外すのはどの年にも無くなったときだけ
  // （B26、所有者の裁定「選択を保つ」）。その年に無いだけなら保つ。
  it('B26: KEEPS an active feature that a commit left absent only at the current time (it exists in another year)', () => {
    const existence = resolverWith(new Set<string>(), new Set<string>(), new Set(['A']));
    const store = makeStore(existence, { activeFeature: f('A') });
    const result = createCommandResult({ survived: [f('A')] });
    store.getState().applyCommandResult({ tag: 'd1' }, result, { featureId: f('A') });
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('B26: an unrelated commit keeps a selection that was already absent at the current year', () => {
    // A は見ている年より後から存在する。A に関係しない B の編集で A の選択を外さない。
    const existence = resolverWith(new Set(['B']), new Set<string>(), new Set(['A', 'B']));
    const store = makeStore(existence, { activeFeature: f('A') });
    store.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({ survived: [f('B')] }));
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('drops an active feature that a commit left in NO year (gone from every record)', () => {
    const existence = resolverWith(new Set<string>(), new Set<string>(), new Set<string>());
    const store = makeStore(existence, { activeFeature: f('A') });
    store.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({ survived: [f('A')] }));
    expect(store.getState().activeFeature).toBeNull();
  });

  it('drops a ghost vertex selection whose owner is absent at the current time after a commit', () => {
    const existence = resolverWith(new Set<string>(), new Set<string>());
    const store = makeStore(existence, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('B'), vertexIds: new Set([v('v1')]) },
    });
    const result = createCommandResult({ survived: [f('B')] });
    store.getState().applyCommandResult({ tag: 'd1' }, result);
    expect(store.getState().vertexSelection).toBeNull();
  });

  it('PRESERVES a promoted next-target that DOES exist at the current time (add/split/merge/reparent正常コミット)', () => {
    // 通常の確定で昇格した対象がその年に存在するなら、年ごとの再確認で外してはいけない。
    const existence = resolverWith(new Set(['M']), new Set(['nv1', 'nv2']));
    const store = makeStore(existence, { ...VERTEX_TOOL, activeFeature: null });
    const result = createCommandResult({
      deleted: [f('A'), f('B')],
      created: [f('M'), v('nv1'), v('nv2')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result, {
      featureId: f('M'),
      vertexSelection: { ownerFeatureId: f('M'), vertexIds: new Set([v('nv1'), v('nv2')]) },
    });
    const s = store.getState();
    expect(s.activeFeature).toBe(f('M'));
    expect(s.vertexSelection).not.toBeNull();
    expect(s.vertexSelection!.ownerFeatureId).toBe(f('M'));
    expect([...s.vertexSelection!.vertexIds]).toEqual([v('nv1'), v('nv2')]);
  });
});

describe('受け入れ基準 3: time-change re-validation', () => {
  const ALL_SOURCES: TimeChangeSource[] = [
    TIME_CHANGE_SOURCE.NumericJump,
    TIME_CHANGE_SOURCE.AnchorSync,
    TIME_CHANGE_SOURCE.Playback,
  ];

  // B26（所有者の裁定）: 年を動かしても選んでいる地物は保つ。ここで外すと、年を動かすたびに選び直しになる。
  it.each(ALL_SOURCES)(
    'B26: keeps an active feature absent at the new time via the %s path',
    (source) => {
      const existence = resolverWith(new Set<string>(), new Set<string>());
      const store = makeStore(existence, { activeFeature: f('A') });

      store.getState().setCurrentTime(timePointYear(500), source);

      expect(store.getState().activeFeature).toBe(f('A'));
      expect(store.getState().lastTimeChangeSource).toBe(source);
    },
  );

  it('B26: keeps the feature but drops its vertex selection when the owner is absent at the new time', () => {
    const existence = resolverWith(new Set<string>(), new Set<string>());
    const store = makeStore(existence, {
      ...VERTEX_TOOL,
      activeFeature: f('A'),
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
    });
    store.getState().setCurrentTime(timePointYear(100), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().vertexSelection).toBeNull();
  });

  it('B26: 範囲の補正で年が動いても、選んでいる地物は保つ', () => {
    const existence = resolverWith(new Set<string>(), new Set<string>());
    const store = makeStore(existence, { activeFeature: f('A') });
    store.getState().setProjectTimelineRangeYears(0, 50);
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('removes vertices absent at the new time and resolves empty context away', () => {
    // owner A present; only v1 present at the new time, v2 gone.
    const existence = resolverWith(new Set(['A']), new Set(['v1']));
    const store = makeStore(existence, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1'), v('v2')]) },
    });

    store.getState().setCurrentTime(timePointYear(100), TIME_CHANGE_SOURCE.NumericJump);
    const vs = store.getState().vertexSelection;
    expect(vs).not.toBeNull();
    expect([...vs!.vertexIds]).toEqual([v('v1')]);

    const store2 = makeStore(resolverWith(new Set(['A']), new Set<string>()), {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
    });
    store2.getState().setCurrentTime(timePointYear(100), TIME_CHANGE_SOURCE.Playback);
    expect(store2.getState().vertexSelection).toBeNull();
  });

  it('delegates existence to the injected resolver (no re-implementation)', () => {
    const featureExistsAt = vi.fn(() => false);
    const vertexExistsAt = vi.fn(() => false);
    // A time move keeps the active feature (B26), so give it a vertex selection: the
    // vertex owner is what the time path asks the resolver about.
    const store = makeStore({ featureExistsAt, vertexExistsAt }, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
    });

    store.getState().setCurrentTime(timePointYear(1), TIME_CHANGE_SOURCE.NumericJump);
    expect(featureExistsAt).toHaveBeenCalledWith(f('A'), timePointYear(1));
  });

  // 範囲外の年をそのまま確定すると、描かれる地物が無いのに選択だけ残る食い違いになる。
  // 呼び出し側の事前の丸めに頼らず、ストアが範囲へ丸める。
  it('clamps an out-of-range time to the timeline bound (above max) before committing (finding)', () => {
    // A は範囲内（上限）でのみ存在し、範囲外の生の年では存在しない。
    const existence: ExistenceResolver = {
      featureExistsAt: (_fid, t) =>
        t.year >= 0 && t.year <= 10000,
      vertexExistsAt: () => false,
    };
    const store = makeStore(existence, { activeFeature: f('A') });

    store.getState().setCurrentTime(timePointYear(99999), TIME_CHANGE_SOURCE.Playback);

    const s = store.getState();
    expect(s.currentTime).toEqual(timePointYear(10000));
    expect(s.activeFeature).toBe(f('A'));
    expect(s.lastTimeChangeSource).toBe(TIME_CHANGE_SOURCE.Playback);
  });

  it('clamps an out-of-range time to the timeline bound (below min) before committing (finding)', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(-5000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().currentTime).toEqual(timePointYear(0));
  });

  it('leaves an in-range time unchanged (clamp is a no-op on shipped paths)', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(9000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().currentTime).toEqual(timePointYear(9000));
  });
});

describe('受け入れ基準 4: settings boundary + immediate reflection', () => {
  it('classifies every FR-109 key as project and every FR-110 key as app', () => {
    for (const key of PROJECT_SETTING_KEYS) {
      expect(classifySettingKey(key)).toBe(SETTINGS_SCOPE.Project);
    }
    for (const key of APP_SETTING_KEYS) {
      expect(classifySettingKey(key)).toBe(SETTINGS_SCOPE.App);
    }
  });

  it('a project-setting change marks the project dirty and notifies', () => {
    const store = makeStore();
    expect(store.getState().projectDirty).toBe(false);

    const changes: string[] = [];
    store.subscribe((s) => {
      if (s.lastSettingsChange) changes.push(s.lastSettingsChange.key);
    });

    store.getState().updateProjectSetting('equatorLengthKm', 50000);

    const s = store.getState();
    expect(s.projectSettings.equatorLengthKm).toBe(50000);
    expect(s.projectDirty).toBe(true);
    expect(s.lastSettingsChange).toEqual({
      scope: SETTINGS_SCOPE.Project,
      key: 'equatorLengthKm',
    });
    expect(changes).toContain('equatorLengthKm');
  });

  // アプリ全体設定はプロジェクトのファイルに含まれないので未保存にならない。
  // 書き手が参照する lastSettingsChange は立てる。
  it('an app-setting change does NOT mark the project dirty (1-3)', () => {
    const store = makeStore();
    expect(store.getState().projectDirty).toBe(false);
    store.getState().updateAppSetting('snapDistancePx', 80);
    const s = store.getState();
    expect(s.appSettings.snapDistancePx).toBe(80);
    expect(s.projectDirty).toBe(false);
    expect(s.lastSettingsChange).toEqual({
      scope: SETTINGS_SCOPE.App,
      key: 'snapDistancePx',
    });
  });

  // 競合の案内の表示・非表示は表示上の設定なので、未保存の印を付けも消しもしない。付けると、案内を
  // 消しただけで終了時に未保存の警告が出る。
  it('toggling showConflictGuide leaves a pre-existing dirty flag unchanged', () => {
    const store = makeStore();
    store.getState().updateProjectSetting('gridSpacingDeg', 5);
    expect(store.getState().projectDirty).toBe(true);
    store.getState().updateAppSetting('showConflictGuide', false);
    expect(store.getState().projectDirty).toBe(true);
    store.getState().updateAppSetting('showConflictGuide', true);
    expect(store.getState().projectDirty).toBe(true);
  });

  it('applies FR-110 defaults (snap 50px, 60 FPS) and clamps FPS to [1,60]', () => {
    const store = makeStore();
    expect(DEFAULT_APP_SETTINGS.snapDistancePx).toBe(50);
    expect(DEFAULT_APP_SETTINGS.renderFps).toBe(60);

    store.getState().updateAppSetting('renderFps', 120);
    expect(store.getState().appSettings.renderFps).toBe(60);
    store.getState().updateAppSetting('renderFps', 0);
    expect(store.getState().appSettings.renderFps).toBe(1);
  });

  it('markProjectSaved clears the dirty flag', () => {
    const store = makeStore();
    store.getState().updateProjectSetting('gridSpacingDeg', 5);
    expect(store.getState().projectDirty).toBe(true);
    store.getState().markProjectSaved();
    expect(store.getState().projectDirty).toBe(false);
  });

  // 取り消し・やり直しでは、現在の状態と保存済みの基準を比べ直して未保存の印を更新する。確定と
  // 同じく常に未保存にすると、保存した状態へ戻っても未保存の警告が残る。
  describe('undo/redo dirty recomputation against the saved baseline (bughunt)', () => {
    // tag の値で比べるので、参照が新しくても保存済みと等しいと分かる。
    function dirtyStore() {
      return createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        domainEquals: (a, b) => a.tag === b.tag,
      });
    }
    const edit = createCommandResult({ created: [f('A')] });
    const undoResult = createCommandResult({ deleted: [f('A')] });

    it('undo back to the saved state clears dirty; redo re-dirties', () => {
      const store = dirtyStore();
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);

      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyUndoRedoResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
    });

    it('undo keeps the project dirty when it has never been saved (no baseline)', () => {
      const store = dirtyStore();
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(true);
    });

    it('initialDomainIsSaved: the startup project is the clean baseline, so undo back to it reads clean (B195)', () => {
      const store = createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        initialDomainIsSaved: true,
        domainEquals: (a, b) => a.tag === b.tag,
      });
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('undo to a state that differs from the saved baseline stays dirty', () => {
      const store = dirtyStore();
      // Save at d1 (the baseline is d1, not d0).
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyCommandResult({ tag: 'd2' }, edit);
      store.getState().applyUndoRedoResult({ tag: 'd1' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(true);
    });

    it('applyUndoRedoResult still re-resolves selection like applyCommandResult', () => {
      const store = createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        domainEquals: (a, b) => a.tag === b.tag,
        initial: { activeFeature: f('A') },
      });
      store.getState().applyUndoRedoResult(
        { tag: 'd1' },
        createCommandResult({ deleted: [f('A')] }),
      );
      expect(store.getState().activeFeature).toBeNull();
    });

    it('a clean LOAD / NEW reflect re-arms the baseline so an undo back to it reads clean', () => {
      const store = dirtyStore();
      store.getState().reflectLoadedProject({ tag: 'd0' }, {});
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
    });

    // 基準はドメインと設定の両方。設定だけ変わった状態をドメインだけで比べると、
    // 関係しない取り消しで未保存の印が消えてしまう。
    it('a settings-only change after save stays dirty across an unrelated undo/redo (Q4)', () => {
      const store = dirtyStore();
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().updateProjectSetting('gridSpacingDeg', 7);
      expect(store.getState().projectDirty).toBe(true);

      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
    });

    // アプリ全体設定はプロジェクトの中身ではないので、保存後に変更しても、取り消しで保存した
    // 中身へ戻れば未保存の印は消える（プロジェクトの一部として扱うと印が消えなくなる）。
    it('an app-setting change after save does not keep the project dirty across an undo to saved (1-3)', () => {
      const store = dirtyStore();
      store.getState().markProjectSaved();
      store.getState().updateAppSetting('snapDistancePx', 80);
      store.getState().updateAppSetting('showConflictGuide', false);
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('undo/redo to the exact saved domain+settings reads clean; re-save refreshes the settings baseline (Q5)', () => {
      const store = dirtyStore();
      store.getState().markProjectSaved();
      store.getState().applyCommandResult({ tag: 'd1' }, edit);

      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);

      store.getState().updateProjectSetting('gridSpacingDeg', 7);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
      store.getState().updateProjectSetting('gridSpacingDeg', 5);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
    });
  });

  // 底図の画像そのものはドメインの外にあり、ドメインは source/meta だけを持つ。既存プロジェクトの
  // 差し替えでは source/meta が変わらないため、ドメインの比較では画像の差し替えを検出できない。別に
  // 持つ印を、保存・読み込み・新規作成で消し、取り消し・やり直しでは消さず、未保存の判定に加える。
  describe('byte-only base-map replace dirty tracking (F2 review 点4)', () => {
    // 差し替えでも tag は同じなので、ドメインの比較では見えない。
    function replaceStore() {
      return createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        domainEquals: (a, b) => a.tag === b.tag,
      });
    }
    const edit = createCommandResult({ created: [f('A')] });
    const undoResult = createCommandResult({ deleted: [f('A')] });

    // dirty until an actual save.
    it('a byte-only replace stays dirty across an edit + undo (previous hole)', () => {
      const store = replaceStore();
      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyCommandResult({ tag: 'd0' }, createCommandResult({}));
      store.getState().markBaseMapBytesDirty();
      expect(store.getState().projectDirty).toBe(true);

      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);

      expect(store.getState().projectDirty).toBe(true);
    });

    // 保存で新しい画像も書かれるので、印は消える。
    it('a save after a byte-only replace clears dirty, and a later edit + undo returns clean', () => {
      const store = replaceStore();
      store.getState().markProjectSaved();
      store.getState().applyCommandResult({ tag: 'd0' }, createCommandResult({}));
      store.getState().markBaseMapBytesDirty();
      expect(store.getState().projectDirty).toBe(true);

      store.getState().markProjectSaved();
      expect(store.getState().projectDirty).toBe(false);

      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      expect(store.getState().projectDirty).toBe(true);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('a LOAD (reflectLoadedProject) clears the byte-replace flag', () => {
      const store = replaceStore();
      store.getState().markProjectSaved();
      store.getState().applyCommandResult({ tag: 'd0' }, createCommandResult({}));
      store.getState().markBaseMapBytesDirty();
      expect(store.getState().projectDirty).toBe(true);

      store.getState().reflectLoadedProject({ tag: 'd0' }, {});
      expect(store.getState().projectDirty).toBe(false);
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('a source/meta-changing replace stays dirty across an edit + undo (domain compare + flag)', () => {
      const store = replaceStore();
      store.getState().markProjectSaved();
      store.getState().applyCommandResult({ tag: 'd-user' }, createCommandResult({}));
      store.getState().markBaseMapBytesDirty();
      store.getState().applyCommandResult({ tag: 'd1' }, edit);
      store.getState().applyUndoRedoResult({ tag: 'd-user' }, undoResult);
      expect(store.getState().projectDirty).toBe(true);
    });
  });

  // 取り消し・やり直しの後も、確定の後と同じ見直しをする（理由は上の B26 の説明）。
  describe('applyUndoRedoResult anchor-level existence re-validation (第11波 Fix C, #4=#5)', () => {
    it('B26: KEEPS an active feature that an undo/redo left absent only at the current time', () => {
      const existence = resolverWith(new Set<string>(), new Set<string>(), new Set(['A']));
      const store = makeStore(existence, { activeFeature: f('A') });
      const result = createCommandResult({ survived: [f('A')] });
      store.getState().applyUndoRedoResult({ tag: 'd1' }, result, { featureId: f('A') });
      expect(store.getState().activeFeature).toBe(f('A'));
    });

    it('B26: 関係しない取り消しで、存在しない年に保っている選択を外さない（GPT の審査）', () => {
      // A を選んで A が存在する前の年へ動き、A に関係しない B の編集を取り消す。
      const existence = resolverWith(new Set(['B']), new Set<string>(), new Set(['A', 'B']));
      const store = makeStore(existence, { activeFeature: f('A') });
      store.getState().applyUndoRedoResult({ tag: 'd1' }, createCommandResult({ survived: [f('B')] }));
      expect(store.getState().activeFeature).toBe(f('A'));
    });

    it('drops an active feature that an undo/redo left in NO year', () => {
      const existence = resolverWith(new Set<string>(), new Set<string>(), new Set<string>());
      const store = makeStore(existence, { activeFeature: f('A') });
      store.getState().applyUndoRedoResult({ tag: 'd1' }, createCommandResult({ survived: [f('A')] }));
      expect(store.getState().activeFeature).toBeNull();
    });

    it('drops a ghost vertex selection whose owner is absent at the current time after an undo/redo', () => {
      const existence = resolverWith(new Set<string>(), new Set<string>());
      const store = makeStore(existence, {
        ...VERTEX_TOOL,
        vertexSelection: { ownerFeatureId: f('B'), vertexIds: new Set([v('v1')]) },
      });
      const result = createCommandResult({ survived: [f('B')] });
      store.getState().applyUndoRedoResult({ tag: 'd1' }, result);
      expect(store.getState().vertexSelection).toBeNull();
    });

    it('PRESERVES an undo/redo target that DOES exist at the current time (revive is kept)', () => {
      const existence = resolverWith(new Set(['M']), new Set(['nv1', 'nv2']));
      const store = createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        domainEquals: (a, b) => a.tag === b.tag,
        existence,
        initial: { ...VERTEX_TOOL, activeFeature: null },
      });
      const result = createCommandResult({
        deleted: [f('A')],
        created: [f('M'), v('nv1'), v('nv2')],
      });
      store.getState().applyUndoRedoResult({ tag: 'd1' }, result, {
        featureId: f('M'),
        vertexSelection: { ownerFeatureId: f('M'), vertexIds: new Set([v('nv1'), v('nv2')]) },
      });
      const s = store.getState();
      expect(s.activeFeature).toBe(f('M'));
      expect(s.vertexSelection).not.toBeNull();
      expect(s.vertexSelection!.ownerFeatureId).toBe(f('M'));
      expect([...s.vertexSelection!.vertexIds]).toEqual([v('nv1'), v('nv2')]);
    });

    it('does not disturb the dirty recomputation (revalidation only tightens selection)', () => {
      const existence = resolverWith(new Set<string>(), new Set<string>(), new Set<string>());
      const store = createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        domainEquals: (a, b) => a.tag === b.tag,
        existence,
        initial: { activeFeature: f('A') },
      });
      store.getState().markProjectSaved();
      store.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({ created: [f('A')] }));
      store.getState().applyUndoRedoResult({ tag: 'd0' }, createCommandResult({ survived: [f('A')] }), {
        featureId: f('A'),
      });
      expect(store.getState().activeFeature).toBeNull();
      expect(store.getState().projectDirty).toBe(false);
    });
  });

  it('B62: 別のファイルを開いたら、前に見ていた年を持ち越さず時間軸の始まりへ戻す', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(1234), TIME_CHANGE_SOURCE.NumericJump);
    // 同じ 0〜10000 年の範囲のファイルでも持ち越さない（持ち越すと 1234 年のまま開く）。
    store.getState().reflectLoadedProject({ tag: 'd0' }, {
      projectSettings: DEFAULT_PROJECT_SETTINGS,
    });
    expect(store.getState().currentTime).toEqual(
      timePointYear(DEFAULT_PROJECT_SETTINGS.timelineMinYear),
    );
    store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    store.getState().reflectLoadedProject({ tag: 'd0' }, {
      projectSettings: {
        ...DEFAULT_PROJECT_SETTINGS,
        timelineMinYear: 800,
        timelineMaxYear: 2000,
      },
    });
    expect(store.getState().currentTime).toEqual(timePointYear(800));
  });

  it('reflectLoadedProject with no project slice derives the range from the kept settings', () => {
    const store = makeStore();
    store.getState().reflectLoadedProject({ tag: 'd0' }, {
      projectSettings: {
        ...DEFAULT_PROJECT_SETTINGS,
        timelineMinYear: 0,
        timelineMaxYear: 100,
      },
    });
    store.getState().setCurrentTime(timePointYear(80), TIME_CHANGE_SOURCE.NumericJump);
    // 設定が無くても、保持している設定から範囲を導き、年はその開始年へ戻る（B62）。
    store.getState().reflectLoadedProject({ tag: 'd0' }, {});
    const s = store.getState();
    expect(s.timelineMin).toEqual(timePointYear(0));
    expect(s.timelineMax).toEqual(timePointYear(100));
    expect(s.currentTime).toEqual(timePointYear(0));
  });

  // 読み込みの反映は、範囲の計算を書き込みより先に行う。先にドメインを替えてから
  // 設定で失敗すると、新しいドメインと古い設定が混ざったまま残るためである。
  it('reflectLoadedProject rolls back FULLY when the incoming timeline range is inverted (no half-applied swap)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      mode: EDIT_MODE.Edit,
      activeTool: asToolId('add'),
    });
    store.getState().setProjectTimelineRangeYears(0, 100);
    store.getState().updateProjectSetting('zoomMax', 33);
    store.getState().setCurrentTime(timePointYear(50), TIME_CHANGE_SOURCE.NumericJump);
    const before = store.getState();
    const domainBefore = before.domain;
    const projectSettingsBefore = before.projectSettings;
    const appSettingsBefore = before.appSettings;

    // 範囲が逆転したプロジェクトを渡す。
    expect(() =>
      store.getState().reflectLoadedProject(
        { tag: 'inverted-load' },
        {
          projectSettings: {
            ...DEFAULT_PROJECT_SETTINGS,
            timelineMinYear: 500,
            timelineMaxYear: 100,
            zoomMax: 99,
          },
        },
      ),
    ).toThrow(/inverted timeline range/);

    const after = store.getState();
    expect(after.domain).toBe(domainBefore);
    expect(after.domain.tag).toBe('d0');
    expect(after.projectSettings).toBe(projectSettingsBefore);
    expect(after.projectSettings.zoomMax).toBe(33);
    expect(after.appSettings).toBe(appSettingsBefore);
    expect(after.timelineMin).toEqual(timePointYear(0));
    expect(after.timelineMax).toEqual(timePointYear(100));
    expect(after.currentTime).toEqual(timePointYear(50));
  });

  // 反映に失敗したら保存済みの基準も替えない。先に基準を書き換えると、画面は元のまま
  // なのに、その後の取り消しの未保存判定が失敗した読み込み内容との比較になる。
  it('reflectLoadedProject that throws on an inverted range leaves the SAVED baseline untouched', () => {
    const store = createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0' },
      domainEquals: (a, b) => a.tag === b.tag,
    });
    store.getState().reflectLoadedProject({ tag: 'd0' }, {});
    store.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({ created: [f('A')] }));
    expect(store.getState().projectDirty).toBe(true);

    expect(() =>
      store.getState().reflectLoadedProject(
        { tag: 'inverted-load' },
        {
          projectSettings: {
            ...DEFAULT_PROJECT_SETTINGS,
            timelineMinYear: 500,
            timelineMaxYear: 100,
          },
        },
      ),
    ).toThrow(/inverted timeline range/);

    store.getState().applyUndoRedoResult({ tag: 'd0' }, createCommandResult({ deleted: [f('A')] }));
    expect(store.getState().projectDirty).toBe(false);
  });

  it('reflectLoadedProject applies domain + settings + derived range/time atomically on a valid project', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      mode: EDIT_MODE.Edit,
      activeTool: asToolId('add'),
    });
    store.getState().updateProjectSetting('zoomMax', 9999);
    expect(store.getState().projectDirty).toBe(true);
    store.getState().setCurrentTime(timePointYear(9000), TIME_CHANGE_SOURCE.NumericJump);

    store.getState().reflectLoadedProject(
      { tag: 'loaded' },
      {
        projectSettings: {
          ...DEFAULT_PROJECT_SETTINGS,
          timelineMinYear: 0,
          timelineMaxYear: 100,
          zoomMax: 12,
        },
      },
    );

    const s = store.getState();
    expect(s.domain.tag).toBe('loaded');
    expect(s.activeFeature).toBeNull();
    expect(s.activeTool).toBeNull();
    expect(s.mode).toBe(EDIT_MODE.View);
    expect(s.projectSettings.zoomMax).toBe(12);
    // アプリ全体設定は読み込みで変えない（1-3。プロジェクトに属さない）。
    expect(s.appSettings).toEqual(DEFAULT_APP_SETTINGS);
    expect(s.timelineMin).toEqual(timePointYear(0));
    expect(s.timelineMax).toEqual(timePointYear(100));
    expect(s.currentTime).toEqual(timePointYear(0));
    expect(s.projectDirty).toBe(false);
  });

  // 設定の確定で範囲が変わったら、導いた範囲と現在年も同じ書き込みで合わせる。
  // 設定だけ書くと、読み直すまでスライダーが古い範囲のままになる。
  it('updateProjectSetting re-derives the timeline range and clamps currentTime when timelineMaxYear changes (finding)', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(9000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().timelineMax).toEqual(timePointYear(10000));

    store.getState().updateProjectSetting('timelineMaxYear', 100);

    const s = store.getState();
    expect(s.projectSettings.timelineMaxYear).toBe(100);
    expect(s.timelineMax).toEqual(timePointYear(100));
    expect(s.timelineMin).toEqual(timePointYear(0));
    expect(s.currentTime).toEqual(timePointYear(100));
    expect(s.projectDirty).toBe(true);
  });

  it('updateProjectSetting re-derives the range when timelineMinYear changes (finding)', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(50), TIME_CHANGE_SOURCE.NumericJump);

    store.getState().updateProjectSetting('timelineMinYear', 200);

    const s = store.getState();
    expect(s.timelineMin).toEqual(timePointYear(200));
    expect(s.currentTime).toEqual(timePointYear(200));
  });

  it('updateProjectSetting keeps an in-range currentTime unchanged on a timeline-key change', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(50), TIME_CHANGE_SOURCE.NumericJump);
    store.getState().updateProjectSetting('timelineMaxYear', 100);
    expect(store.getState().currentTime).toEqual(timePointYear(50));
  });

  it('updateProjectSetting on a NON-timeline key leaves the timeline range and currentTime untouched', () => {
    const store = makeStore();
    store.getState().setCurrentTime(timePointYear(9000), TIME_CHANGE_SOURCE.NumericJump);
    const before = store.getState();

    store.getState().updateProjectSetting('equatorLengthKm', 50000);

    const s = store.getState();
    expect(s.projectSettings.equatorLengthKm).toBe(50000);
    expect(s.timelineMin).toEqual(before.timelineMin);
    expect(s.timelineMax).toEqual(before.timelineMax);
    expect(s.currentTime).toEqual(timePointYear(9000));
  });

  // 範囲が逆転する書き込みは、丸めずに拒否する（timelineMinYear を上げて逆転するケースは、次の
  // テストで確認する）。
  it('updateProjectSetting rejects lowering timelineMaxYear below the current min (finding)', () => {
    const store = makeStore();
    store.getState().updateProjectSetting('timelineMinYear', 200);
    expect(() =>
      store.getState().updateProjectSetting('timelineMaxYear', 100),
    ).toThrow(/inverted timeline range/);
    expect(store.getState().projectSettings.timelineMinYear).toBe(200);
    expect(store.getState().projectSettings.timelineMaxYear).toBe(
      DEFAULT_PROJECT_SETTINGS.timelineMaxYear,
    );
  });

  // 範囲は set() を呼ぶ前に計算するので、範囲が逆転する書き込みは、何も書かずに例外になる。
  it('updateProjectSetting commits NOTHING on an inverting single-key timeline write (no half-applied store: dirty flag + change notification + settings + derived mirror all untouched) (finding)', () => {
    const store = makeStore();
    // 未保存でない状態から始める（印が立ったら分かるように）。
    store.getState().setCurrentTime(timePointYear(50), TIME_CHANGE_SOURCE.NumericJump);
    store.getState().markProjectSaved();
    const before = store.getState();
    expect(before.projectDirty).toBe(false);

    expect(() =>
      store.getState().updateProjectSetting('timelineMinYear', 20000),
    ).toThrow(/inverted timeline range/);

    const after = store.getState();
    expect(after.projectDirty).toBe(false);
    expect(after.lastSettingsChange).toEqual(before.lastSettingsChange);
    expect(after.projectSettings).toEqual(before.projectSettings);
    expect(after.timelineMin).toEqual(before.timelineMin);
    expect(after.timelineMax).toEqual(before.timelineMax);
    expect(after.currentTime).toEqual(timePointYear(50));
  });
});

describe('受け入れ基準 5: Canvas-style subscriber receives updates', () => {
  it('a plain subscriber observes camera / time / centerLon changes', () => {
    const store = makeStore();
    const frames: Array<{ zoom: number; lon: number }> = [];
    store.subscribe((s) => frames.push({ zoom: s.camera.zoom, lon: s.centerLon }));

    store.getState().updateCamera({ zoom: 4 });
    store.getState().updateCamera({ centerLon: 120 });

    expect(frames).toEqual([
      { zoom: 4, lon: 0 },
      { zoom: 4, lon: 120 },
    ]);
  });

  it('the store is framework-free (getState/setState/subscribe present)', () => {
    const store = makeStore();
    expect(typeof store.getState).toBe('function');
    expect(typeof store.setState).toBe('function');
    expect(typeof store.subscribe).toBe('function');
  });
});

// camera.centerLon と表の centerLon は1回の書き込みで変える。分けると購読が2回走り、
// その間は2つの経度が食い違う（教訓 5.29）。
describe('bughunt2: updateCamera mirrors centerLon in a single set()', () => {
  it('a camera change carrying centerLon fires the subscription exactly once', () => {
    const store = makeStore();
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    store.getState().updateCamera({ zoom: 3, centerLon: 42, centerLat: 7 });

    expect(notifications).toBe(1);
    const s = store.getState();
    expect(s.camera.centerLon).toBe(42);
    expect(s.centerLon).toBe(42);
    expect(s.camera.zoom).toBe(3);
    expect(s.camera.centerLat).toBe(7);
  });

  it('a zoom-only update leaves the top-level centerLon untouched', () => {
    const store = makeStore(undefined, { centerLon: 99 });
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    store.getState().updateCamera({ zoom: 5 });

    expect(notifications).toBe(1);
    expect(store.getState().camera.zoom).toBe(5);
    expect(store.getState().centerLon).toBe(99);
  });
});

describe('mode/tool switch discards transient selection (教訓 5.2)', () => {
  it('setMode は道具を必ず外し、「直せる ⇄ 直せる」では選択も捨てる', () => {
    const store = makeStore(undefined, {
      mode: EDIT_MODE.Add,
      activeFeature: f('A'),
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
      activeTool: asToolId('pen'),
    });
    store.getState().setMode(EDIT_MODE.Edit);
    const s = store.getState();
    expect(s.mode).toBe(EDIT_MODE.Edit);
    expect(s.activeFeature).toBeNull();
    expect(s.vertexSelection).toBeNull();
    expect(s.activeTool).toBeNull();
  });

  // B12 / 所有者の裁定「読むだけでも選べる・読める・直せない」。
  // 鍵を掛けて掛け直したときに選択を捨てると、選び直しになる。
  it('setMode は「読むだけ ⇄ 直せる」では選択を捨てない（道具だけ外す）', () => {
    const store = makeStore(undefined, {
      mode: EDIT_MODE.Edit,
      activeFeature: f('A'),
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
      activeTool: asToolId('pen'),
    });
    store.getState().setMode(EDIT_MODE.View);
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().activeTool).toBeNull();
    store.getState().setMode(EDIT_MODE.Edit);
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  // 道具を替えても選択を残す（B28）。全消しにすると、一覧で選んでからナイフを選んだ瞬間に選び
  // 直しになる（実測 2.65 秒／回）。教訓 5.2 で捨てるのは一時的な UI 状態で、選択は作業文脈である
  // （設計書 §D.7）。
  it('道具を持ち替えても地物の選択は残る（B28 の解消）', () => {
    const store = makeStore(undefined, {
      // **鍵は開けておく**。ストアの既定は「読むだけ」で、そのあいだは
      // 道具を選べない（K-6 の編集可否の判定）。
      mode: EDIT_MODE.Edit,
      activeFeature: f('A'),
    });
    store.getState().setActiveTool(asToolId('rect'));
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().activeTool).toBe(asToolId('rect'));
    store.getState().setActiveTool(asToolId('edit.knife'));
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('restoreSelection は捕まえた選択をそのまま戻せる（教訓 5.11 の口は残す）', () => {
    // 再武装では選択が消えないので、この口は捕まえた値をそのまま適用し直すためのもの。
    const store = makeStore(undefined, { mode: EDIT_MODE.Edit, activeFeature: f('A') });
    store.getState().setActiveTool(asToolId('rect'));
    store.getState().setActiveFeature(f('A'));
    const retained = store.getState().selection;

    store.getState().setActiveTool(null);
    expect(store.getState().activeFeature).toBe(f('A'));
    store.getState().setActiveTool(asToolId('rect'));

    store.getState().setActiveFeature(f('B'));
    expect(store.getState().activeFeature).toBe(f('B'));
    store.getState().restoreSelection(retained);
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().activeTool).toBe(asToolId('rect'));
  });

  it('setActiveTool(tool, preserveSelection) re-arms WITHOUT broadcasting an empty selection (bughunt round-2 flicker)', () => {
    // 再武装の null の段で選択を消して戻すと、購読側が空の選択を1回見る。
    // 両方の段に選択を渡して、空の描画を出さない。
    const store = makeStore(undefined, { mode: EDIT_MODE.Edit, activeFeature: f('A') });
    store.getState().setActiveTool(asToolId('rect'));
    store.getState().setActiveFeature(f('A'));
    const retained = store.getState().selection;

    const observedActive: Array<ReturnType<typeof f> | null> = [];
    const observedTool: Array<ReturnType<typeof asToolId> | null> = [];
    const unsubscribe = store.subscribe((s) => {
      observedActive.push(s.activeFeature);
      observedTool.push(s.activeTool);
    });

    store.getState().setActiveTool(null, retained);
    store.getState().setActiveTool(asToolId('rect'), retained);
    unsubscribe();

    // The tool STILL toggles null→prev, so the add/knife controller reset funnel
    // (keyed on activeTool) fires exactly as before — the draft is still discarded.
    expect(observedTool).toEqual([null, asToolId('rect')]);
    expect(observedActive).toEqual([f('A'), f('A')]);
    expect(observedActive).not.toContain(null);

    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().activeTool).toBe(asToolId('rect'));
  });

  it('掴んでいる最中の一時状態は、道具を持ち替えたら必ず捨てる（教訓 5.2 の本体）', () => {
    const store = makeStore(undefined, { mode: EDIT_MODE.Edit, activeFeature: f('A') });
    store.getState().setActiveTool(asToolId('rect'));
    store.getState().setActiveFeature(f('A'));
    expect(store.getState().activeFeature).toBe(f('A'));
    const grabbing = withTransient(store.getState().selection, {
      phase: POINTER_PHASE.VertexDrag,
      ownerFeatureId: f('A'),
      pressedVertexId: v('v1'),
      origin: { lon: 0, lat: 0 },
    });
    store.getState().restoreSelection(grabbing);
    expect(store.getState().selection.transient).toBe(grabbing.transient);
    // 選択は残るが、`transient`（掴みかけ）は残さない。残すと次の押下が前の操作の
    // 続きになってしまうためであり、破棄する仕様自体は変えていない。
    store.getState().setActiveTool(asToolId('edit.knife'));
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().selection.transient).toBe(IDLE_TRANSIENT);
  });
});

describe('vertex selection update rules (FR-80 / FR-81)', () => {
  it('replace sets the whole selection set', () => {
    const store = makeStore(undefined, VERTEX_TOOL);
    store.getState().replaceVertexSelection(f('A'), [v('v1'), v('v2')]);
    expect([...store.getState().vertexSelection!.vertexIds]).toEqual([v('v1'), v('v2')]);
  });

  it('toggle adds then removes a vertex; emptying resolves the context away', () => {
    const store = makeStore(undefined, VERTEX_TOOL);
    store.getState().restoreSelection(toggleVertex(store.getState().selection, f('A'), v('v1')));
    expect([...store.getState().vertexSelection!.vertexIds]).toEqual([v('v1')]);
    store.getState().restoreSelection(toggleVertex(store.getState().selection, f('A'), v('v1')));
    expect(store.getState().vertexSelection).toBeNull();
  });

  it('add merges vertices into an existing same-owner context', () => {
    const store = makeStore(undefined, VERTEX_TOOL);
    store.getState().replaceVertexSelection(f('A'), [v('v1')]);
    store.getState().restoreSelection(
      addVertices(store.getState().selection, f('A'), [v('v2'), v('v3')]),
    );
    expect([...store.getState().vertexSelection!.vertexIds]).toEqual([v('v1'), v('v2'), v('v3')]);
  });

  it('switching owner starts a fresh context (FR-81: one owner)', () => {
    const store = makeStore(undefined, VERTEX_TOOL);
    store.getState().replaceVertexSelection(f('A'), [v('v1')]);
    store.getState().restoreSelection(toggleVertex(store.getState().selection, f('B'), v('v9')));
    const vs = store.getState().vertexSelection!;
    expect(vs.ownerFeatureId).toBe(f('B'));
    expect([...vs.vertexIds]).toEqual([v('v9')]);
  });
});

// 別の地物を選んだときに前の所有者の頂点選択が残ると、Delete が選んでいない地物の
// 頂点を消す。所有者と違う地物へ替わったら頂点選択を外し、同じ地物の選び直しでは残す。
describe('setActiveFeature selection hygiene (第10波 #2)', () => {
  it('clears a DIFFERENT owner\'s vertex selection when a new feature becomes active', () => {
    const store = makeStore(undefined, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('B'), vertexIds: new Set([v('v1')]) },
    });
    expect(store.getState().vertexSelection).not.toBeNull();

    store.getState().setActiveFeature(f('A'));

    const s = store.getState();
    expect(s.activeFeature).toBe(f('A'));
    expect(s.vertexSelection).toBeNull();
    expect(s.selection.vertexOwner).toBeNull();
    expect([...s.selection.vertexIds]).toEqual([]);
  });

  it('PRESERVES the vertex selection when re-selecting the SAME feature (its owner)', () => {
    const store = makeStore(undefined, {
      activeFeature: f('A'),
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1'), v('v2')]) },
    });

    store.getState().setActiveFeature(f('A'));

    const vs = store.getState().vertexSelection;
    expect(vs).not.toBeNull();
    expect(vs!.ownerFeatureId).toBe(f('A'));
    expect([...vs!.vertexIds]).toEqual([v('v1'), v('v2')]);
  });

  it('clears the vertex selection when the new active feature is NOT the owner even if it matches the OLD active feature', () => {
    // 判定は前の activeFeature ではなく頂点の所有者で見る。
    const store = makeStore(undefined, {
      ...VERTEX_TOOL,
      activeFeature: f('A'),
    });
    store.getState().replaceVertexSelection(f('B'), [v('v1')]);
    expect(store.getState().activeFeature).toBe(f('A'));
    expect(store.getState().vertexSelection!.ownerFeatureId).toBe(f('B'));

    store.getState().setActiveFeature(f('A'));

    const s = store.getState();
    expect(s.activeFeature).toBe(f('A'));
    expect(s.vertexSelection).toBeNull();
  });

  it('clears a stale vertex selection when setting active feature to null', () => {
    const store = makeStore(undefined, {
      ...VERTEX_TOOL,
      vertexSelection: { ownerFeatureId: f('B'), vertexIds: new Set([v('v1')]) },
    });
    store.getState().setActiveFeature(null);
    const s = store.getState();
    expect(s.activeFeature).toBeNull();
    expect(s.vertexSelection).toBeNull();
  });
});

describe('display control — independent axis (FR-42 非干渉, U34)', () => {
  it('defaults to global depth 0 and no focus', () => {
    const dc = makeStore().getState().displayControl;
    expect(dc.globalDepth).toBe(0);
    expect(dc.focus.originId).toBeNull();
  });

  it('global depth + focus setters never touch mode / tool / selection (受け入れ基準 2)', () => {
    const store = makeStore();
    store.getState().setMode(EDIT_MODE.Edit);
    store.getState().setActiveTool(asToolId('edit.vertex'));
    store.getState().setActiveFeature(f('A'));
    const before = store.getState();

    store.getState().setGlobalDepth(3);
    store.getState().setDisplayFocus({ ...before.displayControl.focus, originId: f('B') });
    store.getState().setFocusDepth(5);
    store.getState().setFocusEmphasize(true);

    const after = store.getState();
    expect(after.displayControl.globalDepth).toBe(3);
    expect(after.displayControl.focus).toEqual({
      originId: f('B'),
      depth: 5,
      emphasize: true,
    });
    expect(after.mode).toBe(before.mode);
    expect(after.activeTool).toBe(before.activeTool);
    expect(after.activeFeature).toBe(before.activeFeature);
    expect(after.domain).toBe(before.domain);
  });

  it('switching mode does NOT destroy the display-control state (受け入れ基準 2)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    store.getState().setDisplayFocus({ originId: f('X'), depth: 4, emphasize: true });
    const dcBefore = store.getState().displayControl;

    store.getState().setMode(EDIT_MODE.Add);
    store.getState().setActiveTool(asToolId('add.point'));

    expect(store.getState().displayControl).toEqual(dcBefore);
  });

  it('clearDisplayFocus reverts focus to none but keeps global depth (教訓 5.2)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    store.getState().setDisplayFocus({ originId: f('X'), depth: 4, emphasize: true });
    store.getState().clearDisplayFocus();
    const dc = store.getState().displayControl;
    expect(dc.globalDepth).toBe(2);
    expect(dc.focus.originId).toBeNull();
  });

  // 表示の入力が変わると選択頂点の所有者を引けなくなり、素性欄で特定できない状態になる。ストアは
  // 注入された表示所有者の問い合わせで再確認する（教訓 5.5/5.6、単一の情報源）。

  /**
   * A display-owner port over a fixed vid→owner map, with `hidden` features treated
   * as not drawn (their vertices resolve to nothing) — mirrors owners membership.
   */
  function displayOwners(
    entries: Record<string, string>,
    hidden: readonly string[] = [],
  ): DisplayGrabbabilityResolver {
    const hiddenSet = new Set(hidden);
    return {
      displayOwnersAt: () => ({
        ownerOf: (vid) => {
          const owner = entries[vid as unknown as string];
          return owner !== undefined && !hiddenSet.has(owner) ? f(owner) : null;
        },
      }),
    };
  }

  function storeWithVertexSelection(
    grabbability: DisplayGrabbabilityResolver,
    owner: string,
    vertexIds: readonly string[],
    activeFeature?: string,
  ) {
    return createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0' },
      grabbability,
      initial: {
        // Start at a NON-default depth so the tests' setGlobalDepth(0) is an actual
        // change (the default is already globalDepth 0 → a no-op that would skip the heal).
        displayControl: { globalDepth: 5, focus: { originId: null, depth: 0, emphasize: false } },
        ...VERTEX_TOOL,
        vertexSelection: { ownerFeatureId: f(owner), vertexIds: new Set(vertexIds.map(v)) },
        ...(activeFeature ? { activeFeature: f(activeFeature) } : {}),
      },
    });
  }

  it('prunes the vertex selection when a DEPTH change hides its owner (Unknown 回避)', () => {
    const store = storeWithVertexSelection(
      displayOwners({ v0: 'A', v1: 'A' }, ['A']),
      'A',
      ['v0', 'v1'],
    );
    store.getState().setGlobalDepth(0);
    const s = store.getState();
    expect(s.selection.vertexOwner).toBeNull();
    expect(s.selection.vertexIds.size).toBe(0);
    expect(s.vertexSelection).toBeNull();
  });

  it('prunes the vertex selection when a FOCUS change hides its owner', () => {
    const store = storeWithVertexSelection(displayOwners({ v0: 'A' }, ['A']), 'A', ['v0']);
    store.getState().setDisplayFocus({ originId: f('B'), depth: 5, emphasize: false });
    expect(store.getState().selection.vertexOwner).toBeNull();
    expect(store.getState().selection.vertexIds.size).toBe(0);
  });

  it('KEEPS the vertex selection when its owner still draws its own shape (not a blanket clear)', () => {
    const store = storeWithVertexSelection(
      displayOwners({ v0: 'A', v1: 'A' }, ['B']),
      'A',
      ['v0', 'v1'],
    );
    const before = store.getState().selection;
    store.getState().setGlobalDepth(3);
    const after = store.getState().selection;
    // 選択の参照が保たれること（無駄な作り直しが無いこと）を見る。
    expect(after).toBe(before);
    expect(after.vertexIds.size).toBe(2);
  });

  it('[Codex MED] a SHARED vertex surviving through another owner is KEPT with vertexOwner rewritten', () => {
    // v0 is A's own vertex, v1 is SHARED with B (first-wins owner was A). Hiding A
    // re-resolves v1 → B while v0 resolves to nothing: the heal keeps {v1} under the
    // surviving owner B instead of blanket-pruning the whole set.
    const store = storeWithVertexSelection(
      displayOwners({ v1: 'B' }),
      'A',
      ['v0', 'v1'],
    );
    store.getState().setGlobalDepth(0);
    const s = store.getState();
    expect([...s.selection.vertexIds]).toEqual([v('v1')]);
    expect(s.selection.vertexOwner).toBe(f('B'));
    expect(s.vertexSelection?.ownerFeatureId).toBe(f('B'));
  });

  it('NEVER prunes vertices owned by the ACTIVE feature, even when it is hidden (handles persist)', () => {
    // A is active AND the vertex owner, and hidden (aggregation-omitted). Its edit
    // handles are still drawn (draw ⊇ hit), so its vertex selection survives.
    const store = storeWithVertexSelection(
      displayOwners({ v0: 'A' }, ['A']),
      'A',
      ['v0'],
      'A',
    );
    store.getState().setGlobalDepth(0);
    const s = store.getState();
    expect(s.selection.activeFeature).toBe(f('A'));
    expect(s.selection.vertexOwner).toBe(f('A'));
    expect(s.selection.vertexIds.size).toBe(1);
  });

  it('prunes a stale vertex set owned by a NON-active hidden feature but keeps the active feature', () => {
    // Active = A (kept); vertex owner = B (hidden) → B's dangling vertices drop, A stays.
    const store = storeWithVertexSelection(
      displayOwners({ v0: 'B' }, ['B']),
      'B',
      ['v0'],
      'A',
    );
    store.getState().setGlobalDepth(0);
    const s = store.getState();
    expect(s.selection.activeFeature).toBe(f('A'));
    expect(s.selection.vertexOwner).toBeNull();
    expect(s.selection.vertexIds.size).toBe(0);
  });

  it('heals through EVERY display-control setter (setFocusDepth / Emphasize / clearDisplayFocus)', () => {
    for (const apply of [
      (st: ReturnType<typeof storeWithVertexSelection>) => st.getState().setFocusDepth(5),
      (st: ReturnType<typeof storeWithVertexSelection>) =>
        st.getState().setFocusEmphasize(true),
      (st: ReturnType<typeof storeWithVertexSelection>) =>
        st.getState().setDisplayFocus({ originId: f('Z'), depth: 1, emphasize: false }),
    ]) {
      const store = storeWithVertexSelection(displayOwners({ v0: 'A' }, ['A']), 'A', ['v0']);
      apply(store);
      expect(store.getState().selection.vertexIds.size).toBe(0);
    }
    // clearDisplayFocus only fires when a focus is currently set — arm one first, then
    // the clear write runs the heal against the hidden-A lookup.
    const store = createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0' },
      grabbability: displayOwners({ v0: 'A' }, ['A']),
      initial: {
        displayControl: { globalDepth: 1, focus: { originId: f('A'), depth: 2, emphasize: true } },
        ...VERTEX_TOOL,
        vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v0')]) },
      },
    });
    store.getState().clearDisplayFocus();
    expect(store.getState().selection.vertexIds.size).toBe(0);
  });

  it('a NO-OP display-control write does not run the heal (display unchanged ⇒ selection untouched)', () => {
    const store = storeWithVertexSelection(displayOwners({ v0: 'A' }, ['A']), 'A', ['v0']);
    const dcRef = store.getState().displayControl;
    store.getState().setGlobalDepth(5);
    expect(store.getState().displayControl).toBe(dcRef);
    expect(store.getState().selection.vertexIds.size).toBe(1);
  });

  // テスト用の実装は年と現在のドメインによって返す値を変え、変更後の入力が渡ることを確認する。

  it('[Codex HIGH] setCurrentTime re-validates against the display owners at the NEW time', () => {
    const t1 = timePointYear(10);
    const t2 = timePointYear(200);
    // The owner lookup resolves v0 → A ONLY at t1: at any other time A is rolled up
    // (e.g. it became an aggregate's child at the later time) and v0 resolves to nothing.
    const timeKeyed: DisplayGrabbabilityResolver = {
      displayOwnersAt: (time) => ({
        ownerOf: (vid) => (time === t1 && vid === v('v0') ? f('A') : null),
      }),
    };
    const store = createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0' },
      grabbability: timeKeyed,
      initial: {
        currentTime: t1,
        ...VERTEX_TOOL,
        vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v0')]) },
      },
    });
    // Existence keeps everything (default resolver); only the display heal can prune.
    store.getState().setCurrentTime(t2, TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexIds.size).toBe(0);
    expect(store.getState().selection.vertexOwner).toBeNull();
  });

  it('[Codex HIGH] applyCommandResult / applyUndoRedoResult re-validate against the LIVE post-commit root', () => {
    for (const apply of ['command', 'undoRedo'] as const) {
      // The owner lookup reads the LIVE domain tag at ownerOf time: v0 resolves only
      // while the committed domain is d0 (in d1 the owner is aggregated away). The
      // port is consulted AFTER the domain swap, so it must see d1 → prune.
      const seenTags: string[] = [];
      let liveTag = 'd0';
      const domainKeyed: DisplayGrabbabilityResolver = {
        displayOwnersAt: () => ({
          ownerOf: (vid) => {
            seenTags.push(liveTag);
            return liveTag === 'd0' && vid === v('v0') ? f('A') : null;
          },
        }),
      };
      const store = createSessionStore<TestDomain>({
        initialDomain: { tag: 'd0' },
        grabbability: domainKeyed,
        initial: {
          ...VERTEX_TOOL,
          vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v0')]) },
        },
      });
      store.subscribe((s) => {
        liveTag = s.domain.tag; // mirror of App's live getRoot (post-commit visibility)
      });

      const result = createCommandResult({ survived: [f('A'), v('v0')] });
      if (apply === 'command') {
        store.getState().applyCommandResult({ tag: 'd1' }, result);
      } else {
        store.getState().applyUndoRedoResult({ tag: 'd1' }, result);
      }
      expect(seenTags).toContain('d1');
      expect(store.getState().selection.vertexIds.size).toBe(0);
    }
  });

  it('[Codex HIGH] the timeline re-derive (setProjectTimelineRangeYears) heals at the CLAMPED time', () => {
    const t1 = timePointYear(500);
    // v0 resolves ONLY at the initial t1 reference; the clamp to the new max (year
    // 100) passes a DIFFERENT TimePoint → the owner no longer resolves → prune.
    const timeKeyed: DisplayGrabbabilityResolver = {
      displayOwnersAt: (time) => ({
        ownerOf: (vid) => (time === t1 && vid === v('v0') ? f('A') : null),
      }),
    };
    const store = createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0' },
      grabbability: timeKeyed,
      initial: {
        currentTime: t1,
        ...VERTEX_TOOL,
        vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v0')]) },
      },
    });
    store.getState().setProjectTimelineRangeYears(0, 100);
    expect(store.getState().selection.vertexIds.size).toBe(0);
  });

  // 表示のメモ化と再描画は displayControl の参照で判定する。同じ深さの書き込みで新しい
  // オブジェクトを作ると、変わっていないのに表示の計算と再描画が走る。
  it('no-op display-control writes preserve the displayControl reference (identity stability)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(3);
    store.getState().setDisplayFocus({ originId: f('B'), depth: 5, emphasize: true });
    const ref = store.getState().displayControl;

    store.getState().setGlobalDepth(3);
    expect(store.getState().displayControl).toBe(ref);

    store.getState().setFocusDepth(5);
    expect(store.getState().displayControl).toBe(ref);

    store.getState().setFocusEmphasize(true);
    expect(store.getState().displayControl).toBe(ref);

    store.getState().setDisplayFocus({ originId: f('B'), depth: 5, emphasize: true });
    expect(store.getState().displayControl).toBe(ref);

    const seen = vi.fn();
    const unsub = store.subscribe((s) => seen(s.displayControl));
    store.getState().setGlobalDepth(3);
    store.getState().setFocusEmphasize(true);
    expect(seen).not.toHaveBeenCalled();
    unsub();

    store.getState().setGlobalDepth(4);
    expect(store.getState().displayControl).not.toBe(ref);
    expect(store.getState().displayControl.globalDepth).toBe(4);
  });

  it('clearDisplayFocus is a no-op (reference preserved) when focus is already cleared', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    const ref = store.getState().displayControl;
    store.getState().clearDisplayFocus();
    expect(store.getState().displayControl).toBe(ref);
  });

  // 焦点が既に消えている読み込みでは displayControl の参照を保つ。無条件に作り直すと、深さも形も
  // 変わっていないのに表示のメモ化が無効になり、再計算と再描画が走る。
  it('reflectLoadedProject preserves the displayControl reference when focus is already cleared (bughunt3 identity)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    const ref = store.getState().displayControl;
    expect(ref.focus.originId).toBeNull();

    store.getState().reflectLoadedProject({ tag: 'loaded' }, {});

    const after = store.getState().displayControl;
    expect(after).toBe(ref);
    expect(after.globalDepth).toBe(2);
    expect(after.focus.originId).toBeNull();
  });

  it('reflectLoadedProject still clears a STALE focus (and swaps the reference) on load', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    store.getState().setDisplayFocus({ originId: f('A'), depth: 4, emphasize: true });
    const ref = store.getState().displayControl;

    store.getState().reflectLoadedProject({ tag: 'loaded' }, {});

    const after = store.getState().displayControl;
    expect(after).not.toBe(ref);
    // ...with the focus cleared and the global depth preserved (教訓 5.13).
    expect(after.focus.originId).toBeNull();
    expect(after.focus.depth).toBe(0);
    expect(after.focus.emphasize).toBe(false);
    expect(after.globalDepth).toBe(2);
  });

  // 確定で焦点の起点の地物が消えたら、焦点も同じ経路で外す。残すと次の読み込みまで
  // 消えた地物を指し続ける。
  it('applyCommandResult clears a display focus whose origin the command deleted (bughunt3)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    store.getState().setDisplayFocus({ originId: f('X'), depth: 4, emphasize: true });

    const result = createCommandResult({
      survived: [f('Y')],
      created: [f('M')],
      deleted: [f('X')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result);

    const dc = store.getState().displayControl;
    expect(dc.focus.originId).toBeNull();
    expect(dc.focus.depth).toBe(0);
    expect(dc.focus.emphasize).toBe(false);
    // ...while the project-independent global depth N is preserved (教訓 5.13).
    expect(dc.globalDepth).toBe(2);
  });

  it('applyCommandResult keeps a display focus whose origin survived, preserving identity (bughunt3)', () => {
    const store = makeStore();
    store.getState().setGlobalDepth(2);
    store.getState().setDisplayFocus({ originId: f('X'), depth: 4, emphasize: true });
    const ref = store.getState().displayControl;

    const result = createCommandResult({
      survived: [f('X'), f('Y')],
      deleted: [f('Z')],
    });
    store.getState().applyCommandResult({ tag: 'd1' }, result);

    const dc = store.getState().displayControl;
    expect(dc).toBe(ref);
    expect(dc.focus.originId).toBe(f('X'));
    expect(dc.focus.depth).toBe(4);
    expect(dc.focus.emphasize).toBe(true);
  });
});

// A5: activeTool を書く場所で mode を書き忘れると、左クリックの行き先だけ追加のまま受け
// 手がいなくなる。操作ごとではなく不変条件で確認する。操作の表は全キーを並べ、ストアの関数と
// 集合として一致することを検査する（追加漏れがあると失敗する）。

/**
 * 不変条件（設計書 §D.1）。導出式そのままだと読むだけの側が素通りするので、読むだけなら道具が
 * 外れていることと、それ以外では mode が道具からの導出と一致することの2点に分ける。
 */
function expectToolModeInvariant(
  state: { readonly mode: EditMode; readonly activeTool: ToolId | null },
  label: string,
): void {
  if (state.mode === EDIT_MODE.View) {
    expect({ where: label, mode: state.mode, toolIsNull: state.activeTool === null }).toEqual({
      where: label,
      mode: EDIT_MODE.View,
      toolIsNull: true,
    });
    return;
  }
  expect({ where: label, mode: state.mode }).toEqual({
    where: label,
    mode: modeForTool(false, state.activeTool),
  });
}

interface OperationEntry {
  readonly why: string;
  /** すべての開始状態から一括で呼ぶ形。引数の選び方が要になる操作は、専用の it でも組み合わせを作って確かめる。 */
  readonly run: (store: ReturnType<typeof makeStore>) => void;
}

const A_FEATURE = f('A');
const A_VERTEX = v('v1');

/** SessionStoreActions の全キーの表。操作を足したらここにも足す。 */
const TOOL_MODE_OPERATIONS: Readonly<Record<string, OperationEntry>> = {
  applyCommandResult: {
    why: '確定はモードを動かさない約束。動かす形へ書き換わったら落ちてほしい。',
    run: (s) =>
      s.getState().applyCommandResult({ tag: 'd1' }, createCommandResult({ survived: [A_FEATURE] })),
  },
  applyUndoRedoResult: {
    why: '取り消し・やり直しも確定と同じ経路。モードは動かさない。',
    run: (s) =>
      s.getState().applyUndoRedoResult({ tag: 'd1' }, createCommandResult({ survived: [A_FEATURE] })),
  },
  markBaseMapBytesDirty: {
    why: '画像のバイトの入れ替わりを未保存にするだけ。道具にも鍵にも触れない。',
    run: (s) => s.getState().markBaseMapBytesDirty(),
  },
  setActiveFeature: {
    why: '選択は道具と別の軸。触らないことを式で押さえる。',
    run: (s) => s.getState().setActiveFeature(A_FEATURE),
  },
  replaceVertexSelection: {
    why: '同上（頂点の選択）。',
    run: (s) => s.getState().replaceVertexSelection(A_FEATURE, [A_VERTEX]),
  },
  clearSelection: {
    why: '同上。',
    run: (s) => s.getState().clearSelection(),
  },
  requestSelection: {
    why: '利用者の選択を確認してから動かす口。道具・鍵には触らない。',
    run: (s) => s.getState().requestSelection(s.getState().selection),
  },
  restoreSelection: {
    why: '捕まえた選択を戻す口。道具の軸へ漏れないことを見る。',
    run: (s) => s.getState().restoreSelection(s.getState().selection),
  },
  setMode: {
    why: '鍵そのもの。3 値すべてを専用の it で回す。',
    run: (s) => s.getState().setMode(EDIT_MODE.Edit),
  },
  setActiveTool: {
    why: '道具そのもの。全道具 × 全開始状態を専用の it で回す。',
    run: (s) => s.getState().setActiveTool(TOOL_ID.AddArea),
  },
  setNavigationDraftGate: {
    why: '年や選択の確認処理を取り付けて外すだけ。道具・鍵には触らない。',
    run: (s) => s.getState().setNavigationDraftGate({ waiting: () => false, ask: () => false, replaceTime: () => undefined })(),
  },
  addTimeChangeGate: {
    why: '時刻の変更を止める確認処理を足すだけ。道具・鍵には触らない。',
    run: (s) => s.getState().addTimeChangeGate(() => false)(),
  },
  runAfterDraftSettled: {
    why: '渡された処理を、下書きの確認の後に実行するだけ。自分では道具・鍵に触らない。',
    run: (s) => s.getState().runAfterDraftSettled(() => undefined),
  },
  addDraftGate: {
    why: '下書きの確認処理を足すだけ。道具・鍵には触らない。',
    run: (s) => s.getState().addDraftGate(() => false)(),
  },
  setDraftConfirmOpen: {
    why: '道具の「未確定の変更を破棄しますか」が開いているかの印だけ。道具・鍵には触らない。',
    run: (s) => {
      s.getState().setDraftConfirmOpen(true);
      s.getState().setDraftConfirmOpen(false);
    },
  },
  setDocumentLoadActive: {
    why: '読み込みの始まりと終わりの印だけ。道具・鍵には触らない。',
    run: (s) => {
      s.getState().setDocumentLoadActive(true);
      s.getState().setDocumentLoadActive(false);
    },
  },
  refuseEditDuringLoad: {
    why: '断るかどうかを答えて知らせるだけ。道具・鍵には触らない。',
    run: (s) => {
      s.getState().refuseEditDuringLoad();
    },
  },
  addLoadRefusalListener: {
    why: '断ったことを聞く口を足すだけ。道具・鍵には触らない。',
    run: (s) => s.getState().addLoadRefusalListener(() => undefined)(),
  },
  setCurrentTime: {
    why: '年は別の軸。動かしても道具・鍵は変わらない。',
    run: (s) => s.getState().setCurrentTime(timePointYear(5), TIME_CHANGE_SOURCE.NumericJump),
  },
  setTimelineRange: {
    why: '同上（帯の範囲）。',
    run: (s) => s.getState().setTimelineRange(timePointYear(0), timePointYear(9000)),
  },
  updateCamera: {
    why: '視点は別の軸。',
    run: (s) => s.getState().updateCamera({ centerLon: 1, centerLat: 2, zoom: 3 }),
  },
  setGlobalDepth: {
    why: '見せ方の軸。道具と無関係。',
    run: (s) => s.getState().setGlobalDepth(2),
  },
  setFocusDepth: { why: '同上。', run: (s) => s.getState().setFocusDepth(1) },
  setFocusEmphasize: {
    why: '同上。',
    run: (s) => s.getState().setFocusEmphasize(true),
  },
  setDisplayFocus: {
    why: '同上。',
    run: (s) => s.getState().setDisplayFocus({ originId: A_FEATURE, depth: 1, emphasize: true }),
  },
  clearDisplayFocus: {
    why: '同上。',
    run: (s) => s.getState().clearDisplayFocus(),
  },
  surveyEnable: {
    why: '**穴そのもの**。道具を外す副作用があるので mode も一緒に導き直さなければならない。',
    run: (s) => s.getState().surveyEnable(),
  },
  surveyDisable: {
    why: '入れる側が道具を外すので、切る側が勝手に戻さないことも押さえる。',
    run: (s) => s.getState().surveyDisable(),
  },
  surveyClickPoint: {
    why: '測量の作図。道具の軸に触れない。',
    run: (s) => s.getState().surveyClickPoint({ lon: 1, lat: 2 }),
  },
  surveyUpdateHover: {
    why: '同上。',
    run: (s) => s.getState().surveyUpdateHover({ lon: 1, lat: 2 }),
  },
  surveyCancelDraft: {
    why: '同上。',
    run: (s) => s.getState().surveyCancelDraft(),
  },
  surveyClear: { why: '同上。', run: (s) => s.getState().surveyClear() },
  surveyRemoveLine: {
    why: '同上（増分 8C。測量線を 1 本消すだけで、道具にもモードにも触らない）。',
    run: (s) => s.getState().surveyRemoveLine(1),
  },
  surveyRestoreRemovedLine: {
    why: '同上（増分 8C の手直し。直前に消した線を戻すだけで、道具にもモードにも触らない）。',
    run: (s) => s.getState().surveyRestoreRemovedLine(),
  },
  setFilterKindVisible: {
    why: '見せ方の軸。道具と無関係。',
    run: (s) => s.getState().setFilterKindVisible(FEATURE_KIND_AXIS.Area, false),
  },
  setFilterDepthThreshold: {
    why: '同上。',
    run: (s) => s.getState().setFilterDepthThreshold(2),
  },
  setFilterOpacity: {
    why: '同上。',
    run: (s) => s.getState().setFilterOpacity(0.5),
  },
  setFeatureHidden: {
    why: '同上。',
    run: (s) => s.getState().setFeatureHidden(A_FEATURE, true),
  },
  showAllHiddenFeatures: {
    why: '同上。',
    run: (s) => s.getState().showAllHiddenFeatures(),
  },
  setFilterKindEmphasized: {
    why: '同上。',
    run: (s) => s.getState().setFilterKindEmphasized(FEATURE_KIND_AXIS.Line, true),
  },
  setFeatureEmphasized: {
    why: '同上。',
    run: (s) => s.getState().setFeatureEmphasized(A_FEATURE, true),
  },
  clearAllEmphasis: {
    why: '同上。',
    run: (s) => s.getState().clearAllEmphasis(),
  },
  setKindLabelToggle: {
    why: '同上（種別の札のトグル）。',
    run: (s) => s.getState().setKindLabelToggle('島国', KIND_LABEL_TOGGLE.Dim, true),
  },
  setFilterEmphasizedDepth: {
    why: '同上。',
    run: (s) => s.getState().setFilterEmphasizedDepth(1),
  },
  setLedgerMode: {
    why: '一覧は別の軸。',
    run: (s) => s.getState().setLedgerMode(LEDGER_MODE.History),
  },
  setLedgerTree: { why: '同上。', run: (s) => s.getState().setLedgerTree(true) },
  setLedgerQuery: {
    why: '同上。',
    run: (s) => s.getState().setLedgerQuery('あ'),
  },
  toggleLedgerExpanded: {
    why: '同上。',
    run: (s) => s.getState().toggleLedgerExpanded(A_FEATURE, false),
  },
  expandLedgerPath: {
    why: '同上。',
    run: (s) => s.getState().expandLedgerPath([A_FEATURE]),
  },
  // -- 対象の印（`markedFeatures`。設計書 §D.5）--------------------------------
  // 表示状態と同じ扱い（保存ファイルに載らない）ので、不変条件の走査に入れる。
  toggleFeatureMark: {
    why: '対象の印はセッション限りの集合で、選択も時刻も動かさない。',
    run: (s) => s.getState().toggleFeatureMark(asFeatureId('f-1')),
  },
  setFeatureMarks: {
    why: '同上（まとめて置き換える）。',
    run: (s) => s.getState().setFeatureMarks([asFeatureId('f-1')]),
  },
  clearFeatureMarks: {
    why: '同上（全部外す）。',
    run: (s) => s.getState().clearFeatureMarks(),
  },
  setGridVisibleOverride: {
    why: '設定は別の軸。',
    run: (s) => s.getState().setGridVisibleOverride(false),
  },
  // G-12: 赤道・0 度・180 度の強調の見え方。グリッドの上書きと同じ軸。
  setGridEmphasisVisible: {
    why: '設定は別の軸。',
    run: (s) => s.getState().setGridEmphasisVisible(false),
  },
  getUnshareSuppression: {
    why: '共有解除の一時メモを読むだけ。状態を書かず、道具・鍵には触らない。',
    run: (s) => {
      const state = s.getState();
      const tracker = state.getUnshareSuppression();
      expect(s.getState().getUnshareSuppression()).toBe(tracker);
      expect(s.getState()).toBe(state);
    },
  },
  setSnapSettings: {
    why: '同上（作図中の吸着）。',
    run: (s) => s.getState().setSnapSettings({ enabled: false }),
  },
  updateProjectSetting: {
    why: '同上。',
    run: (s) => s.getState().updateProjectSetting('gridSpacingDeg', 5),
  },
  setProjectTimelineRangeYears: {
    why: '同上（帯の両端を一度に）。',
    run: (s) => s.getState().setProjectTimelineRangeYears(0, 9000),
  },
  timeRangeMovesCurrentTime: {
    why: '範囲を変えたら年が補正されるかを答えるだけ（B492）。何も書かない。',
    run: (s) => {
      s.getState().timeRangeMovesCurrentTime(0, 9000);
    },
  },
  updateAppSetting: {
    why: '同上。',
    run: (s) => s.getState().updateAppSetting('renderFps', 30),
  },
  hydrateAppSettings: {
    why: '同上（アプリ側の設定ファイルから読んだアプリ全体設定を入れる）。',
    run: (s) => s.getState().hydrateAppSettings({ ...DEFAULT_APP_SETTINGS, renderFps: 30 }),
  },
  reflectLoadedProject: {
    why: '読み込み・新規は鍵を読むだけへ戻し道具を外す ―― まさに 2 つを一緒に書く操作。',
    run: (s) => s.getState().reflectLoadedProject({ tag: 'd1' }, {}),
  },
  markProjectSaved: { why: '未保存の印だけ。', run: (s) => s.getState().markProjectSaved() },
  markProjectWritten: {
    why: '未保存の印と、その基準だけ。',
    run: (s) => {
      const st = s.getState();
      st.markProjectWritten({
        domain: st.domain,
        projectSettings: st.projectSettings,
      });
    },
  },
};

/** 不変条件の走査に使う開始状態（鍵の開閉 × 道具の群を代表で覆う）。 */
const START_STATES: readonly {
  readonly label: string;
  readonly initial: Parameters<typeof makeStore>[1];
}[] = [
  { label: '読むだけ（既定）', initial: undefined },
  { label: '編集・道具なし', initial: { mode: EDIT_MODE.Edit } },
  { label: '編集・選ぶ', initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditSelect } },
  { label: '編集・頂点', initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex } },
  { label: '編集・ナイフ', initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditKnife } },
  { label: '追加・面', initial: { mode: EDIT_MODE.Add, activeTool: TOOL_ID.AddArea } },
  { label: '追加・点', initial: { mode: EDIT_MODE.Add, activeTool: TOOL_ID.AddPoint } },
];

describe('B492: 範囲を変えたら、いまの年が補正されるかを書く前に答える', () => {
  it('補正と同じ計算で答え、何も書かない。範囲として成り立たない値は偽', () => {
    const store = makeStore(undefined, { currentTime: timePointYear(1500) });
    const before = store.getState();
    expect(before.timeRangeMovesCurrentTime(0, 1100)).toBe(true);
    expect(before.timeRangeMovesCurrentTime(1600, 3000)).toBe(true);
    expect(before.timeRangeMovesCurrentTime(0, 1500)).toBe(false);
    expect(before.timeRangeMovesCurrentTime(0, 2000)).toBe(false);
    expect(before.timeRangeMovesCurrentTime(2000, 1000)).toBe(false);
    expect(before.timeRangeMovesCurrentTime(Number.NaN, 1000)).toBe(false);
    expect(store.getState().currentTime).toBe(before.currentTime);
    expect(store.getState().projectSettings).toBe(before.projectSettings);
    store.getState().setProjectTimelineRangeYears(0, 1100);
    expect(store.getState().currentTime.year).toBe(1100);
  });
});

describe('A5: 表の網羅（新しい操作を足したら必ずここへ来る）', () => {
  it('ストアの操作は 1 つ残らず表に載っている（載っていなければ落ちる）', () => {
    const state = makeStore().getState() as unknown as Record<string, unknown>;
    const actual = Object.keys(state)
      .filter((k) => typeof state[k] === 'function')
      .sort();
    const listed = Object.keys(TOOL_MODE_OPERATIONS).sort();
    expect(actual).toEqual(listed);
  });

  it('表の行はすべて理由を持つ', () => {
    for (const [key, entry] of Object.entries(TOOL_MODE_OPERATIONS)) {
      expect({ key, hasWhy: entry.why.length > 0 }).toEqual({ key, hasWhy: true });
    }
  });

  it('初期状態そのものが不変条件を満たしている', () => {
    for (const start of START_STATES) {
      expectToolModeInvariant(
        makeStore(undefined, start.initial).getState(),
        `初期:${start.label}`,
      );
    }
  });
});

describe('A5: どの操作のあとでも mode と activeTool は導出式のとおり', () => {
  for (const [key, { run }] of Object.entries(TOOL_MODE_OPERATIONS)) {
    it(`${key} のあと（${String(START_STATES.length)} 通りの開始状態）`, () => {
      for (const start of START_STATES) {
        const store = makeStore(undefined, start.initial);
        run(store);
        expectToolModeInvariant(store.getState(), `${start.label} → ${key}`);
      }
    });
  }
});

describe('A5 scenario: 鍵と道具の組み合わせ（引数に意味がある操作）', () => {
  it('setActiveTool: すべての道具 × すべての開始状態で式が成り立つ', () => {
    for (const start of START_STATES) {
      for (const tool of [...ALL_TOOLS, null]) {
        const store = makeStore(undefined, start.initial);
        store.getState().setActiveTool(tool);
        expectToolModeInvariant(
          store.getState(),
          `${start.label} → setActiveTool(${String(tool)})`,
        );
      }
    }
  });

  it('setActiveTool: 鍵が閉じている間は道具を選ばせない（K-6 の編集可否の判定）', () => {
    const store = makeStore(); // 既定は読むだけ
    store.getState().setActiveTool(TOOL_ID.AddArea);
    expect(store.getState().activeTool).toBeNull();
    expect(store.getState().mode).toBe(EDIT_MODE.View);
  });

  it('setMode: 鍵の開け閉め（読むだけ ⇄ 編集）では式が成り立つ', () => {
    // 画面から setMode を呼ぶのは鍵1個で、渡す値は読むだけ／編集の2値だけ。追加を渡す経路は次の
    // 検査で確認する。
    for (const start of START_STATES) {
      for (const mode of [EDIT_MODE.View, EDIT_MODE.Edit] as const) {
        const store = makeStore(undefined, start.initial);
        store.getState().setMode(mode);
        expectToolModeInvariant(store.getState(), `${start.label} → setMode(${mode})`);
      }
    }
  });

  it('setMode(追加) も不変条件を保つ ―― 道具の欄を書く場所は 1 本の関数を通す', () => {
    // 追加を渡す呼び出しが無くても、導出を通さないと「内部は追加・道具は無し」の状態を作れる。
    // 道具を外す入口では必ず編集へ戻る。
    const store = makeStore(undefined, { mode: EDIT_MODE.Edit });
    store.getState().setMode(EDIT_MODE.Add);
    expect(store.getState().mode).toBe(EDIT_MODE.Edit);
    expect(store.getState().activeTool).toBeNull();
    expectToolModeInvariant(store.getState(), 'setMode(add)');
  });

  it('surveyEnable: 面を描いている最中でも「画面は選ぶ・内部は追加」にならない', () => {
    const store = makeStore(undefined, { mode: EDIT_MODE.Add, activeTool: TOOL_ID.AddArea });
    store.getState().surveyEnable();
    expect(store.getState().activeTool).toBeNull();
    expect(store.getState().mode).toBe(EDIT_MODE.Edit);
    expectToolModeInvariant(store.getState(), 'surveyEnable from 追加・面');
  });

  it('surveyEnable: 鍵が閉じているときは読むだけのまま（測量が編集の入口にならない）', () => {
    const store = makeStore(); // 読むだけ
    store.getState().surveyEnable();
    expect(store.getState().survey.active).toBe(true); // 測量そのものは読むだけでも使える
    expect(store.getState().mode).toBe(EDIT_MODE.View);
    expect(store.getState().activeTool).toBeNull();
  });
});

describe('A5 結合: 面の道具 → 測量 ON → 測量 OFF で、地図クリックが選択に戻る', () => {
  it('測量を入り切りしたあと mode は編集で、地図クリックの行き先は選ぶになる', () => {
    // ストアの値だけでなく、その値で地図を押したときの処理の行き先まで確認する。行き先まで通して
    // 確認しないと、受け手がない状態の再発を検出できない。
    const store = makeStore(undefined, { mode: EDIT_MODE.Edit });
    store.getState().setActiveTool(TOOL_ID.AddArea);
    expect(store.getState().mode).toBe(EDIT_MODE.Add);
    expect(
      decideDispatch({ mode: store.getState().mode, button: POINTER_BUTTON.Left, hit: EMPTY_HIT }),
    ).toBe(DISPATCH_TARGET.Add);

    store.getState().surveyEnable();
    store.getState().surveyDisable();

    expect(store.getState().activeTool).toBeNull();
    expect(store.getState().mode).toBe(EDIT_MODE.Edit);
    expect(
      decideDispatch({ mode: store.getState().mode, button: POINTER_BUTTON.Left, hit: EMPTY_HIT }),
    ).toBe(DISPATCH_TARGET.SelectEdit);
    expectToolModeInvariant(store.getState(), '面 → 測量 ON → 測量 OFF');
  });
});

// A7: 直前が頂点の道具だったかどうかで捨てる形にすると、見えない頂点選択が残り、Delete でその頂点が
// 消える（掴めるのは「頂点」だけ、所有者の裁定）。ハンドルを出す条件と選択を残す条件は同じ
// 述語にする。

describe('A7: 頂点の選択が落ちるのは「掴める道具から出るとき」だけ', () => {
  /** 頂点を 1 つ掴んだ状態のストア（開始の道具を指定できる）。 */
  function withGrabbedVertex(tool: ToolId | null) {
    return makeStore(undefined, {
      mode: EDIT_MODE.Edit,
      activeTool: tool,
      activeFeature: f('A'),
      vertexSelection: { ownerFeatureId: f('A'), vertexIds: new Set([v('v1')]) },
    });
  }

  /** 掴める道具（「頂点」だけ。B114、所有者の裁定）。判定は実装と同じ 1 本を引く。 */
  const GRABBING = ALL_TOOLS.filter((t) => toolShowsVertexHandles(t));
  const NOT_GRABBING = ALL_TOOLS.filter((t) => !toolShowsVertexHandles(t));

  it('掴める道具は「頂点」だけである（表の前提を固定する）', () => {
    expect(GRABBING).toEqual([TOOL_ID.EditVertex]);
    expect(NOT_GRABBING.length).toBe(ALL_TOOLS.length - 1);
  });

  it('「頂点」→「動かす」で落ちる。地物の選択は残り、「頂点」へ戻しても頂点は戻らない（裁定 2026-11-01）', () => {
    const store = withGrabbedVertex(TOOL_ID.EditVertex);
    store.getState().setActiveTool(TOOL_ID.EditMove);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
    store.getState().setActiveTool(TOOL_ID.EditVertex);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('印を出さない道具のあいだは、頂点の選択を持たない（全部の道具 × 明示の選択あり・なし）', () => {
    // 選択を渡してくる経路でも同じ。持ち替え後の道具だけで決まる（B114）。
    for (const from of [...GRABBING, null]) {
      for (const to of ALL_TOOLS) {
        for (const explicit of [false, true]) {
          const store = withGrabbedVertex(TOOL_ID.EditVertex);
          const grabbed = store.getState().selection;
          store.getState().setActiveTool(from);
          if (explicit) store.getState().setActiveTool(to, grabbed);
          else store.getState().setActiveTool(to);
          const s = store.getState();
          const expectedSize = !toolShowsVertexHandles(to)
            ? 0
            : explicit || from !== null
              ? 1
              : 0;
          expect({
            from,
            to,
            explicit,
            size: s.selection.vertexIds.size,
            owner: s.selection.vertexOwner,
            mirror: s.vertexSelection?.vertexIds.size ?? 0,
            active: s.activeFeature,
          }).toEqual({
            from,
            to,
            explicit,
            size: expectedSize,
            owner: expectedSize > 0 ? f('A') : null,
            mirror: expectedSize,
            active: f('A'),
          });
        }
      }
    }
  });

  it('頂点を書く口は、印を出さない道具のあいだは効かない（経路が増えても破れない）', () => {
    for (const tool of ALL_TOOLS) {
      const writes: readonly ((s: ReturnType<typeof makeStore>) => void)[] = [
        (s) => s.getState().replaceVertexSelection(f('A'), [v('v1')]),
        (s) =>
          s
            .getState()
            .restoreSelection(replaceVertices(s.getState().selection, f('A'), new Set([v('v1')]))),
      ];
      for (const write of writes) {
        const store = makeStore(undefined, { mode: EDIT_MODE.Edit, activeTool: tool });
        write(store);
        expect({ tool, size: store.getState().selection.vertexIds.size }).toEqual({
          tool,
          size: toolShowsVertexHandles(tool) ? 1 : 0,
        });
      }
    }
  });

  it('頂点の選択が無ければ、持ち替えで選択の参照を作り直さない（無駄な描き直しを出さない）', () => {
    const store = makeStore(undefined, {
      mode: EDIT_MODE.Edit,
      activeTool: TOOL_ID.EditSelect,
      activeFeature: f('A'),
    });
    const before = store.getState().selection;
    store.getState().setActiveTool(TOOL_ID.EditKnife);
    expect(store.getState().selection).toBe(before);
  });

  it('構え直し（null を挟む）は「頂点」の道具の頂点の選択を戻す。印を付けての所属変更は印を残す', () => {
    const store = withGrabbedVertex(TOOL_ID.EditVertex);
    const retained = store.getState().selection;
    store.getState().setActiveTool(null, retained);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
    store.getState().setActiveTool(TOOL_ID.EditVertex, retained);
    expect(store.getState().vertexSelection?.vertexIds.size).toBe(1);

    const marked = withGrabbedVertex(TOOL_ID.EditVertex);
    marked.getState().setFeatureMarks([f('A')]);
    marked.getState().setActiveTool(TOOL_ID.EditReparent, marked.getState().selection);
    expect(marked.getState().vertexSelection).toBeNull();
    expect(marked.getState().ledger.marked.size).toBe(1);
  });

  it('地物の選択は、どの持ち替えでも残る（落ちるのは頂点だけ）', () => {
    for (const from of ALL_TOOLS) {
      for (const to of ALL_TOOLS) {
        const store = withGrabbedVertex(from);
        store.getState().setActiveTool(to);
        expect({ from, to, active: store.getState().activeFeature }).toEqual({
          from,
          to,
          active: f('A'),
        });
      }
    }
  });

  it('道具を外す（null）のは「選択」と同じ扱いなので、頂点は落ちる（B114）', () => {
    // 利用者から見て「何も構えていない」と「選択」は同じ状態（設計書 §D.4）で、印が描かれない。
    const store = withGrabbedVertex(TOOL_ID.EditVertex);
    store.getState().setActiveTool(null);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('鍵を閉めても開けても見えない頂点は残らない。地物の選択は残る（B114）', () => {
    const store = withGrabbedVertex(TOOL_ID.EditVertex);
    store.getState().setMode(EDIT_MODE.View);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
    store.getState().setMode(EDIT_MODE.Edit);
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
  });

  it('測量へ入っても見えない頂点は残らない。地物の選択は残る（B114）', () => {
    const store = withGrabbedVertex(TOOL_ID.EditVertex);
    store.getState().surveyEnable();
    expect(store.getState().activeTool).toBeNull();
    expect(store.getState().vertexSelection).toBeNull();
    expect(store.getState().activeFeature).toBe(f('A'));
  });
});

describe('setCurrentTime の続き（年を動かして、続きをする。B112）', () => {
  it('動いたら、年のあとで 1 回走る', () => {
    const store = makeStore();
    const years: number[] = [];
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump, () => {
      years.push(store.getState().currentTime.year);
    });
    expect(years).toEqual([500]);
  });

  it('同じ年でも走る（いまの年の一覧の行でも選べる）', () => {
    const store = makeStore();
    const now = store.getState().currentTime;
    const andThen = vi.fn();
    store.getState().setCurrentTime(now, TIME_CHANGE_SOURCE.NumericJump, andThen);
    expect(andThen).toHaveBeenCalledTimes(1);
  });

  it('確認処理で止められたら実行されず、確認処理へ渡る', () => {
    const store = makeStore();
    const andThen = vi.fn();
    const gate = vi.fn(() => true);
    store.getState().addTimeChangeGate(gate);
    const beforeMove = vi.fn();
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump, andThen, { beforeMove });
    expect(andThen).not.toHaveBeenCalled();
    expect(beforeMove).not.toHaveBeenCalled();
    expect(gate).toHaveBeenCalledTimes(1);
    expect(gate.mock.calls[0]).toEqual([timePointYear(500), TIME_CHANGE_SOURCE.NumericJump, andThen, { beforeMove }]);
  });
});

describe('setCurrentTime と一緒に選ぶ地物（B1158）', () => {
  /** 右サイドバーの確認の代わり。答えるまで `commit` を預かる。 */
  function holdingGate() {
    const asked: NavigationDestination[] = [];
    let held: { commit: () => void; replace: ReplaceNavigationTime | undefined } | null = null;
    const gate: NavigationDraftGate = {
      waiting: () => held !== null,
      replaceTime: (...args) => held?.replace?.(...args),
      ask: (destination, commit, _onKept, replace) => {
        asked.push(destination);
        held = { commit, replace };
        return true;
      },
    };
    return { asked, gate, approve: () => { const h = held; held = null; h?.commit(); } };
  }

  it('年と選択を同じ書き込みで動かし、続きはその後に走る', () => {
    const store = makeStore();
    const seen: (readonly [number, FeatureId | null])[] = [];
    store.subscribe((s) => seen.push([s.currentTime.year, s.activeFeature]));
    const andThen = vi.fn(() => expect(store.getState().activeFeature).toBe(f('B')));
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.AnchorSync, andThen, { selectAfterMove: f('B') });
    expect(seen).toEqual([[500, f('B')]]);
    expect(andThen).toHaveBeenCalledTimes(1);
  });

  it('確認には、選んだ後の選択と、右サイドバーが選ぶ歴史の錨の行が届く。答えるまで年も選択も動かない', () => {
    const store = makeStore(undefined, { ...VERTEX_TOOL });
    store.getState().replaceVertexSelection(f('A'), [v('v1')]);
    const before = store.getState();
    const { asked, gate, approve } = holdingGate();
    store.getState().setNavigationDraftGate(gate);
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.AnchorSync, undefined, {
      selectAfterMove: f('B'), anchorRowAfterMove: asAnchorId('row'),
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.time).toEqual(timePointYear(500));
    expect(asked[0]!.selection.activeFeature).toBe(f('B'));
    expect(asked[0]!.selection.vertexIds.size).toBe(0);
    expect(asked[0]!.anchorRow).toBe(asAnchorId('row'));
    expect(store.getState().currentTime).toEqual(before.currentTime);
    expect(store.getState().selection).toBe(before.selection);
    approve();
    expect(store.getState().currentTime).toEqual(timePointYear(500));
    expect(store.getState().activeFeature).toBe(f('B'));
  });

  it('確認の間に差し替えた要求は、その要求が選ぶ地物で動く', () => {
    const store = makeStore();
    store.getState().setActiveFeature(f('A'));
    const { gate, approve } = holdingGate();
    store.getState().setNavigationDraftGate(gate);
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.AnchorSync, undefined, { selectAfterMove: f('B') });
    store.getState().setCurrentTime(timePointYear(600), TIME_CHANGE_SOURCE.AnchorSync, undefined, { selectAfterMove: f('C') });
    approve();
    expect(store.getState().currentTime).toEqual(timePointYear(600));
    expect(store.getState().activeFeature).toBe(f('C'));
    // 選ぶ地物の無い要求に差し替えたら、選択は変えない。
    store.getState().setCurrentTime(timePointYear(700), TIME_CHANGE_SOURCE.AnchorSync, undefined, { selectAfterMove: f('B') });
    store.getState().setCurrentTime(timePointYear(800), TIME_CHANGE_SOURCE.NumericJump);
    approve();
    expect(store.getState().currentTime).toEqual(timePointYear(800));
    expect(store.getState().activeFeature).toBe(f('C'));
  });
});

describe('年を直接書く経路も確認処理へ知らせる（書き込みの出口の 1 か所。B112）', () => {
  it('表示年の範囲の補正は止められず、確認処理へ補正として届く。setCurrentTime は補正として届かない', () => {
    const store = makeStore();
    store.getState().setProjectTimelineRangeYears(0, 2000);
    store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    const sources: string[] = [];
    store.getState().addTimeChangeGate((_time, source) => {
      sources.push(source);
      return true; // 真を返しても補正は止まらない。
    });

    store.getState().updateProjectSetting('timelineMaxYear', 1400);
    expect(store.getState().currentTime.year).toBe(1400);
    expect(sources).toEqual([TIME_CHANGE_SOURCE.RangeClamp]);

    store.getState().setProjectTimelineRangeYears(0, 1300);
    expect(store.getState().currentTime.year).toBe(1300);
    expect(sources).toEqual([TIME_CHANGE_SOURCE.RangeClamp, TIME_CHANGE_SOURCE.RangeClamp]);

    // 読み込みは補正として届かない（世代の印で別に処理され、「表示年の範囲に合わせて」とは
    // 表示しない）。
    store.getState().reflectLoadedProject(store.getState().domain, {
      projectSettings: { ...store.getState().projectSettings, timelineMaxYear: 1200 },
    });
    // 読み込みは時間軸の始まりへ戻す（B62）。
    expect(store.getState().currentTime.year).toBe(0);
    expect(sources).toHaveLength(2);
  });
});
