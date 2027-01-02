// U38 component + hook operation tests (jsdom). Covers: open→edit→confirm /
// cancel; per-scope routing (project dirty + app-level, 受け入れ基準 3); immediate
// reflection through the U16 store subscription (FR-109 / FR-110, 受け入れ基準 1 /
// 2); the no-op guard (教訓 5.24, 受け入れ基準 6); draft discard on cancel + backdrop
// (教訓 5.2, 受け入れ基準 6); persistent rejection message (教訓 5.12 / FR-115,
// 受け入れ基準 7); base-map replace起動点 (受け入れ基準 1).

import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { StoreApi } from 'zustand/vanilla';

import { timePointYear } from '../../domain/time/time-point';
import { createSessionStore, type SessionStore } from '../state/store';
import { TIME_CHANGE_SOURCE } from '../state/store';
import { DEFAULT_APP_SETTINGS, DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { SettingsDialog } from './SettingsDialog';
import {
  DEFAULT_APP_PREFS,
  type AppPrefs,
  type AppPrefsWriteResult,
  type BackupCount,
} from '../../shell/ipc/contract';
import {
  type BackupSettingsPort,
  generationsToDelete,
  useBackupSettings,
  validateBackupDraft,
} from './useBackupSettings';
import { APP_STRINGS } from '../shell/strings';
import { APP_FIELD_STRINGS, BACKUP_SETTINGS_STRINGS, PROJECT_FIELD_STRINGS, SETTINGS_DIALOG_TEXT } from './strings';
import { type SettingsStorePort, useSettingsDialog, CONFIRM_STATUS } from './useSettingsDialog';
import { REJECTION } from './validation';

interface TestDomain {
  readonly tag: string;
}

function makeStore(): StoreApi<SessionStore<TestDomain>> {
  return createSessionStore<TestDomain>({ initialDomain: { tag: 'd' } });
}

/** Bind a live U16 store to the dialog's injected port (current values + actions). */
function portFrom(store: StoreApi<SessionStore<TestDomain>>): SettingsStorePort {
  const s = store.getState();
  return {
    projectSettings: s.projectSettings,
    appSettings: s.appSettings,
    projectLoadNonce: s.projectLoadNonce,
    updateProjectSetting: s.updateProjectSetting,
    setProjectTimelineRangeYears: s.setProjectTimelineRangeYears,
    updateAppSetting: s.updateAppSetting,
  };
}

describe('scope-tab keyboard a11y (WAI-ARIA tablist)', () => {
  it('wires each tab to its panel via id + aria-controls + aria-labelledby', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    const tab = screen.getByTestId('settings-tab-project');
    const panel = screen.getByTestId('settings-project');
    expect(tab).toHaveAttribute('id', 'settings-tab-project');
    expect(tab).toHaveAttribute('aria-controls', 'settings-panel-project');
    expect(panel).toHaveAttribute('id', 'settings-panel-project');
    expect(panel).toHaveAttribute('aria-labelledby', 'settings-tab-project');
  });

  // review #3: BOTH panels are always in the DOM (the inactive one carries `hidden`), so
  // neither tab's aria-controls points at a missing id. The IDREF targets always exist.
  it('renders BOTH panels always; the inactive one is hidden (no dangling aria-controls)', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    const projectPanel = screen.getByTestId('settings-project');
    const appPanel = screen.getByTestId('settings-app');
    // Both aria-controls IDREF targets exist in the DOM…
    expect(projectPanel).toHaveAttribute('id', 'settings-panel-project');
    expect(appPanel).toHaveAttribute('id', 'settings-panel-app');
    // …with the project (default) shown and the app panel hidden.
    expect(projectPanel).not.toHaveAttribute('hidden');
    expect(appPanel).toHaveAttribute('hidden');

    // Switching flips which is hidden (still both present).
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    expect(screen.getByTestId('settings-project')).toHaveAttribute('hidden');
    expect(screen.getByTestId('settings-app')).not.toHaveAttribute('hidden');
  });

  // review #2: focus must FOLLOW the arrow (WAI-ARIA tablist). Fire each keyDown on the
  // element that currently HAS focus so the test fails if the dialog only setTab()s
  // without moving DOM focus. Selection is read from aria-selected (both panels are
  // always rendered, review #3, so panel presence alone can no longer prove the switch).
  it('ArrowRight / ArrowLeft move the selected tab AND DOM focus (wrapping)', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    const projectTab = screen.getByTestId('settings-tab-project');
    const appTab = screen.getByTestId('settings-tab-app');
    // 3 つ目のタブ「保存とバックアップ」。
    const backupTab = screen.getByTestId('settings-tab-backup');

    projectTab.focus();
    // project → app on ArrowRight.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(appTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(appTab);

    // app → backup → project on ArrowRight (wrap).
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(backupTab).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(projectTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(projectTab);

    // project → backup on ArrowLeft (wrap the other way).
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(backupTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(backupTab);
  });
});

describe('confirm routes to the correct scope (受け入れ基準 3 / 教訓 5.36)', () => {
  it('project edit dirty-marks the project document, not app-level', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '12345' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    const s = store.getState();
    expect(s.projectSettings.equatorLengthKm).toBe(12345);
    expect(s.projectDirty).toBe(true); // 教訓 5.36: project setting marks dirty.
    expect(s.lastSettingsChange?.scope).toBe('project');
  });

  // 1-3: アプリ全体設定はプロジェクトのファイルに入らない（アプリ側の設定ファイル）ので、
  // 変えてもプロジェクトは未保存にならない。
  it('app edit does NOT dirty-mark the project (1-3)', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);

    fireEvent.click(screen.getByTestId('settings-tab-app'));
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.renderFps), { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    const s = store.getState();
    expect(s.appSettings.snapDistancePx).toBe(80);
    expect(s.appSettings.renderFps).toBe(30);
    expect(s.projectDirty).toBe(false); // アプリ側の設定ファイルへ書く（プロジェクトは未保存にしない）。
    expect(s.lastSettingsChange?.scope).toBe('app');
  });
});

