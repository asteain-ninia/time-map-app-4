// 命令がドメインのルート（root.uiSettings）に書いたプロジェクト設定を、ストアが確定・取り消し・やり
// 直しのいずれでも同じように自分の projectSettings へ反映する（教訓 5.23）。設定ダイアログの下書きと保存で、配色と
// 同じ値を読むためである。ここでは、パレットの変更を確定して確認する。

import { describe, expect, it } from 'vitest';

import { EMPTY_COMMAND_RESULT } from '../../domain/command/index';

import { createSessionStore } from './store';
import { DEFAULT_PROJECT_SETTINGS, type ProjectSettings } from './settings';

type PaletteSelection = Pick<ProjectSettings, 'customPalette'>;

/** An opaque test domain that carries a palette (like uiSettings.project). */
interface TestDomain {
  readonly tag: string;
  readonly palette: PaletteSelection;
}

const P0: PaletteSelection = { customPalette: [] };
const P1: PaletteSelection = { customPalette: ['#112244', '#334466'] };

/** ストアに入れた非パレットの値（グリッド 30 度）。ルートはパレットだけを持ち、残りはこれと同じ値として読む。 */
const SEEDED = { ...DEFAULT_PROJECT_SETTINGS, gridSpacingDeg: 30 };

/** A store whose readDomainProjectSettings reads the domain's palette (App's shape). */
function makeStore(initialDomain: TestDomain) {
  return createSessionStore<TestDomain>({
    initialDomain,
    domainEquals: (a, b) => a === b,
    readDomainProjectSettings: (d) => ({ ...SEEDED, ...d.palette }),
    initial: { projectSettings: SEEDED },
  });
}

describe('applyCommandResult — mirrors a committed palette into projectSettings (FR-109)', () => {
  it('reflects the custom palette the command wrote', () => {
    const store = makeStore({ tag: 'd0', palette: P0 });
    store.getState().applyCommandResult({ tag: 'd1', palette: P1 }, EMPTY_COMMAND_RESULT, undefined);

    const s = store.getState();
    expect(s.projectSettings.customPalette).toEqual(['#112244', '#334466']);
    expect(s.projectDirty).toBe(true);
  });

  it('is inert for a NON-palette command (same palette ⇒ same projectSettings reference)', () => {
    const store = makeStore({ tag: 'd0', palette: P0 });
    const before = store.getState().projectSettings;
    // A structural edit that carries the SAME palette must not allocate a new settings obj.
    store.getState().applyCommandResult({ tag: 'd1', palette: P0 }, EMPTY_COMMAND_RESULT, undefined);
    expect(store.getState().projectSettings).toBe(before);
  });
});

describe('readDomainProjectSettings omitted — mirror is skipped (honest absence)', () => {
  it('never touches projectSettings when no reader is injected', () => {
    const store = createSessionStore<TestDomain>({
      initialDomain: { tag: 'd0', palette: P0 },
      domainEquals: (a, b) => a === b,
      initial: {
        projectSettings: { ...DEFAULT_PROJECT_SETTINGS, customPalette: [...P0.customPalette] },
      },
    });
    const before = store.getState().projectSettings;
    store.getState().applyCommandResult({ tag: 'd1', palette: P1 }, EMPTY_COMMAND_RESULT, undefined);
    expect(store.getState().projectSettings).toBe(before); // reader absent ⇒ no mirror
  });
});
