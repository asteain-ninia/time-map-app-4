// FR-109 follow-up — createPaletteChangeCommand tests (ユーザー裁定: パレット変更は
// undoable な 1 コマンド). A default-palette change (defaultPaletteTheme /
// customPalette) is a whole-state-swap Command<DomainRoot> that writes ONLY the two
// palette fields of root.uiSettings.project, so recordCommand's maybeComposeAutoRecolor
// sees a PaletteTransition and rides the auto-recolor in the SAME undo unit. Driven as
// a pure unit (no store / no App): the root + palette + materialize fallback are passed.

import { describe, expect, it } from 'vitest';

import { isCompositeCommand } from '../../domain/command/command';
import type { DomainProject, UiSettings } from '../../domain/persistence/index';
import { createGeoParams } from '../../domain/geo/geo-params';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { createPaletteChangeCommand } from './palette-command';

const SETTINGS = {
  calendarId: 'gregorian' as const,
  geo: createGeoParams(40000, 0.0034),
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};
const BASEMAP = {
  source: 's',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

function uiSettingsWith(theme: string, palette: string[]): UiSettings {
  return {
    project: { ...DEFAULT_PROJECT_SETTINGS, defaultPaletteTheme: theme, customPalette: palette },
  };
}

function rootWith(uiSettings?: UiSettings): DomainProject {
  return uiSettings === undefined
    ? { histories: [], settings: SETTINGS, baseMap: BASEMAP }
    : { histories: [], settings: SETTINGS, baseMap: BASEMAP, uiSettings };
}

/** The materialize fallback App injects (toPersistedUiSettings of the live store). */
const materialize = (): UiSettings => uiSettingsWith('default', []);

describe('createPaletteChangeCommand — writes the 2 palette fields as a swap (FR-109)', () => {
  it('overwrites defaultPaletteTheme + customPalette in root.uiSettings.project only', () => {
    const root = rootWith(uiSettingsWith('default', ['#111111']));
    const cmd = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'ocean', customPalette: ['#112244', '#334466'] },
      materialize,
    );
    expect(cmd).not.toBeNull();
    const next = cmd!.execute(root).state;
    expect(next.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    expect(next.uiSettings?.project.customPalette).toEqual(['#112244', '#334466']);
    // Only the palette moved: histories / settings / baseMap / app survive by identity.
    expect(next.histories).toBe(root.histories);
    expect(next.settings).toBe(root.settings);
    expect(next.baseMap).toBe(root.baseMap);
    // …and every NON-palette uiSettings.project field is carried unchanged.
    expect(next.uiSettings?.project.gridSpacingDeg).toBe(
      root.uiSettings?.project.gridSpacingDeg,
    );
    expect(next.uiSettings?.project.zoomMax).toBe(root.uiSettings?.project.zoomMax);
  });

  it('is a single undo unit: execute→finalState, undo→baseline, redo→finalState', () => {
    const root = rootWith(uiSettingsWith('default', []));
    const cmd = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'ocean', customPalette: ['#abcdef'] },
      materialize,
    )!;
    expect(isCompositeCommand(cmd)).toBe(true);
    const exec = cmd.execute(root);
    expect(exec.state.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    const undo = cmd.undo(exec.state);
    expect(undo.state).toBe(root); // baseline restored by identity (whole-state swap)
    const redo = cmd.redo(undo.state);
    expect(redo.state.uiSettings?.project.customPalette).toEqual(['#abcdef']);
  });

  it('materializes uiSettings on the forward side only; undo restores the ORIGINAL root (pre-ui project)', () => {
    const root = rootWith(); // no uiSettings (pre-ui manifest)
    const cmd = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'ocean', customPalette: ['#010203'] },
      () => uiSettingsWith('default', []), // OLD palette = default/[]
    );
    expect(cmd).not.toBeNull();
    const next = cmd!.execute(root).state;
    // The finalState CARRIES a materialized uiSettings with the NEW palette…
    expect(next.uiSettings).toBeDefined();
    expect(next.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    expect(next.uiSettings?.project.customPalette).toEqual(['#010203']);
    // …and undo restores the ORIGINAL root (no uiSettings), so it value-equals the saved
    // file and the unsaved mark clears (GPT の審査, 1-4). 店の写し返しは節の無い根を既定の
    // 設定として読むので、店のパレットも古い値へ戻る（projectSettingsOfRoot）。
    const undoState = cmd!.undo(next).state;
    expect(undoState).toBe(root);
    expect(undoState.uiSettings).toBeUndefined();
  });

  it('no-op guard: returns null when the palette is unchanged (present uiSettings)', () => {
    const root = rootWith(uiSettingsWith('ocean', ['#112244']));
    const cmd = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'ocean', customPalette: ['#112244'] },
      materialize,
    );
    expect(cmd).toBeNull();
  });

  it('no-op guard: returns null when the materialized fallback already equals the palette', () => {
    const root = rootWith(); // no uiSettings → compares against the materialized fallback
    const cmd = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'default', customPalette: [] },
      () => uiSettingsWith('default', []),
    );
    expect(cmd).toBeNull();
  });

  it('detects a customPalette length / element change (deep compare, not identity)', () => {
    const root = rootWith(uiSettingsWith('default', ['#111111', '#222222']));
    const same = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'default', customPalette: ['#111111', '#222222'] },
      materialize,
    );
    expect(same).toBeNull(); // value-equal → no-op
    const changed = createPaletteChangeCommand(
      root,
      { defaultPaletteTheme: 'default', customPalette: ['#111111', '#333333'] },
      materialize,
    );
    expect(changed).not.toBeNull(); // one element differs → command
  });
});
