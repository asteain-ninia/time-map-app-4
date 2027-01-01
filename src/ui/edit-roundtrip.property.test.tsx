// 編集・設定の変更・取り消し・やり直し・保存・開き直しを混ぜた列で、記録が往復すること。画面と同じ店・履歴・確定の束ね・
// 開くときのそろえを通し、地図は描かない。見るのは次の 4 つ。
// - 取り消すと操作の前、やり直すと操作の後と同じ書類になる（設定も含む）。
// - 保存した中身を開くと同じ書類で、データ整合性チェックが何も言わず、もう一度保存しても同じ中身になる。
// - 1 手ごとに開き直した書類に同じ操作を続けた結果が、聞かれる重なりも含めて、開き直さずに続けた結果と同じ。
// - 未保存の印が消えているのは、中身が保存した時と同じときだけ。取り消しとやり直しで保存した時の中身へ戻ると消える。
// 材料は頂点を共有する 3 つの面で、2 つは上位領域を持ち、1 つは後の年の歴史の錨で角が動いている。

import { fcSeed } from '../test-setup';
import { act, cleanup, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createHistory } from '../domain/command/index';
import { checkConsistency, manifestToProject, projectsEqual, serialize } from '../domain/persistence/index';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { timePointYear } from '../domain/time/time-point';
import { allKinds, prepare, type Kind } from '../test-support/mixed-operations';
import type { DomainRoot } from './consistency-context';
import { alignOpenedProject } from './file-ops/align-opened-project';
import { BasemapStaging } from './file-ops/basemap-staging';
import { projectSettingsOfRoot, toPersistedUiSettings } from './file-ops/ui-settings-bridge';
import { aggOf, calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { createLiveExistenceResolver } from './live-existence';
import { PropertyDraftStatusStore } from './property/draft-status';
import { COMMAND_ID, CommandRegistry } from './shell/commands';
import { StatusMessageStore } from './shell/status-message';
import { EDIT_MODE } from './state/session';
import { createSessionStore } from './state/store';
import { useEditHistory, useUndoRedoCommands } from './state/useEditHistory';


const YEARS = [1000, 1010, 1020, 1030] as const;
type Step =
  | { readonly do: 'edit'; readonly kind: Kind; readonly target: number; readonly year: number }
  | { readonly do: 'undo' | 'redo' | 'save' | 'reopen' }
  | { readonly do: 'settings'; readonly value: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constant('edit' as const),
      kind: fc.constantFrom(...allKinds),
      target: fc.nat({ max: 15 }),
      year: fc.constantFrom(...YEARS),
    }),
  },
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom('undo' as const, 'undo' as const, 'redo' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constantFrom('save' as const, 'save' as const, 'reopen' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('settings' as const), value: fc.integer({ min: 60, max: 90 }) }) },
);

function sharedWorld(): DomainRoot {
  const at = (id: string, lon: number, lat: number) => [id, lon, lat] as const;
  const a = [at('a0', 0, 0), at('b0', 10, 0), at('b1', 10, 10), at('a1', 0, 10)];
  const b = [at('b0', 10, 0), at('c0', 20, 0), at('c1', 20, 10), at('b1', 10, 10)];
  const c = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 30, 10), at('c1', 20, 10)];
  const later = [at('c0', 20, 0), at('d0', 30, 0), at('d1', 34, 13), at('c1', 20, 10)];
  const ids = (ring: typeof a) => ring.map(([id]) => id);
  return project([
    hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
    hist('A', [{ year: 1000, features: [leafOf('A', ids(a), { parent: 'P' })], vertices: verts(a) }]),
    hist('B', [{ year: 1000, features: [leafOf('B', ids(b), { parent: 'P' })], vertices: verts(b) }]),
    hist('C', [
      { year: 1000, features: [leafOf('C', ids(c))], vertices: verts(c) },
      { year: 1020, features: [leafOf('C', ids(later))], vertices: verts(later) },
    ]),
  ]);
}

/** 保存する中身を、開く処理と同じ順で開く。開いた書類は、保存した書類と同じでなければならない。 */
function reopened(saved: string): DomainRoot {
  const parsed = parseManifest(JSON.parse(saved) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`開けない: ${JSON.stringify(parsed)}`);
  const { project: opened, moved, rewritten } = alignOpenedProject(manifestToProject(parsed.manifest), calendar);
  expect({ moved, rewritten }).toEqual({ moved: 0, rewritten: false });
  expect(JSON.stringify(serialize(opened))).toBe(saved);
  expect(checkConsistency(opened, calendar).inconsistencies).toEqual([]);
  return opened;
}

interface Seen {
  readonly edits: Set<Kind>;
  resolved: number;
  undone: number;
  redone: number;
  cleanAgain: number;
  reopened: number;
}