describe('immediate reflection through the store subscription (FR-109 / FR-110)', () => {
  it('a confirmed grid change notifies subscribers (no restart, 受け入れ基準 1)', () => {
    const store = makeStore();
    const seen: number[] = [];
    store.subscribe((s) => seen.push(s.projectSettings.gridOpacity));

    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridOpacity), { target: { value: '0.2' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    expect(seen).toContain(0.2);
    expect(store.getState().projectSettings.gridOpacity).toBeCloseTo(0.2);
  });

  // 設定ダイアログでタイムライン範囲を前方シフトしても confirm が例外を投げないこと
  // （設定の部分適用＋クラッシュにならない）。The confirm loop wrote changed project keys one at a
  // time in PROJECT_SETTING_KEYS order (timelineMinYear BEFORE timelineMaxYear), and the
  // per-key store path derives the timeline state after EACH single write. Shifting the
  // whole range FORWARD ([0,10000]→[20000,30000], both bounds valid, draft min<max) first
  // committed {min:20000, max:10000(old)} — an inverted range that throws in
  // deriveTimelineState — so confirm threw INSIDE the click handler with other keys
  // already partially applied. The fix writes both bounds in ONE transaction, so a
  // forward shift confirms cleanly and reflects the new range immediately.
  it('a forward timeline-range shift confirms without throwing (finding bughunt2)', () => {
    const store = makeStore();
    // Park currentTime inside the OLD default range [0,10000].
    store.getState().setCurrentTime(timePointYear(5000), TIME_CHANGE_SOURCE.NumericJump);
    // Also change a NON-timeline key that sorts BEFORE the timeline keys, to prove the
    // pre-fix partial-application (equatorLengthKm is written, timelineMaxYear is not).
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '12345' } });
    // Shift the whole window forward: both bounds valid (20000 < 30000).
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMinYear), { target: { value: '20000' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: '30000' } });

    // Pre-fix this click threw an uncaught error escaping the handler; it must not now.
    expect(() => fireEvent.click(screen.getByTestId('settings-save'))).not.toThrow();

    const s = store.getState();
    // Both timeline bounds were applied (no partial application).
    expect(s.projectSettings.timelineMinYear).toBe(20000);
    expect(s.projectSettings.timelineMaxYear).toBe(30000);
    // The non-timeline key was applied too.
    expect(s.projectSettings.equatorLengthKm).toBe(12345);
    // The derived slider range reflects the new window…
    expect(s.timelineMin).toEqual(timePointYear(20000));
    expect(s.timelineMax).toEqual(timePointYear(30000));
    // …and currentTime (5000) was outside the new range, clamped to the lower bound.
    expect(s.currentTime).toEqual(timePointYear(20000));
    expect(s.projectDirty).toBe(true);
  });

  // FR-13 グリッド ON/OFF切替 (受け入れ基準 9): the checkbox reflects the live setting,
  // toggles the draft, and persists through the SAME validate→updateProjectSetting
  // confirm flow — dirty-marking the project like every other project field (FR-109).
  it('toggles gridVisible via the checkbox and persists on confirm', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    const checkbox = screen.getByTestId('settings-grid-visible');
    // Default is 可視 (checked).
    expect(checkbox).toBeChecked();

    fireEvent.click(checkbox); // uncheck → hide grid
    fireEvent.click(screen.getByTestId('settings-save'));

    const s = store.getState();
    expect(s.projectSettings.gridVisible).toBe(false);
    expect(s.projectDirty).toBe(true);
    expect(s.lastSettingsChange?.scope).toBe('project');
  });
});

describe('グリッド色', () => {
  it('色を選んで［保存］すると、プロジェクトの設定が変わる', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    const input = screen.getByLabelText(PROJECT_FIELD_STRINGS.gridColor);
    expect(input).toHaveValue(DEFAULT_PROJECT_SETTINGS.gridColor);
    fireEvent.change(input, { target: { value: '#12ab34' } });
    expect(input).toHaveValue('#12ab34');
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(store.getState().projectSettings.gridColor).toBe('#12ab34');
    expect(store.getState().projectDirty).toBe(true);
  });
});

describe('validation + rejection (FR-115, 教訓 5.12 / 5.26, 受け入れ基準 7)', () => {
  it('FR-116: 色選びの画面で読めない値を入れても入力欄は色コード以外を返さない（対照）', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-palette-add'));
    const colors = [
      screen.getByLabelText(PROJECT_FIELD_STRINGS.gridColor),
      screen.getByLabelText(PROJECT_FIELD_STRINGS.gridEmphasisColor),
      screen.getByLabelText(SETTINGS_DIALOG_TEXT.customPaletteColorLabel('1')),
    ] as HTMLInputElement[];
    for (const input of colors) {
      expect(input.type).toBe('color');
      fireEvent.change(input, { target: { value: 'あか' } });
      expect(input.value).toMatch(/^#[0-9a-f]{6}$/);
    }
    fireEvent.click(screen.getByTestId('settings-save'));
    const p = store.getState().projectSettings;
    expect([p.gridColor, p.gridEmphasisColor, ...p.customPalette]).toHaveLength(3);
    for (const c of [p.gridColor, p.gridEmphasisColor, ...p.customPalette]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('rejects out-of-range FPS, shows the Japanese reason, leaves committed value untouched', () => {
    const store = makeStore();
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} />);
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.renderFps), { target: { value: '120' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    expect(screen.getByTestId('settings-errors')).toHaveTextContent(REJECTION.fpsRange);
    expect(store.getState().appSettings.renderFps).toBe(60); // 教訓 5.22: untouched.
    expect(onClose).not.toHaveBeenCalled(); // stays open to fix.
  });

  it('rejects min >= max year (FR-66) with the Japanese reason', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMinYear), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(screen.getByTestId('settings-errors')).toHaveTextContent(REJECTION.timelineOrder);
  });

  it('the rejection message is NOT cleared by an unrelated edit (教訓 5.12)', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(screen.getByTestId('settings-errors')).toBeInTheDocument();

    // An unrelated edit must NOT erase the reason.
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.projectName), { target: { value: 'abc' } });
    expect(screen.queryByTestId('settings-errors')).toBeInTheDocument();
  });
});

// 欄を空にして［保存］したとき、何も表示せずに前の値に戻る欄と、関係のない理由で
// 拒否される欄が混ざってはいけない。どの数値欄も、空なら閉じずに「その欄が空です」と
// 表示する。
describe('空の欄の［保存］（1-12）', () => {
  it('タイムライン最小年を空にすると、閉じずに空だと言う（黙って 0 のままにしない）', () => {
    const store = makeStore();
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} />);
    const input = screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMinYear);
    fireEvent.change(input, { target: { value: '' } });
    expect(input).toHaveValue(null);
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-errors')).toHaveTextContent(REJECTION.empty('timelineMinYear'));
  });

  it('タイムライン最大年を空にすると、最小と最大の順の話ではなく空だと言う', () => {
    const store = makeStore();
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(onClose).not.toHaveBeenCalled();
    const errors = screen.getByTestId('settings-errors');
    expect(errors).toHaveTextContent(REJECTION.empty('timelineMaxYear'));
    expect(errors).not.toHaveTextContent(REJECTION.timelineOrder);
  });

  it('赤道長・最大ズーム倍率・扁平率を空にすると、それぞれ空だと言う', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.zoomMax), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.flattening), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    const errors = screen.getByTestId('settings-errors');
    expect(errors).toHaveTextContent(REJECTION.empty('equatorLengthKm'));
    expect(errors).toHaveTextContent(REJECTION.empty('zoomMax'));
    expect(errors).toHaveTextContent(REJECTION.empty('flattening'));
    expect(errors).not.toHaveTextContent(REJECTION.equatorNonPositive);
  });

  it('アプリ全体設定の欄も、空なら閉じずに空だと言う', () => {
    const store = makeStore();
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} />);
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.renderFps), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(onClose).not.toHaveBeenCalled();
    const errors = screen.getByTestId('settings-errors');
    expect(errors).toHaveTextContent(REJECTION.empty('renderFps'));
    expect(errors).toHaveTextContent(REJECTION.empty('snapDistancePx'));
    expect(errors).not.toHaveTextContent(REJECTION.fpsRange);
    expect(store.getState().appSettings.snapDistancePx).toBe(50);
  });
});

