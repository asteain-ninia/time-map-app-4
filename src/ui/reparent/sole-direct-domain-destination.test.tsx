// 直轄領だけが残った国を、所属変更と結合の画面で扱う。道具の準備（`createReparentBootstrap`・`useToolPreviewNotices`）と
// ダイアログは本物をつなぐ。

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { parentExisting } from '../../domain/affiliation/decision';
import type { ProcessResult } from '../../domain/consistency/index';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { FEATURE_KIND } from '../../domain/feature';
import { fid } from '../../domain/deletion/fixtures';
import type { FeatureId } from '../../domain/ids';
import { mergeRejectMessage } from '../../domain/merge/messages';
import { MERGE_REJECT } from '../../domain/merge/precondition';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import { agg, calendar, direct, expectClean, project, rec, tile, Y } from '../merge/fixtures-commit-merge';
import { MERGE_FLOW, useMergeTool } from '../merge/useMergeTool';
import { createSessionStore } from '../state/store';
import { createMergeBootstrap, createReparentBootstrap, createSharedIdMint } from '../tool-bootstraps';
import { useToolPreviewNotices } from '../useToolPreviewNotices';

import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';
import { REPARENT_STRINGS } from './strings';
import { useReparentTool } from './useReparentTool';

afterEach(cleanup);

const at = Y(1300);
/** 国 P は 1200 年から直轄領 D だけ。W は隣の面、A はその年に存在しない国。 */
const world = (): DomainRoot => project([
  rec('P', [1000, undefined, agg('P')]),
  rec('H', [1000, 1200, tile('H', 0, 'P')]),
  rec('D', [1000, undefined, direct('D', 1, 'P')]),
  rec('W', [1000, undefined, tile('W', 2)]),
  rec('A', [1000, undefined, agg('A')]),
]) as DomainRoot;

function reparentTool(root: DomainRoot) {
  const boot = createReparentBootstrap(() => root, () => at, createSharedIdMint(() => root), () => ({}));
  let result: ProcessResult<DomainRoot> | undefined;
  const hook = renderHook(() => useReparentTool<DomainRoot>({
    ...boot, anchorTime: () => at, onCommitted: (r) => { result = r; },
  })).result;
  act(() => hook.current.start());
  return {
    boot,
    hook,
    target: (...ids: readonly string[]) => act(() => hook.current.setTargets(ids.map(fid))),
    moveTo: (id: string): DomainRoot => {
      act(() => { hook.current.confirmWith(parentExisting(fid(id))); });
      if (result?.status !== PROCESS_STATUS.Committed) throw new Error(hook.current.message ?? '確定しなかった');
      return result.state;
    },
  };
}

function openDialog(root: DomainRoot, targets: readonly string[], destination: string) {
  const tool = reparentTool(root);
  tool.target(...targets);
  render(<ReparentOptionsDialog
    at={at}
    features={tool.boot.resolveFeatures()}
    recordedFeatures={tool.boot.resolveRecordedFeatures()}
    plan={tool.hook.current.plan}
    initialChoice={REPARENT_CHOICE.Existing}
    initialParentId={fid(destination)}
    eligibility={() => null}
    message={null}
    committing={false}
    onConfirm={() => {}}
    onCancel={() => {}}
  />);
}

describe('所属変更', () => {
  it.each([[['P']], [['P', 'W']]] as const)('%j を、その年に存在しない国の下へ全部移す', (targets) => {
    const tool = reparentTool(world());
    tool.target(...targets);
    const moved = tool.moveTo('A');
    expect(targets.map((id) => featureByIdAt(moved, at, fid(id))?.parentId)).toEqual(targets.map(() => fid('A')));
    expectClean(moved);
  });

  it('行き先にしても、確定で効かない直轄領の名前の欄を出さない', () => {
    openDialog(world(), ['W'], 'P');
    expect(screen.getByTestId('reparent-options-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('reparent-direct-domain-name')).toBeNull();
  });

  it('行き先の一覧と予告は、地図と同じく国を 1 枚の面として扱う', () => {
    openDialog(world(), ['P'], 'W');
    expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent(REPARENT_STRINGS.previewMovesWhole('agg-P', 1));
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    expect(screen.queryByTestId('reparent-parent-existing-pick-item-P')).not.toBeNull();
    expect(screen.queryByTestId('reparent-parent-existing-pick-item-D')).toBeNull();
  });

  it('画面に出ない直轄領は、選んだままでも移さない', () => {
    const tool = reparentTool(world());
    tool.target('D');
    expect(tool.hook.current.plan.movedIds).toEqual([]);
    expect(() => tool.moveTo('W')).toThrow(REPARENT_STRINGS.noTargetsLeft);
  });
});

describe('結合', () => {
  it('結果の置き場にしても、直轄領の名前の欄を出さない', () => {
    const root = world();
    const store = createSessionStore<DomainRoot>({ initialDomain: root, initial: { currentTime: at } });
    const { result } = renderHook(() => useToolPreviewNotices(store, calendar));
    const previewUnder = (parent: FeatureId) => result.current.mergeDirectDomainPreviewOf([fid('H')], parent);
    expect(previewUnder(fid('P'))).toBeNull();
    expect(previewUnder(fid('W'))).not.toBeNull();
  });

  it('結果の置き場の候補に、国は出て、画面に出ない直轄領は出ない', () => {
    const root = project([...world().histories, rec('V', [1000, undefined, tile('V', 3)])]) as DomainRoot;
    const boot = createMergeBootstrap(() => root, () => at, createSharedIdMint(() => root), () => ({}));
    const { result } = renderHook(() => useMergeTool<DomainRoot>({ ...boot, anchorTime: () => at, onCommitted: () => {} }));
    act(() => { result.current.start(); });
    act(() => { result.current.setTargets(['W', 'V'].map(fid)); });
    act(() => { result.current.confirm(); });
    expect(result.current.parentCandidates.map((c) => String(c.featureId))).toEqual(['P', 'A']);
  });

  it('画面に出ない直轄領は結合の対象にならない', () => {
    const root = world();
    const boot = createMergeBootstrap(() => root, () => at, createSharedIdMint(() => root), () => ({}));
    expect(boot.resolveFeatures().find((f) => f.id === fid('P'))?.kind).toBe(FEATURE_KIND.Aggregate);
    const { result } = renderHook(() => useMergeTool<DomainRoot>({ ...boot, anchorTime: () => at, onCommitted: () => {} }));
    act(() => { result.current.start(); });
    act(() => { result.current.toggleTarget(fid('D')); });
    act(() => { result.current.toggleTarget(fid('W')); });
    expect(result.current.canConfirm).toBe(false);
    act(() => { result.current.confirm(); });
    expect(result.current.flow).toBe(MERGE_FLOW.Rejected);
    expect(result.current.message).toBe(mergeRejectMessage(MERGE_REJECT.NotPresentAtTime));
  });
});