function bench(initial: DomainRoot) {
  let current: () => DomainRoot = () => initial;
  const store = createSessionStore<DomainRoot>({
    initialDomain: initial,
    initialDomainIsSaved: true,
    domainEquals: projectsEqual,
    existence: createLiveExistenceResolver(() => current()),
    existenceForDomain: (domain: DomainRoot) => createLiveExistenceResolver(() => domain),
    liveFeatureIds: () => new Set(current().histories.map((h) => h.featureId)),
    readDomainProjectSettings: projectSettingsOfRoot,
  });
  current = () => store.getState().domain;
  const registry = new CommandRegistry();
  const statusMessageStore = new StatusMessageStore();
  const basemapStaging = new BasemapStaging();
  const propertyDraftStatus = new PropertyDraftStatusStore();
  const surveyRestoreActionRef = { current: null };
  const keepRangeClampNotice = (commit: () => void): void => commit();
  const nothing = (): void => {};
  const no = (): boolean => false;
  const hook = renderHook(() => {
    const history = useEditHistory({
      store, announceResult: nothing, announceAfterResult: nothing, basemapStaging, keepRangeClampNotice, propertyDraftStatus,
    });
    useUndoRedoCommands({
      ...history, store, restoreRemovedSurveyLine: no, undoToolPoint: no, hasToolPointUndo: no, keepRangeClampNotice,
      statusMessageStore, surveyRestoreActionRef, registry, askBeforeDraftOwnerVanishes: no,
    });
    return history;
  });
  return {
    store,
    edits: () => hook.result.current,
    run: (id: typeof COMMAND_ID.EditUndo | typeof COMMAND_ID.EditRedo) => act(() => { registry.dispatch(id); }),
    /** 保存する中身。設定は、画面の保存と同じく店のものを書く。 */
    content: (): string => {
      const s = store.getState();
      return JSON.stringify(serialize({ ...s.domain, uiSettings: toPersistedUiSettings(s.projectSettings) }));
    },
    show: (root: DomainRoot): void => {
      act(() => {
        store.getState().reflectLoadedProject(root, { projectSettings: projectSettingsOfRoot(root) });
        store.setState({ mode: EDIT_MODE.Edit });
      });
      // App は、命令によらずに書類が入れ替わったのを見て履歴を作り直す。
      hook.result.current.historyRef.current = createHistory(root, 100);
    },
  };
}

function checkSequence(steps: readonly Step[], seen: Seen): void {
  const world = sharedWorld();
  const start = { ...world, uiSettings: toPersistedUiSettings(projectSettingsOfRoot(world)) };
  const app = bench(start);
  app.show(start);
  let disk = app.content();
  /** 1 手ごとに開き直した側の書類。 */
  let other = reopened(disk);
  const undoTo: string[] = [];
  const redoTo: string[] = [];

  steps.forEach((step, i) => {
    const before = app.content();
    switch (step.do) {
      case 'edit': {
        const live = app.store.getState().domain;
        const done = prepare(live, step, i);
        const again = prepare(other, step, i);
        expect(again === undefined).toBe(done === undefined);
        if (done === undefined || again === undefined) return;
        // 競合解決を求められる重なり（地物の組と年）も同じ。記録の結果が同じでも、開き直すと確認される年が増える
        // 不具合がある（B639）。
        expect(again.asked).toEqual(done.asked);
        if ((done.asked?.length ?? 0) > 0) seen.resolved++;
        // 自動配色は確定の入口が足すので、足す前どうしを比べる。
        expect(JSON.stringify(serialize(again.command.execute(other).state)))
          .toBe(JSON.stringify(serialize(done.command.execute(live).state)));
        act(() => { app.edits().recordCommand(done.command, undefined, timePointYear(step.year)); });
        if (app.content() !== before) seen.edits.add(step.kind);
        undoTo.push(before);
        redoTo.length = 0;
        break;
      }
      case 'settings': {
        const next = { ...app.store.getState().projectSettings, zoomMax: step.value, projectName: `名前${String(step.value)}` };
        let accepted = false;
        act(() => { accepted = app.edits().prepareProjectSettingsChange(next)?.commit() ?? false; });
        if (!accepted) return;
        undoTo.push(before);
        redoTo.length = 0;
        break;
      }
      case 'undo': {
        const want = undoTo.pop();
        if (want === undefined) return;
        app.run(COMMAND_ID.EditUndo);
        expect(app.content()).toBe(want);
        redoTo.push(before);
        seen.undone++;
        break;
      }
      case 'redo': {
        const want = redoTo.pop();
        if (want === undefined) return;
        app.run(COMMAND_ID.EditRedo);
        expect(app.content()).toBe(want);
        undoTo.push(before);
        seen.redone++;
        break;
      }
      case 'save':
        act(() => { app.store.getState().markProjectSaved(); });
        disk = before;
        expect(app.store.getState().projectDirty).toBe(false);
        break;
      case 'reopen':
        app.show(reopened(before));
        expect(app.content()).toBe(before);
        disk = before;
        undoTo.length = 0;
        redoTo.length = 0;
        seen.reopened++;
        break;
    }
    const after = app.content();
    const dirty = app.store.getState().projectDirty;
    if (!dirty) expect(after).toBe(disk);
    if ((step.do === 'undo' || step.do === 'redo') && after === disk) {
      expect(dirty).toBe(false);
      seen.cleanAgain++;
    }
    other = reopened(after);
  });
  cleanup();
}

describe('編集・取り消し・やり直し・保存・開き直しを混ぜた往復', () => {
  it('どの順に混ぜても、記録と未保存の印が往復する', () => {
    const seen: Seen = { edits: new Set(), resolved: 0, undone: 0, redone: 0, cleanAgain: 0, reopened: 0 };
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 15, maxLength: 30 }), (steps) => { checkSequence(steps, seen); }),
      { seed: fcSeed(930), numRuns: 60 },
    );
    // 材料が狙いの操作を 1 度も通さない列になったら落とす（開発ガイド §5.123）。
    expect([...seen.edits].sort()).toEqual([...allKinds].sort());
    expect(Math.min(seen.resolved, seen.undone, seen.redone, seen.cleanAgain, seen.reopened)).toBeGreaterThan(10);
  }, 60_000);
});