describe('draft discard + no-op guard (教訓 5.2 / 5.24, 受け入れ基準 6)', () => {
  it('cancel discards the draft: re-opening shows the committed value', () => {
    const store = makeStore();
    const { unmount } = render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '99999' } });
    fireEvent.click(screen.getByTestId('settings-cancel'));
    expect(store.getState().projectSettings.equatorLengthKm).toBe(
      DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
    );
    unmount();

    // Re-open: the draft is fresh from the committed value (no leak, 教訓 5.2).
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm)).toHaveValue(
      DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
    );
  });

  it('a backdrop click discards the draft', () => {
    const store = makeStore();
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), { target: { value: '777' } });
    fireEvent.click(screen.getByTestId('settings-backdrop'));
    expect(store.getState().projectSettings.equatorLengthKm).toBe(
      DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('confirming with no change does not dirty-mark or notify (教訓 5.24)', () => {
    const store = makeStore();
    const calls: unknown[] = [];
    store.subscribe(() => calls.push(1));
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(store.getState().projectDirty).toBe(false);
    expect(store.getState().lastSettingsChange).toBeNull();
    expect(calls).toHaveLength(0); // no store write at all.
  });
});

describe('custom palette management (FR-109 / FR-102)', () => {
  it('adds a palette color in the draft, persists on confirm', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-palette-add'));
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(store.getState().projectSettings.customPalette).toEqual(['#000000']);
  });
});

// FR-73: プロジェクト設定の［保存］1 回は、取り消しの 1 手になる命令（commitProjectSettingsChange）
// を 1 回だけ通る。パレット（所有者の裁定で 1 手で戻せる）も、プロジェクト名・時間軸の
// 範囲などのほかのキーも同じ 1 手に入る。ストアへのキーごとの書き込みは使わない（使うと取り消しの
// 履歴に載らず、直後の Ctrl+Z がその前の別の編集を通知なく戻した）。
describe('project settings confirm routes to ONE undoable command (1-4)', () => {
  /** A port whose per-key writes are spied and whose undoable seam is a stub. */
  function spyPort(store: StoreApi<SessionStore<TestDomain>>): {
    port: SettingsStorePort;
    updateProjectSetting: ReturnType<typeof vi.fn>;
    setProjectTimelineRangeYears: ReturnType<typeof vi.fn>;
    commitProjectSettingsChange: ReturnType<typeof vi.fn>;
  } {
    const s = store.getState();
    const updateProjectSetting = vi.fn(s.updateProjectSetting);
    const setProjectTimelineRangeYears = vi.fn(s.setProjectTimelineRangeYears);
    const commitProjectSettingsChange = vi.fn();
    return {
      port: {
        projectSettings: s.projectSettings,
        appSettings: s.appSettings,
        projectLoadNonce: s.projectLoadNonce,
        updateProjectSetting: updateProjectSetting as SettingsStorePort['updateProjectSetting'],
        setProjectTimelineRangeYears,
        updateAppSetting: s.updateAppSetting,
        commitProjectSettingsChange,
      },
      updateProjectSetting,
      setProjectTimelineRangeYears,
      commitProjectSettingsChange,
    };
  }

  it('name + timeline + palette in one save → ONE command with the whole validated settings, no per-key write', () => {
    const store = makeStore();
    const { port, updateProjectSetting, setProjectTimelineRangeYears, commitProjectSettingsChange } =
      spyPort(store);
    render(<SettingsDialog store={port} canEdit onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.projectName), { target: { value: '三回目の名前' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMinYear), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: '5000' } });
    fireEvent.click(screen.getByTestId('settings-palette-add'));
    fireEvent.click(screen.getByTestId('settings-save'));

    expect(commitProjectSettingsChange).toHaveBeenCalledTimes(1);
    expect(commitProjectSettingsChange).toHaveBeenCalledWith({
      ...DEFAULT_PROJECT_SETTINGS,
      projectName: '三回目の名前',
      timelineMinYear: 1000,
      timelineMaxYear: 5000,
      customPalette: ['#000000'],
    });
    expect(updateProjectSetting).not.toHaveBeenCalled();
    expect(setProjectTimelineRangeYears).not.toHaveBeenCalled();
  });

  it('an app-only change does not fire the project command', () => {
    const store = makeStore();
    const { port, commitProjectSettingsChange } = spyPort(store);
    render(<SettingsDialog store={port} canEdit onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx), { target: { value: '12' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(commitProjectSettingsChange).not.toHaveBeenCalled();
    expect(store.getState().appSettings.snapDistancePx).toBe(12);
  });

  // 選んだ背景地図の画像は［保存］まで効かせず、［キャンセル］で捨てる。
  it('背景地図の画像を選んだだけ（設定は同じ）でも［保存］は命令を 1 回通る', () => {
    const store = makeStore();
    const { port, commitProjectSettingsChange } = spyPort(store);
    const discard = vi.fn();
    render(
      <SettingsDialog
        store={{ ...port, hasStagedBaseMap: () => true, discardStagedBaseMap: discard }}
        canEdit
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(commitProjectSettingsChange).toHaveBeenCalledTimes(1);
    expect(discard).not.toHaveBeenCalled();
  });

  it('［キャンセル］は選んだだけの背景地図の画像を捨て、命令は通らない', () => {
    const store = makeStore();
    const { port, commitProjectSettingsChange } = spyPort(store);
    const discard = vi.fn();
    render(
      <SettingsDialog
        store={{ ...port, hasStagedBaseMap: () => true, discardStagedBaseMap: discard }}
        canEdit
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('settings-cancel'));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(commitProjectSettingsChange).not.toHaveBeenCalled();
  });
});

describe('base-map replace起動点 (受け入れ基準 1)', () => {
  it('invokes the host request handler (U18 does the replacement)', () => {
    const store = makeStore();
    const onRequest = vi.fn();
    render(
      <SettingsDialog
        store={portFrom(store)}
        canEdit
        onClose={() => {}}
        onRequestBasemapReplace={onRequest}
      />,
    );
    fireEvent.click(screen.getByTestId('settings-basemap-replace'));
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  it('disables the control when no handler is provided', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    expect(screen.getByTestId('settings-basemap-replace')).toBeDisabled();
  });
});

describe('useSettingsDialog confirm outcome (教訓 5.26 テスト可能な戻り値)', () => {
  // A tiny harness component that exposes the hook's confirm() return value.
  function Harness(props: {
    readonly store: SettingsStorePort;
    /** K-6: 省略時は「直せる」。false を渡すと「読むだけ」の編集可否の判定を試せる。 */
    readonly canEdit?: boolean;
    readonly onResult: (r: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>) => void;
  }): JSX.Element {
    const dialog = useSettingsDialog(props.store, props.canEdit ?? true);
    return (
      <div>
        <input
          aria-label="eq"
          type="number"
          value={dialog.projectDraft.equatorLengthKm}
          onChange={(e) => dialog.setProjectField('equatorLengthKm', Number(e.target.value))}
        />
        <input
          aria-label="snap"
          type="number"
          value={dialog.appDraft.snapDistancePx}
          onChange={(e) => dialog.setAppField('snapDistancePx', Number(e.target.value))}
        />
        <button type="button" data-testid="harness-confirm" onClick={() => props.onResult(dialog.confirm())}>
          go
        </button>
      </div>
    );
  }

  it('returns NoOp when nothing changed', () => {
    const store = makeStore();
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(<Harness store={portFrom(store)} onResult={(r) => results.push(r)} />);
    fireEvent.click(screen.getByTestId('harness-confirm'));
    expect(results[0]?.status).toBe(CONFIRM_STATUS.NoOp);
    expect(results[0]?.changedProject).toEqual([]);
  });

  it('returns Applied with the changed keys', () => {
    const store = makeStore();
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(<Harness store={portFrom(store)} onResult={(r) => results.push(r)} />);
    fireEvent.change(screen.getByLabelText('eq'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('harness-confirm'));
    expect(results[0]?.status).toBe(CONFIRM_STATUS.Applied);
    expect(results[0]?.changedProject).toEqual(['equatorLengthKm']);
  });

  it('returns Rejected with Japanese reasons for an invalid value', () => {
    const store = makeStore();
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(<Harness store={portFrom(store)} onResult={(r) => results.push(r)} />);
    fireEvent.change(screen.getByLabelText('eq'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('harness-confirm'));
    expect(results[0]?.status).toBe(CONFIRM_STATUS.Rejected);
    expect(results[0]?.errors.some((e) => e.message === REJECTION.equatorNonPositive)).toBe(true);
  });

  // K-6「読むだけ」の制限は**見た目ではなく確定処理**にある（教訓 5.13）。ここでは入力を disabled
  // にしないテスト用ハーネスから意図的に下書きを変更し、それでも 1 件も保存されないことを確かめる。
  // 画面側の disabled は view-only-gate.test.tsx の表で確認する。
  it('「読むだけ」では、下書きを汚してから確定してもプロジェクト設定を 1 件も書かない', () => {
    const store = makeStore();
    const before = store.getState().projectSettings.equatorLengthKm;
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(
      <Harness store={portFrom(store)} canEdit={false} onResult={(r) => results.push(r)} />,
    );
    fireEvent.change(screen.getByLabelText('eq'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('harness-confirm'));

    expect(results[0]?.changedProject).toEqual([]);
    expect(results[0]?.status).toBe(CONFIRM_STATUS.NoOp);
    expect(store.getState().projectSettings.equatorLengthKm).toBe(before);
    // 保存ファイルの中身を触っていないので「未保存」も立たない（教訓 5.36 の保存文脈）。
    expect(store.getState().projectDirty).toBe(false);
  });

  it('「読むだけ」でもアプリ全体設定は確定できる（所有者裁定: プロジェクトに属さない設定は変更可）', () => {
    const store = makeStore();
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(
      <Harness store={portFrom(store)} canEdit={false} onResult={(r) => results.push(r)} />,
    );
    fireEvent.change(screen.getByLabelText('snap'), { target: { value: '80' } });
    fireEvent.click(screen.getByTestId('harness-confirm'));

    expect(results[0]?.status).toBe(CONFIRM_STATUS.Applied);
    expect(results[0]?.changedApp).toEqual(['snapDistancePx']);
    expect(store.getState().appSettings.snapDistancePx).toBe(80);
  });

  it('「読むだけ」では、直せないプロジェクト値の巻き添えでアプリ全体設定まで拒否しない', () => {
    // 下書きのプロジェクト値が不正でも、「読むだけ」ではそれを直す手段が画面に無い。
    // ここで確定全体を拒むと、変更してよいはずのアプリ全体設定が永久に保存できなくなる。
    const store = makeStore();
    const results: ReturnType<ReturnType<typeof useSettingsDialog>['confirm']>[] = [];
    render(
      <Harness store={portFrom(store)} canEdit={false} onResult={(r) => results.push(r)} />,
    );
    fireEvent.change(screen.getByLabelText('eq'), { target: { value: '0' } }); // 不正な赤道長
    fireEvent.change(screen.getByLabelText('snap'), { target: { value: '80' } });
    fireEvent.click(screen.getByTestId('harness-confirm'));

    expect(results[0]?.status).toBe(CONFIRM_STATUS.Applied);
    expect(results[0]?.errors).toEqual([]);
    expect(store.getState().appSettings.snapDistancePx).toBe(80);
    // 不正だったプロジェクト値のほうは 1 件も書かれていない。
    expect(results[0]?.changedProject).toEqual([]);
    expect(store.getState().projectSettings.equatorLengthKm).toBe(
      DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
    );
  });
});

// K-6「読むだけ」の画面側（教訓 5.13 / 所有者裁定）。プロジェクト設定タブの部品は 1 つ残らず無効、
// アプリ全体設定タブは操作できるまま、そして「設定を読む」こと自体は止めない。
describe('K-6「読むだけ」ではプロジェクト設定に触れない（教訓 5.13 / 5.36）', () => {
  /** プロジェクト設定タブの入力（＝保存ファイルに入る側）の全件。 */
  const PROJECT_INPUT_LABELS: readonly string[] = [
    'プロジェクト名',
    '説明',
    '赤道長 (km)',
    '扁平率',
    '時間軸の最小年',
    '時間軸の最大年',
    '最小ズーム倍率',
    '最大ズーム倍率',
    'グリッドを表示',
    'グリッド間隔',
    'グリッド色',
    'グリッド不透明度',
    PROJECT_FIELD_STRINGS.gridEmphasisColor,
    PROJECT_FIELD_STRINGS.gridEmphasisOpacity,
    '面情報ラベルの表示閾値（画面占有率）',
    '新規の面の自動配色を既定で有効にする',
  ];

  it('プロジェクト設定の入力がすべて無効になり、理由が画面に出る', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit={false} onClose={() => {}} />);
    for (const label of PROJECT_INPUT_LABELS) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    expect(screen.getByTestId('settings-project-readonly')).toBeInTheDocument();
  });

  it('カスタムパレットの追加・変更・削除がすべて無効になる', () => {
    const store = makeStore();
    // 既存の色が 1 つある状態にして「色の変更」「削除」も確認する（空だと行が出ない）。
    store.getState().updateProjectSetting('customPalette', ['#123456']);
    render(<SettingsDialog store={portFrom(store)} canEdit={false} onClose={() => {}} />);
    expect(screen.getByTestId('settings-palette-add')).toBeDisabled();
    expect(screen.getByTestId('settings-palette-remove-0')).toBeDisabled();
    expect(screen.getByLabelText(SETTINGS_DIALOG_TEXT.customPaletteColorLabel('1'))).toBeDisabled();
  });

  it('ベースマップの差し替えは、結線があっても無効で、押しても起動しない', () => {
    const store = makeStore();
    const onRequest = vi.fn();
    render(
      <SettingsDialog
        store={portFrom(store)}
        canEdit={false}
        onClose={() => {}}
        onRequestBasemapReplace={onRequest}
      />,
    );
    const button = screen.getByTestId('settings-basemap-replace');
    expect(button).toBeDisabled();
    // 見た目だけの封鎖になっていないこと（教訓 5.13）: 押下経路でも弾く。
    fireEvent.click(button);
    expect(onRequest).not.toHaveBeenCalled();
  });

  it('面情報の名前の表示は、既定で土地の形に合わせ、「読むだけ」でも切り替えて保存できる', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit={false} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    const box = screen.getByLabelText(APP_FIELD_STRINGS.fitNamesToArea);
    expect(box).toBeChecked();
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(store.getState().appSettings.fitNamesToArea).toBe(false);
  });

  it('アプリ全体設定の入力は「読むだけ」でも有効なまま', () => {
    const store = makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit={false} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    for (const label of [
      '頂点を移動するときの吸着の許容範囲 (px)',
      '描画更新頻度 (FPS)',
      '全頂点マーカー表示上限',
      '「元に戻す」の履歴上限',
      APP_FIELD_STRINGS.fitNamesToArea,
      '重なりの解決画面の使い方を表示する',
    ]) {
      expect(screen.getByLabelText(label)).toBeEnabled();
    }
  });

  it('「直せる」ときは同じ入力がすべて有効で、理由の表示も出ない（検査が空振りしていない証）', () => {
    const store = makeStore();
    store.getState().updateProjectSetting('customPalette', ['#123456']);
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} />);
    for (const label of PROJECT_INPUT_LABELS) {
      expect(screen.getByLabelText(label)).toBeEnabled();
    }
    expect(screen.getByTestId('settings-palette-add')).toBeEnabled();
    expect(screen.getByTestId('settings-palette-remove-0')).toBeEnabled();
    expect(screen.queryByTestId('settings-project-readonly')).toBeNull();
  });
});

// --- 保存とバックアップ（G-5 / FR-108、V12 の合格条件④）--------------------------

describe('保存とバックアップ（増分 8D）', () => {
  function fakePort(
    over: Partial<BackupSettingsPort> = {},
    count: BackupCount = { basis: 'file', sourceName: 'w.gimoza', count: 2 },
  ): BackupSettingsPort & { readonly writes: Partial<AppPrefs>[] } {
    const writes: Partial<AppPrefs>[] = [];
    let current: AppPrefs = DEFAULT_APP_PREFS;
    return {
      writes,
      readAppPrefs: vi.fn(async () => current),
      writeAppPrefs: vi.fn(async (patch: Partial<AppPrefs>): Promise<AppPrefsWriteResult> => {
        writes.push(patch);
        current = { ...current, ...patch };
        return { ok: true, prefs: current };
      }),
      countBackups: vi.fn(async () => count),
      ...over,
    };
  }

  async function openBackupTab(port: BackupSettingsPort, onClose = (): void => {}): Promise<void> {
    const store = makeStore();
    render(
      <SettingsDialog store={portFrom(store)} canEdit onClose={onClose} backupPort={port} />,
    );
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-interval')).toHaveValue(5),
    );
  }

  it.each(['accept', 'refuse'] as const)('B400: 先に答えずに設定やバックアップを書かない (%s)', async (mode) => {
    const store = makeStore();
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    const close = vi.fn();
    const calls: string[] = [];
    const commit = vi.fn(() => { calls.push('project'); return mode === 'accept'; });
    const writeApp = vi.fn(() => { calls.push('app'); });
    render(<SettingsDialog store={{
      ...portFrom(store), prepareProjectSettingsChange: () => ({ needsPropertyConsent: true, commit }),
      updateAppSetting: writeApp,
    }} canEdit onClose={close} backupPort={port} />);
    fireEvent.click(screen.getByTestId('settings-palette-add'));
    fireEvent.click(screen.getByTestId('settings-tab-app'));
    fireEvent.change(screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx), { target: { value: '12' } });
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-interval')).toHaveValue(5));
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(calls).toEqual([]);
    expect(port.writes).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('settings-property-keep'));
    expect(screen.getByTestId('settings-backup-interval')).toHaveValue(15);
    expect(calls).toEqual([]);
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('settings-save'));
    fireEvent.click(screen.getByTestId('settings-property-discard'));
    expect(calls).toEqual(mode === 'accept' ? ['project', 'app'] : ['project']);
    if (mode === 'accept') {
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(port.writes).toEqual([expect.objectContaining({ autoSaveIntervalMinutes: 15 })]);
    } else {
      expect(close).not.toHaveBeenCalled();
      expect(port.writes).toEqual([]);
      expect(screen.getByTestId('settings-property-consent-notice')).toBeInTheDocument();
    }
  });

  it('保存してある間隔・世代数を出し、いま溜まっている世代の数も出す', async () => {
    const port = fakePort();
    await openBackupTab(port);
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(10);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent(
        'w.gimoza の世代は現在 2 個あります',
      ),
    );
  });

  it('［適用］で間隔と世代数をその場で書き、ダイアログは閉じない（V12 の手順 (b)）', async () => {
    const port = fakePort();
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-applied')).toBeInTheDocument());
    expect(port.writes).toEqual([{ autoSaveIntervalMinutes: 10, backupGenerations: 20 }]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('変えた項目だけを書く（設定ファイルを読めず既定値を出していても、触っていない世代数を既定値で上書きしない。B963）', async () => {
    const port = fakePort();
    await openBackupTab(port);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-applied')).toBeInTheDocument());
    expect(port.writes).toEqual([{ autoSaveIntervalMinutes: 10 }]);
  });

  it('範囲外は理由を出して書かない（0 分・101 世代・小数・世代 1）', async () => {
    const port = fakePort();
    await openBackupTab(port);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '101' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-interval-error')).toHaveTextContent(
        BACKUP_SETTINGS_STRINGS.intervalInvalid,
      ),
    );
    expect(screen.getByTestId('settings-backup-generations-error')).toHaveTextContent(
      BACKUP_SETTINGS_STRINGS.generationsInvalid,
    );
    // 下限は 2（1 では戻せない）。欄の min も同じ定数から引く。
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generations-error')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('settings-backup-generations')).toHaveAttribute('min', '2');
    expect(port.writes).toEqual([]);
  });

  it('［適用］を押さずにダイアログの［保存］を押しても、打った値は書く（黙って捨てない）', async () => {
    const port = fakePort();
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() =>
      expect(port.writes).toEqual([{ autoSaveIntervalMinutes: 15 }]),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('［保存］でも範囲外なら閉じずにこの節を開いて理由を出す', async () => {
    const port = fakePort();
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByTestId('settings-tab-project'));
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-tab-backup')).toHaveAttribute('aria-selected', 'true'),
    );
    expect(await screen.findByTestId('settings-backup-interval-error')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
  });

  it('世代が 0 個なら、まだ無いと言う', async () => {
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 0 });
    await openBackupTab(port);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent(
        BACKUP_SETTINGS_STRINGS.generationNone,
      ),
    );
  });

  it('どのファイルの世代か分からない（新規など）ときは「無い」と言わない（手直し）', async () => {
    const port = fakePort({}, { basis: 'none' });
    await openBackupTab(port);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent(
        BACKUP_SETTINGS_STRINGS.generationNoBasis,
      ),
    );
    expect(screen.getByTestId('settings-backup-generation-count')).not.toHaveTextContent(
      BACKUP_SETTINGS_STRINGS.generationNone,
    );
    // 下げても数は出せないが、消えることは先に知らせる。司令塔の決定 2-3: 数が
    // 分からなくても **必ず確認を挟む**（ほかのファイルの世代は次に保存したときに消える）。
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '3' } });
    expect(screen.getByTestId('settings-backup-shrink-generic')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    expect(await screen.findByTestId('backup-shrink')).toHaveTextContent(
      BACKUP_SETTINGS_STRINGS.shrinkConfirmGeneric(3),
    );
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('backup-shrink-confirm'));
    await waitFor(() => expect(port.writes).toEqual([{ backupGenerations: 3 }]));
  });

  // --- 世代数を下げると、次の保存で古い世代がまとめて黙って消える ----------------------

  it('世代数を下げて世代が消えるなら、先に数を出し、［適用］では確認を挟む。やめれば値は戻る', async () => {
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    await openBackupTab(port);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent('10 個'),
    );
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '2' } });
    // 10 個ある → 次の保存で 1 個足して 2 個に減らす → 9 個消える。
    expect(screen.getByTestId('settings-backup-shrink-preview')).toHaveTextContent(
      BACKUP_SETTINGS_STRINGS.shrinkPreview('w.gimoza', 9, 2),
    );
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    const confirm = await screen.findByTestId('backup-shrink');
    expect(confirm).toHaveTextContent(BACKUP_SETTINGS_STRINGS.shrinkConfirm('w.gimoza', 9));
    expect(port.writes).toEqual([]);

    fireEvent.click(screen.getByTestId('backup-shrink-cancel'));
    expect(screen.queryByTestId('backup-shrink')).toBeNull();
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(10);
    expect(port.writes).toEqual([]);

    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    fireEvent.click(await screen.findByTestId('backup-shrink-confirm'));
    await waitFor(() => expect(port.writes).toEqual([{ backupGenerations: 2 }]));
    expect(await screen.findByTestId('settings-backup-applied')).toBeInTheDocument();
  });

  it('［保存］でも世代が消えるなら確認を挟んで留まり、「この数にする」で書けたら閉じる', async () => {
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent('10 個'),
    );
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('settings-tab-project'));
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(await screen.findByTestId('backup-shrink')).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-backup')).toHaveAttribute('aria-selected', 'true');
    expect(onClose).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('backup-shrink-confirm'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(port.writes).toEqual([{ backupGenerations: 5 }]);
  });

  it('B1541: 世代が消える確認でやめたら、プロジェクト設定も確定していない', async () => {
    const store = makeStore();
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    const onClose = vi.fn();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={onClose} backupPort={port} />);
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm), {
      target: { value: '12345' },
    });
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-interval')).toHaveValue(5));
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(await screen.findByTestId('backup-shrink')).toBeInTheDocument();
    // 確認に答える前は、プロジェクト設定もバックアップ設定も書かれていない。
    expect(store.getState().projectSettings.equatorLengthKm).not.toBe(12345);
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('backup-shrink-cancel'));
    expect(store.getState().projectSettings.equatorLengthKm).not.toBe(12345);
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(10);
    expect(onClose).not.toHaveBeenCalled();
    // 世代数を戻したまま保存し直せば、プロジェクト設定だけが確定して閉じる。
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(store.getState().projectSettings.equatorLengthKm).toBe(12345);
    expect(port.writes).toEqual([]);
  });

  it('B1543: プロジェクトが替わったら世代の数を数え直す', async () => {
    const store = makeStore();
    let count: BackupCount = { basis: 'file', sourceName: 'old.gimoza', count: 10 };
    const port = fakePort({ countBackups: vi.fn(async () => count) });
    const { rerender } = render(
      <SettingsDialog store={portFrom(store)} canEdit onClose={() => {}} backupPort={port} />,
    );
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent(
        'old.gimoza の世代は現在 10 個あります',
      ),
    );
    count = { basis: 'file', sourceName: 'new.gimoza', count: 3 };
    rerender(
      <SettingsDialog
        store={{ ...portFrom(store), projectLoadNonce: store.getState().projectLoadNonce + 1 }}
        canEdit
        onClose={() => {}}
        backupPort={port}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent(
        'new.gimoza の世代は現在 3 個あります',
      ),
    );
  });

  it('B1545: 世代が消える確認の間にプロジェクトが替わったら、確認を取り下げて何も確定しない', async () => {
    const store = makeStore();
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    const onClose = vi.fn();
    const { rerender } = render(
      <SettingsDialog store={portFrom(store)} canEdit onClose={onClose} backupPort={port} />,
    );
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-interval')).toHaveValue(5));
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(await screen.findByTestId('backup-shrink')).toBeInTheDocument();
    rerender(
      <SettingsDialog
        store={{ ...portFrom(store), projectLoadNonce: store.getState().projectLoadNonce + 1 }}
        canEdit
        onClose={onClose}
        backupPort={port}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('backup-shrink')).toBeNull());
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(10);
    expect(port.writes).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('B1541: 世代の確認に答えた後に別の確認でやめても、保存し直しで世代の確認を繰り返さない', async () => {
    const store = makeStore();
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 10 });
    const commit = vi.fn(() => true);
    render(<SettingsDialog store={{
      ...portFrom(store), prepareProjectSettingsChange: () => ({ needsPropertyConsent: true, commit }),
    }} canEdit onClose={() => {}} backupPort={port} />);
    fireEvent.click(screen.getByTestId('settings-palette-add'));
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-interval')).toHaveValue(5));
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    fireEvent.click(await screen.findByTestId('backup-shrink-confirm'));
    // 次に面情報の破棄確認が出る。ここでやめる。
    fireEvent.click(await screen.findByTestId('settings-property-keep'));
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('settings-save'));
    // 世代の確認は繰り返さず、面情報の確認へ進む。
    expect(screen.queryByTestId('backup-shrink')).toBeNull();
    fireEvent.click(await screen.findByTestId('settings-property-discard'));
    await waitFor(() => expect(port.writes).toEqual([{ backupGenerations: 5 }]));
  });

  it('このファイルでは消える世代が無くても、下げたら確認を挟む（ほかのファイルの分。司令塔の決定 2-3）', async () => {
    const port = fakePort({}, { basis: 'file', sourceName: 'w.gimoza', count: 2 });
    await openBackupTab(port);
    await waitFor(() =>
      expect(screen.getByTestId('settings-backup-generation-count')).toHaveTextContent('2 個'),
    );
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '5' } });
    expect(screen.queryByTestId('settings-backup-shrink-preview')).toBeNull();
    expect(screen.getByTestId('settings-backup-shrink-generic')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    expect(await screen.findByTestId('backup-shrink')).toHaveTextContent(
      BACKUP_SETTINGS_STRINGS.shrinkConfirmGeneric(5),
    );
    expect(port.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('backup-shrink-confirm'));
    await waitFor(() => expect(port.writes).toEqual([{ backupGenerations: 5 }]));
  });

  it.each(['1','0','-1','2.5'])('第247 G4: 範囲外/整数でない世代数 %s は削除を予告しない',async value=>{
    const port=fakePort({}, {basis:'none'});
    await openBackupTab(port);
    fireEvent.change(screen.getByTestId('settings-backup-generations'),{target:{value}});
    expect(screen.queryByTestId('settings-backup-shrink-preview')).toBeNull();
    expect(screen.queryByTestId('settings-backup-shrink-generic')).toBeNull();
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(()=>expect(screen.getByTestId('settings-backup-generations-error')).toBeInTheDocument());
    expect(port.writes).toEqual([]);
    fireEvent.change(screen.getByTestId('settings-backup-generations'),{target:{value:'2'}});
    expect(screen.getByTestId('settings-backup-shrink-generic')).toBeInTheDocument();
  });

  it('上げたときは確認を挟まない', async () => {
    const port = fakePort({}, { basis: 'none' });
    await openBackupTab(port);
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '30' } });
    expect(screen.queryByTestId('settings-backup-shrink-generic')).toBeNull();
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(() => expect(port.writes).toEqual([{ backupGenerations: 30 }]));
    expect(screen.queryByTestId('backup-shrink')).toBeNull();
  });

  // --- 書き込みの失敗と、応答の競合 -----------------------------------------------------

  it('書けなかったら理由を出し、入力は残す。［保存］なら閉じない', async () => {
    const message = '設定をファイルに書き込めませんでした（EACCES）。値は変更していません。';
    const port = fakePort({
      writeAppPrefs: vi.fn(async () => ({ ok: false as const, prefs: DEFAULT_APP_PREFS, message })),
    });
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    expect(await screen.findByTestId('settings-backup-write-error')).toHaveTextContent(message);
    expect(screen.queryByTestId('settings-backup-applied')).toBeNull();
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(20);

    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() => expect(port.writeAppPrefs).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('settings-tab-backup')).toHaveAttribute('aria-selected', 'true'),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-backup-generations')).toHaveValue(20);
  });

  it('書き込みの口が例外でも、書けなかったことを言って入力を残す（例外の英語の文は出さない。B916）', async () => {
    const port = fakePort({
      writeAppPrefs: vi.fn(async () => {
        throw new Error('IPC');
      }),
    });
    await openBackupTab(port);
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    expect(await screen.findByTestId('settings-backup-write-error')).toHaveTextContent(/^設定をファイルに書き込めませんでした。値は変更していません。$/);
    expect(screen.getByTestId('settings-backup-interval')).toHaveValue(30);
  });

  it('書き込み中は欄とボタンを止め、［保存］は書けるまで閉じない', async () => {
    let finish: ((r: AppPrefsWriteResult) => void) | null = null;
    const port = fakePort({
      writeAppPrefs: vi.fn(
        () =>
          new Promise<AppPrefsWriteResult>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    screen.getByTestId('settings-backup-interval').focus();
    fireEvent.change(screen.getByTestId('settings-backup-interval'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() => expect(screen.getByTestId('settings-backup-interval')).toBeDisabled());
    // 押せなくなった欄にフォーカスを残さない（ブラウザは後から外すので、Esc と Tab が画面に届かなくなる）。
    expect(screen.getByTestId('settings-dialog')).toHaveFocus();
    expect(screen.getByTestId('settings-backup-generations')).toBeDisabled();
    expect(screen.getByTestId('settings-backup-apply')).toBeDisabled();
    expect(screen.getByTestId('settings-save')).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      finish?.({ ok: true, prefs: { ...DEFAULT_APP_PREFS, autoSaveIntervalMinutes: 10 } });
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  // B602: 前の設定の画面が頼んだ書き込みの答えで、いま出ている画面を閉じない。
  it.each([
    ['そのまま書いた', 'settings-backup-interval', '10'],
    ['確認で変更を選んだ', 'settings-backup-generations', '5'],
  ] as const)('［保存］で%s後に画面が無くなっていたら、書けても閉じる合図を出さない', async (_name, field, value) => {
    let finish: ((r: AppPrefsWriteResult) => void) | null = null;
    const port = fakePort({
      writeAppPrefs: vi.fn(
        () =>
          new Promise<AppPrefsWriteResult>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const onClose = vi.fn();
    await openBackupTab(port, onClose);
    fireEvent.change(screen.getByTestId(field), { target: { value } });
    fireEvent.click(screen.getByTestId('settings-save'));
    await act(async () => {});
    const confirm = screen.queryByTestId('backup-shrink-confirm');
    if (confirm !== null) fireEvent.click(confirm);
    expect(port.writeAppPrefs).toHaveBeenCalledTimes(1);
    cleanup();
    await act(async () => {
      finish?.({ ok: true, prefs: DEFAULT_APP_PREFS });
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('下書きの検証は範囲内の整数だけを通す（世代の下限は 2）', () => {
    expect(validateBackupDraft('10', '20')).toEqual({
      ok: true,
      value: { autoSaveIntervalMinutes: 10, backupGenerations: 20 },
    });
    expect(validateBackupDraft('10', '2').ok).toBe(true);
    expect(validateBackupDraft('10', '1').ok).toBe(false);
    expect(validateBackupDraft('121', '2').ok).toBe(false);
    expect(validateBackupDraft('1.5', '2').ok).toBe(false);
    expect(validateBackupDraft('', '2').ok).toBe(false);
  });

  it('下げたときに次の保存で消える数（上げた・同じなら 0）', () => {
    expect(generationsToDelete(10, 10, 2)).toBe(9);
    expect(generationsToDelete(10, 10, 9)).toBe(2);
    expect(generationsToDelete(2, 10, 5)).toBe(0);
    expect(generationsToDelete(10, 10, 10)).toBe(0);
    expect(generationsToDelete(10, 5, 20)).toBe(0);
  });
});

describe('useBackupSettings — 応答が、待っている間に打った値を消さない（増分 8D の手直し）', () => {
  it('頼んだあとで打ち直した下書きは、応答で上書きしない', async () => {
    let finish: ((r: AppPrefsWriteResult) => void) | null = null;
    const port: BackupSettingsPort = {
      readAppPrefs: vi.fn(async () => DEFAULT_APP_PREFS),
      writeAppPrefs: vi.fn(
        () =>
          new Promise<AppPrefsWriteResult>((resolve) => {
            finish = resolve;
          }),
      ),
      countBackups: vi.fn(async (): Promise<BackupCount> => ({ basis: 'none' })),
    };
    const { result } = renderHook(() => useBackupSettings(port));
    await waitFor(() => expect(result.current.intervalDraft).toBe('5'));
    act(() => {
      result.current.setIntervalDraft('10');
    });
    let applying: Promise<unknown> = Promise.resolve();
    act(() => {
      applying = result.current.apply();
    });
    await waitFor(() => expect(result.current.writing).toBe(true));
    // 書き込み中の 2 度目の［適用］は落とす。
    await expect(result.current.apply()).resolves.toBe('busy');
    act(() => {
      result.current.setIntervalDraft('15');
    });
    await act(async () => {
      finish?.({ ok: true, prefs: { ...DEFAULT_APP_PREFS, autoSaveIntervalMinutes: 10 } });
      await applying;
    });
    expect(result.current.saved?.autoSaveIntervalMinutes).toBe(10);
    // 15 は残る（まだ書いていない変更として dirty）。
    expect(result.current.intervalDraft).toBe('15');
    expect(result.current.dirty).toBe(true);
  });
});

describe('読み込みの間の確定（B120）', () => {
  const during = () => {
    const store = makeStore();
    store.getState().setDocumentLoadActive(true);
    const refused = vi.fn();
    store.getState().addLoadRefusalListener(refused);
    const port: SettingsStorePort = {
      ...portFrom(store),
      refuseEditDuringLoad: store.getState().refuseEditDuringLoad,
    };
    return { store, port, refused };
  };

  it('書類を変える鍵を変えて保存しても、板を閉じず、入力を残し、理由を言い、何も書かない', () => {
    const { store, port, refused } = during();
    const onClose = vi.fn();
    render(<SettingsDialog store={port} canEdit onClose={onClose} />);
    const before = store.getState().projectSettings;
    const field = screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear);
    fireEvent.change(field, { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    expect(screen.getByTestId('settings-error-documentLoad')).toHaveTextContent(
      APP_STRINGS.editRefusedDuringLoad,
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(field).toHaveValue(9000);
    expect(store.getState().projectSettings).toBe(before);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('何も変えていなければ断らずに閉じる', async () => {
    const { port, refused } = during();
    const onClose = vi.fn();
    render(<SettingsDialog store={port} canEdit onClose={onClose} />);
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(refused).not.toHaveBeenCalled();
  });
});

// B215: 設定を開いたまま読み込み・新規作成で世代の印が変わったら、プロジェクト設定の下書きを作り
// 直す。パネル部品ごとの検査は HelpToolsController.test.tsx（実際のストアに接続して確認）で行い、
// ここでは下書きのルールを確認する。
describe('B215: プロジェクトが替わったときの下書きの作り直し', () => {
  const portWith = (
    projectSettings: SettingsStorePort['projectSettings'],
    projectLoadNonce: number,
    report: () => void,
  ): SettingsStorePort => ({
    projectSettings,
    appSettings: DEFAULT_APP_SETTINGS,
    projectLoadNonce,
    updateProjectSetting: vi.fn(),
    setProjectTimelineRangeYears: vi.fn(),
    updateAppSetting: vi.fn(),
    commitProjectSettingsChange: vi.fn(),
    reportProjectDraftDiscarded: report,
  });

  it('確定済みの値は打ちかけではないので、替わっても「捨てた」と言わない', () => {
    const report = vi.fn();
    const first = portWith(DEFAULT_PROJECT_SETTINGS, 0, report);
    const { result, rerender } = renderHook(({ port }) => useSettingsDialog(port, true), {
      initialProps: { port: first },
    });
    act(() => result.current.setProjectField('equatorLengthKm', 12345));
    // 保存とバックアップの確認待ちなどで、確定したあとも板が開いたままになる経路がある。
    act(() => {
      expect(result.current.confirm().status).toBe(CONFIRM_STATUS.Applied);
    });
    const next = { ...DEFAULT_PROJECT_SETTINGS, equatorLengthKm: 20000 };
    rerender({ port: portWith(next, 1, report) });
    expect(result.current.projectDraft).toBe(next);
    expect(report).not.toHaveBeenCalled();
  });

  it('アプリ全体設定の下書きと、その断りの理由は残す（プロジェクト側の理由だけ消す）', () => {
    const report = vi.fn();
    const { result, rerender } = renderHook(({ port }) => useSettingsDialog(port, true), {
      initialProps: { port: portWith(DEFAULT_PROJECT_SETTINGS, 0, report) },
    });
    act(() => {
      result.current.setProjectField('equatorLengthKm', Number.NaN);
      result.current.setAppField('renderFps', Number.NaN);
    });
    act(() => {
      expect(result.current.confirm().status).toBe(CONFIRM_STATUS.Rejected);
    });
    expect(result.current.errors.map((e) => e.field).sort()).toEqual(
      ['equatorLengthKm', 'renderFps'].sort(),
    );
    rerender({ port: portWith(DEFAULT_PROJECT_SETTINGS, 1, report) });
    expect(result.current.appDraft.renderFps).toBeNaN();
    expect(result.current.errors.map((e) => e.field)).toEqual(['renderFps']);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('B1542: 選んだ背景地図の画像も、プロジェクトが替わったら捨てて知らせる', () => {
    const report = vi.fn();
    const discard = vi.fn();
    const withStaged = (nonce: number): SettingsStorePort => ({
      ...portWith(DEFAULT_PROJECT_SETTINGS, nonce, report),
      hasStagedBaseMap: () => true,
      discardStagedBaseMap: discard,
    });
    const { rerender } = renderHook(({ port }) => useSettingsDialog(port, true), {
      initialProps: { port: withStaged(0) },
    });
    rerender({ port: withStaged(1) });
    expect(discard).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe('B1299: 保存できなかった理由は、次の適用の結果に合わせる',()=>{
  it.each(['5','0'])('失敗のあと %s を適用すると、古い書き込みの断りは残らない',async(draft)=>{
    const message='テスト用の書き込み拒否';
    const port: BackupSettingsPort = {
      readAppPrefs:async()=>DEFAULT_APP_PREFS,
      countBackups:async()=>({basis:'none'}),
      writeAppPrefs:vi.fn(async (): Promise<AppPrefsWriteResult> => ({ok:false,prefs:DEFAULT_APP_PREFS,message})),
    };
    const store=makeStore();
    render(<SettingsDialog store={portFrom(store)} canEdit onClose={()=>{}} backupPort={port}/>);
    fireEvent.click(screen.getByTestId('settings-tab-backup'));
    const interval=screen.getByTestId('settings-backup-interval');
    await waitFor(()=>expect(interval).toHaveValue(5));
    fireEvent.change(interval,{target:{value:'10'}});
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    expect(await screen.findByTestId('settings-backup-write-error')).toHaveTextContent(message);
    fireEvent.change(interval,{target:{value:draft}});
    fireEvent.click(screen.getByTestId('settings-backup-apply'));
    await waitFor(()=>expect(screen.queryByTestId('settings-backup-write-error')).not.toBeInTheDocument());
    if (draft === '0') {
      expect(screen.getByTestId('settings-backup-interval-error')).toHaveTextContent(BACKUP_SETTINGS_STRINGS.intervalInvalid);
    } else {
      expect(screen.queryByTestId('settings-backup-interval-error')).not.toBeInTheDocument();
    }
    expect(port.writeAppPrefs).toHaveBeenCalledTimes(1);
  });
});
