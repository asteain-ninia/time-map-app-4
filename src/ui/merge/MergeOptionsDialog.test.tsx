// U30 — FR-52 結合オプションダイアログの結線テスト.
//
// The parent and property choices (the parentExisting / parentCreate / propertyNew decision
// variants) must be reachable from the UI, not only from the domain's unit tests.
// This spec mounts the REAL MergeToolController, drives the merge flow to the options dialog, and asserts
// at the useMergeTool/MergeToolController seam that:
//   1. the dialog lists the correct parent + property candidates (the candidate functions
//      are really called over the live features);
//   2. choosing a NON-default parent / property produces a merge proposal carrying that
//      ParentDecision / PropertyDecision (intercepted at startProcess: the result feature's
//      parentId / name reflect the choice);
//   3. the seeded defaults (親なし + inherit-first) still merge on a plain 確定;
//   4. cancel returns to selecting without merging.


import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createAggregateFeature, withParentId, type Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { MergeProposal } from '../../domain/merge/index';

import { createSessionStore, TIME_CHANGE_SOURCE, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { TOOL_ID } from '../shell/tools';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { featureShapesAt } from '../discovery/marked-shapes';
import { rectLeaf } from '../fixtures-added-shapes';
import { project as projectOf } from '../fixtures-project';
import { createSharedIdMint } from '../tool-bootstraps';

import {
  MergeToolController,
} from './MergeToolController';
import type { ScreenToWorld, FeatureAtPoint, ResolveShapes } from '../shell/tool-ports';
import { MergeOptionsDialog } from './MergeOptionsDialog';
import type { MergeParentTree } from './useMergeTool';
import { mergeLaterNotice, type MergeLaterNotice } from './merge-later-anchors-notice';
import { aggregate, history, leafTile } from '../../domain/deletion/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { CARRY_ACROSS_ABSENCE, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { MERGE_OPTIONS_STRINGS } from './strings';
import type { PropertyDecision } from '../../domain/merge/index';
import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import { REPARENT_STRINGS } from '../reparent/strings';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const ANCHOR = timePointYear(1000);
const EMPTY_PARENT_TREE: MergeParentTree = { features: [], absentIds: new Set(), eligibility: () => null };

/**
 * Two edge-adjacent leaves (the merge targets) PLUS one separate top-level aggregate
 * "parentTop" (present at the anchor) that is an ELIGIBLE existing parent
 * for the result (not a target, not a target descendant, period overlaps).
 * parentTop は離れた所に下位領域 leaf-c を 1 つ持つ。もう 1 つの集約地物 parentHollow は下位領域を持たず、その年に
 * 存在しない（地図・一覧に出ない）が、置き場の候補には添え書き付きで出る（問 2 の段 Q2-11a）。
 */
function projectWithEligibleParent(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2); // [0,2]×[0,2]
  const b = rectLeaf('leaf-b', 'vb', 2, 2); // [2,4]×[0,2] — adjacent on x=2
  let project = applyAddProposal(projectOf([]), {
    featureId: a.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: a.feature, vertices: a.vertices, sharedCandidateIds: new Map() },
  });
  project = applyAddProposal(project, {
    featureId: b.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: b.feature, vertices: b.vertices, sharedCandidateIds: new Map() },
  });
  const parentTop = createAggregateFeature(
    asFeatureId('parentTop'),
    createBasicAttributes('親トップ', 500, 1500),
    color,
  );
  project = applyAddProposal(project, {
    featureId: parentTop.id,
    anchorTime: ANCHOR,
    snapshot: { feature: parentTop, vertices: [], sharedCandidateIds: new Map() },
  });
  const c = rectLeaf('leaf-c', 'vc', 10, 2); // [10,12]×[0,2] — 結合の対象から離れた parentTop の下位領域
  project = applyAddProposal(project, {
    featureId: c.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: withParentId(c.feature, parentTop.id), vertices: c.vertices, sharedCandidateIds: new Map() },
  });
  const parentHollow = createAggregateFeature(
    asFeatureId('parentHollow'),
    createBasicAttributes('空の国', 500, 1500),
    color,
  );
  project = applyAddProposal(project, {
    featureId: parentHollow.id,
    anchorTime: ANCHOR,
    snapshot: { feature: parentHollow, vertices: [], sharedCandidateIds: new Map() },
  });
  return project;
}

const screenToWorld: ScreenToWorld = (clientX, clientY) => ({ lon: clientX, lat: clientY });

interface Harness {
  readonly store: StoreApi<SessionStore<DomainRoot>>;
  /** The last EditProposal handed to startProcess (the merge proposal under test). */
  readonly lastProposal: () => EditProposal<MergeProposal> | null;
}

/**
 * Mount with a SPY startProcess that captures the proposal and reports Committed. `laterNotice` は
 * 結合で消える地物の後の年の錨の一覧を返すホストの口（B218）。
 */
function mountMerge(laterNotice?: (targetIds: readonly FeatureId[]) => MergeLaterNotice): Harness {
  const store = createSessionStore<DomainRoot>({
    initialDomain: projectWithEligibleParent(),
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });
  act(() => {
    store.getState().setCurrentTime(ANCHOR, TIME_CHANGE_SOURCE.NumericJump);
  });

  const mint = createSharedIdMint(() => store.getState().domain);
  const ids = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  const resolveFeatures = () => featuresAt(store.getState().domain, store.getState().currentTime);
  const resolveRecordedFeatures = () => recordedFeaturesAt(store.getState().domain, store.getState().currentTime);
  const resolveStore = () => verticesAt(store.getState().domain, store.getState().currentTime);

  const featureAtPoint: FeatureAtPoint = (p) => {
    if (p.lat < 0 || p.lat > 2) return null;
    if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
    if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
    return null;
  };
  const resolveShapes: ResolveShapes = (id) =>
    featureShapesAt(store.getState().domain, store.getState().currentTime, id);

  // SPY: capture the proposal handed to U13 and report Committed (no real apply needed —
  // the seam under test is what ParentDecision / PropertyDecision the proposal carries).
  let captured: EditProposal<MergeProposal> | null = null;
  const startProcess = (proposal: EditProposal<MergeProposal>): ProcessResult<DomainRoot> => {
    captured = proposal;
    return { status: PROCESS_STATUS.Committed } as unknown as ProcessResult<DomainRoot>;
  };

  // **確定の列はオプションバーの確定欄に出る**ので、帯も一緒に載せる。
  const optionBar = new OptionBarStore();
  render(
    <>
      <OptionBar store={optionBar} />
      <MergeToolController<DomainRoot>
        onCommitted={() => {}}
        neighbourBorders={() => () => true}
        store={store}
        optionBar={optionBar}
        startProcess={startProcess}
        ids={ids}
        resolveFeatures={resolveFeatures}
        resolveRecordedFeatures={resolveRecordedFeatures}
        resolveStore={resolveStore}
        anchorTime={() => store.getState().currentTime}
        screenToWorld={screenToWorld}
        featureAtPoint={featureAtPoint}
        resolveShapes={resolveShapes}
        laterNotice={laterNotice}
      />
    </>,
  );

  return { store, lastProposal: () => captured };
}

function activateMerge(store: StoreApi<SessionStore<DomainRoot>>): void {
  act(() => {
    store.getState().setMode(EDIT_MODE.Edit);
    store.getState().setActiveTool(TOOL_ID.EditMerge);
  });
}

function clickInput(lon: number, lat: number): void {
  const layer = screen.getByTestId('merge-input-layer');
  fireEvent.pointerDown(layer, { clientX: lon, clientY: lat, button: 0 });
}

/** Drive the flow to the open options dialog (pick the two adjacent leaves + 確定). */
function openDialog(store: StoreApi<SessionStore<DomainRoot>>): void {
  activateMerge(store);
  clickInput(1, 1); // leaf-a
  clickInput(3, 1); // leaf-b
  fireEvent.click(screen.getByTestId('merge-confirm'));
}

/** The result feature inside a captured merge snapshot. */
function resultFeature(proposal: EditProposal<MergeProposal>): Feature {
  const snap = proposal.snapshot;
  const f = snap.nextFeatures.find((x) => x.id === snap.resultFeatureId);
  if (f === undefined) throw new Error('result feature missing from snapshot');
  return f;
}

describe('MergeOptionsDialog — FR-52 上位領域・属性継承元の選択を UI へ結線', () => {
  it('確定 で結合オプションダイアログが開き、親候補・引き継ぎ元候補が候補関数どおりに並ぶ', () => {
    const h = mountMerge();
    openDialog(h.store);

    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    // 親候補: the eligible existing parent (parentTop) is offered; the two TARGETS are not.
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    const parentPick = screen.getByTestId('merge-parent-existing-pick') as HTMLSelectElement;
    const parentOptionValues = Array.from(parentPick.options).map((o) => o.value);
    expect(parentOptionValues).toContain('parentTop');
    expect(parentOptionValues).not.toContain('leaf-a');
    expect(parentOptionValues).not.toContain('leaf-b');

    // 引き継ぎ元候補: exactly the two merge targets (propertyInheritCandidates).
    const inheritPick = screen.getByTestId('merge-property-inherit-pick') as HTMLSelectElement;
    const inheritValues = Array.from(inheritPick.options).map((o) => o.value).sort();
    expect(inheritValues).toEqual(['leaf-a', 'leaf-b']);
  });

  it('既定 (親なし + 引き継ぎ先頭) のまま 結合を実行 すると最上位・先頭プロパティで結合される', () => {
    const h = mountMerge();
    openDialog(h.store);
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const proposal = h.lastProposal();
    expect(proposal).not.toBeNull();
    const result = resultFeature(proposal!);
    // parentNone ⇒ no parentId (最上位).
    expect(result.parentId).toBeUndefined();
    // propertyInherit(first = leaf-a) ⇒ the result carries leaf-a's name.
    expect(result.attributes.name).toBe('leaf-a');
  });

  it('既存上位領域を選ぶと結果地物の parentId がその候補になる (parentExisting 経路)', () => {
    const h = mountMerge();
    openDialog(h.store);

    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), {
      target: { value: 'parentTop' },
    });
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const result = resultFeature(h.lastProposal()!);
    expect(result.parentId).toBe(asFeatureId('parentTop'));
  });

  it('その年に存在しない集約地物も、置き場の候補の後ろに添え書き付きで並ぶ（問 2 の段 Q2-11a）', () => {
    const h = mountMerge();
    openDialog(h.store);
    // parentHollow は地図・一覧に出ない（その年に存在しない）。
    expect(featuresAt(h.store.getState().domain, ANCHOR).map((f) => f.id)).not.toContain(asFeatureId('parentHollow'));

    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    const parentPick = screen.getByTestId('merge-parent-existing-pick') as HTMLSelectElement;
    expect(Array.from(parentPick.options).map((o) => [o.value, o.textContent])).toEqual([
      ['parentTop', '親トップ'],
      ['leaf-c', 'leaf-c'],
      ['parentHollow', MERGE_OPTIONS_STRINGS.parentExistingAbsentOption('空の国', 'この年')],
    ]);
    expect(MERGE_OPTIONS_STRINGS.parentExistingAbsentOption('空の国', 'この年')).toBe(
      `空の国（${REPARENT_STRINGS.absentDestinationNote('この年')}）`,
    );
    // 既定で選ばれているのは存在する地物。存在しない集約地物を選ぶまで、予告は出ない。
    expect(parentPick.value).toBe('parentTop');
    expect(screen.queryByTestId('merge-parent-absent-notice')).not.toBeInTheDocument();
  });

  it('その年に存在しない集約地物を置き場に選ぶと、予告が出て、結果地物の parentId がその集約地物になる', () => {
    const h = mountMerge();
    openDialog(h.store);

    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'parentHollow' } });
    expect(screen.getByTestId('merge-parent-absent-notice').textContent).toBe(
      REPARENT_STRINGS.previewAbsentDestination('空の国', 'この年'),
    );
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const proposal = h.lastProposal();
    expect(proposal).not.toBeNull();
    expect(resultFeature(proposal!).parentId).toBe(asFeatureId('parentHollow'));
    // 置き場の下位領域は、結果地物だけ。
    expect(childIdsIn(proposal!.snapshot.nextFeatures, asFeatureId('parentHollow'))).toEqual([resultFeature(proposal!).id]);
  });

  it('新規上位領域を作成すると結果地物の親が新規集約になる (parentCreate 経路)', () => {
    const h = mountMerge();
    openDialog(h.store);

    fireEvent.click(screen.getByTestId('merge-parent-create'));
    fireEvent.change(screen.getByTestId('merge-parent-create-name'), {
      target: { value: '新しい連邦' },
    });
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const proposal = h.lastProposal()!;
    const result = resultFeature(proposal);
    // The result's parent is a NEWLY-created aggregate (in createdIds, not a pre-existing id).
    expect(result.parentId).toBeDefined();
    expect(proposal.snapshot.createdIds).toContain(result.parentId as FeatureId);
    const newParent = proposal.snapshot.nextFeatures.find((f) => f.id === result.parentId);
    expect(newParent?.kind).toBe('aggregate');
    expect(newParent?.attributes.name).toBe('新しい連邦');
    expect(newParent?.kindLabel).toBeUndefined();
    expect(newParent?.parentId).toBeUndefined();
  });

  it('引き継ぎ元に 2 番目の対象を選ぶと結果プロパティがその対象になる (propertyInherit 経路)', () => {
    const h = mountMerge();
    openDialog(h.store);

    fireEvent.change(screen.getByTestId('merge-property-inherit-pick'), {
      target: { value: 'leaf-b' },
    });
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const result = resultFeature(h.lastProposal()!);
    expect(result.attributes.name).toBe('leaf-b');
  });

  it('新規プロパティを入力すると結果地物がその名称になる (propertyNew 経路)', () => {
    const h = mountMerge();
    openDialog(h.store);

    fireEvent.click(screen.getByTestId('merge-property-new'));
    fireEvent.change(screen.getByTestId('merge-property-new-name'), {
      target: { value: '統合領域' },
    });
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    const result = resultFeature(h.lastProposal()!);
    expect(result.attributes.name).toBe('統合領域');
  });

  it('ダイアログをキャンセルすると結合せず選択状態へ戻る (targets 保持)', () => {
    const h = mountMerge();
    openDialog(h.store);
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('merge-options-cancel'));
    // The dialog closes; no proposal was built; the targets persist (still 2 picked).
    expect(screen.queryByTestId('merge-options-dialog')).not.toBeInTheDocument();
    expect(h.lastProposal()).toBeNull();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
  });
});

// The 結合オプション dialog is a `role="dialog"` modal, so it shares `useModalKeydown`
// (Esc + Tab cycling) and focus-on-mount with the other modals. These mount the
// dialog directly (no controller) to verify focus-on-mount + Esc + Tab cycling.
describe('MergeOptionsDialog — 共有モーダル a11y (useModalKeydown, review #1)', () => {
  const CANDIDATES = [
    { featureId: asFeatureId('leaf-a'), displayName: 'leaf-a', absent: false },
    { featureId: asFeatureId('leaf-b'), displayName: 'leaf-b', absent: false },
  ] as const;

  function renderDialog(overrides?: {
    readonly onCancel?: () => void;
    readonly onConfirm?: (p: unknown, q: PropertyDecision) => void;
  }) {
    const onCancel = overrides?.onCancel ?? vi.fn();
    const onConfirm = overrides?.onConfirm ?? vi.fn();
    const buildNewProperties = (name: string): PropertyDecision => ({
      kind: 'new',
      properties: { attributes: createBasicAttributes(name, 0, 100), color },
    });
    return render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={buildNewProperties}
        onConfirm={onConfirm as never}
        onCancel={onCancel}
      />,
    );
  }

  it('マウント時にダイアログへフォーカスが移る (focus-on-mount)', () => {
    renderDialog();
    expect(document.activeElement).toBe(screen.getByTestId('merge-options-dialog'));
  });

  it('Esc で onCancel が呼ばれる', () => {
    const onCancel = vi.fn();
    renderDialog({ onCancel });
    fireEvent.keyDown(screen.getByTestId('merge-options-dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  // 覆いを押して焦点が body へ移ると Escape が届かなくなる（分割ツールと同じ形）。
  // 覆いを押したら焦点を画面へ戻す。
  it('覆いを押すと焦点が画面へ戻り、Escape が効く', () => {
    const onCancel = vi.fn();
    renderDialog({ onCancel });
    const dialog = screen.getByTestId('merge-options-dialog');
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.pointerDown(screen.getByTestId('merge-options-backdrop'));
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('末尾フォーカスから Tab で先頭へ循環する (Tab-wrap, 背面へ抜けない)', () => {
    renderDialog();
    const dialog = screen.getByTestId('merge-options-dialog');
    // The last focusable is the 結合を実行 (confirm) button; the first is 親なし radio.
    const confirmBtn = screen.getByTestId('merge-options-confirm');
    const firstRadio = screen.getByTestId('merge-parent-none');
    confirmBtn.focus();
    expect(document.activeElement).toBe(confirmBtn);
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(firstRadio);
  });

  it('先頭フォーカスから Shift+Tab で末尾へ循環する', () => {
    renderDialog();
    const dialog = screen.getByTestId('merge-options-dialog');
    const confirmBtn = screen.getByTestId('merge-options-confirm');
    const firstRadio = screen.getByTestId('merge-parent-none');
    firstRadio.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirmBtn);
  });
});

describe('MergeOptionsDialog — 親が後の年に居なくなる予告（B146）', () => {
  const CANDIDATES = [
    { featureId: asFeatureId('leaf-a'), displayName: 'leaf-a', absent: false },
    { featureId: asFeatureId('leaf-b'), displayName: 'leaf-b', absent: false },
  ] as const;

  it('既存の上位領域を選んだときだけ、予告が出る', () => {
    const notice = vi.fn((id: FeatureId) => (id === asFeatureId('leaf-a') ? '上位領域「leaf-a」は1600年で終了して存在しなくなるため、その年も所属先にこの上位領域を指定している地物は最上位になります' : null));
    render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={() => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } })}
        parentAbsenceNotice={notice}
        onConfirm={vi.fn() as never}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('merge-parent-absence-notice')).toBeNull();
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    expect(screen.getByTestId('merge-parent-absence-notice').textContent).toContain('その年も所属先にこの上位領域を指定している地物は最上位になります');
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-b' } });
    expect(screen.queryByTestId('merge-parent-absence-notice')).toBeNull();
  });
});

describe('MergeOptionsDialog — 置き場が集約地物と直轄領に変わる予告と、直轄領の名前の欄（B249）', () => {
  const CANDIDATES = [
    { featureId: asFeatureId('leaf-a'), displayName: 'leaf-a', absent: false },
    { featureId: asFeatureId('leaf-b'), displayName: 'leaf-b', absent: false },
    { featureId: asFeatureId('leaf-c'), displayName: 'leaf-c', absent: false },
  ] as const;
  const NEW_DD: DirectDomainPreview = { ownerId: asFeatureId('leaf-a'), ownerName: 'leaf-a', defaultName: 'leaf-a 直轄領', reused: false };
  const REUSED_DD: DirectDomainPreview = { ownerId: asFeatureId('leaf-c'), ownerName: 'leaf-c', defaultName: '王領', reused: true };
  const previewOf = vi.fn((id: FeatureId) => (id === asFeatureId('leaf-a') ? NEW_DD : id === asFeatureId('leaf-c') ? REUSED_DD : null));

  function renderWith(onConfirm = vi.fn(), at = timePointYear(1200)) {
    render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={at}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={() => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } })}
        directDomainPreview={previewOf}
        onConfirm={onConfirm as never}
        onCancel={vi.fn()}
      />,
    );
    return onConfirm;
  }

  it('既存の上位領域に形を持つ末端地物を選んだときだけ、所属変更の板と同じ予告の文と名前の欄を出す（最上位・集約地物なら出さない）', () => {
    previewOf.mockClear();
    renderWith();
    expect(screen.queryByTestId('merge-direct-domain-notice')).toBeNull();
    expect(screen.queryByTestId('merge-direct-domain')).toBeNull();
    expect(previewOf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    expect(previewOf).toHaveBeenLastCalledWith(asFeatureId('leaf-a'));
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toBe(REPARENT_STRINGS.previewDirectDomain('leaf-a', 'leaf-a 直轄領'));
    expect(screen.getByTestId('merge-direct-domain').textContent).toContain(REPARENT_STRINGS.directDomainHeading);
    expect(screen.getByTestId('merge-direct-domain').textContent).toContain(REPARENT_STRINGS.directDomainNotice('leaf-a'));
    expect(screen.getByTestId('merge-direct-domain-name').getAttribute('placeholder')).toBe('leaf-a 直轄領');
    expect(screen.getByTestId('merge-direct-domain-name').getAttribute('aria-label')).toBe(REPARENT_STRINGS.directDomainNameLabel);
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-b' } });
    expect(screen.queryByTestId('merge-direct-domain-notice')).toBeNull();
    expect(screen.queryByTestId('merge-direct-domain')).toBeNull();
    fireEvent.click(screen.getByTestId('merge-parent-none'));
    expect(screen.queryByTestId('merge-direct-domain')).toBeNull();
  });

  it('上位領域を別の末端地物に選び直すと、名前の欄は空（その地物の既定の名前）に戻り、前に入れた名前を渡さない', () => {
    const onConfirm = renderWith();
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.change(screen.getByTestId('merge-direct-domain-name'), { target: { value: '新王領' } });
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-c' } });
    expect(screen.getByTestId('merge-direct-domain-name')).toHaveProperty('value', '');
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toBe(REPARENT_STRINGS.previewDirectDomainReuse('leaf-c', '王領'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(onConfirm).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {});
  });

  it('入れた名前は予告の文に出て、確定へ渡る（前後の空白を落とす。空なら渡さない）', () => {
    const onConfirm = renderWith();
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(onConfirm).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {});
    fireEvent.change(screen.getByTestId('merge-direct-domain-name'), { target: { value: '  新王領 ' } });
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toBe(REPARENT_STRINGS.previewDirectDomain('leaf-a', '新王領'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(onConfirm).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      directDomainNameOverride: '新王領',
    });
    // 欄が出ていない置き場に替えると、前に入れた名前を渡さない。
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-b' } });
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(onConfirm).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {});
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年'],
    ['月日つき', timePointYearMonthDay(1200, 7, 1), '1200年7月1日'],
  ])('使い回す直轄領の改名がいつからかを言う: %s', (_label, at, thisTime) => {
    renderWith(vi.fn(), at);
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-c' } });
    expect(screen.getByTestId('merge-direct-domain').textContent).toContain(
      `名前を変更すると、${thisTime}からの改名として記録されます。`,
    );
    fireEvent.change(screen.getByTestId('merge-direct-domain-name'), { target: { value: '新王領' } });
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toContain(
      `直轄領の名前は、${thisTime}から「新王領」に変更されます。`,
    );
  });

  it('ほかの年の直轄領を使い回すときは、所属変更の板と同じく、その名前を既定にし、名前を変えると改名の文になる', () => {
    renderWith();
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-c' } });
    expect(screen.getByTestId('merge-direct-domain').textContent).toContain(REPARENT_STRINGS.directDomainReuseNotice('leaf-c', '王領', 'この年'));
    expect(screen.getByTestId('merge-direct-domain-name').getAttribute('placeholder')).toBe('王領');
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toBe(REPARENT_STRINGS.previewDirectDomainReuse('leaf-c', '王領'));
    fireEvent.change(screen.getByTestId('merge-direct-domain-name'), { target: { value: '新王領' } });
    expect(screen.getByTestId('merge-direct-domain-notice').textContent).toBe(
      REPARENT_STRINGS.previewDirectDomainReuseRename('leaf-c', '王領', '新王領', 'この年'),
    );
  });
});

describe('MergeOptionsDialog — 自動で消える上位領域の予告', () => {
  const CANDIDATES = [
    { featureId: asFeatureId('leaf-a'), displayName: 'leaf-a', absent: false },
    { featureId: asFeatureId('leaf-b'), displayName: 'leaf-b', absent: false },
  ] as const;

  it('結果の地物を得る地物を渡して数え直し、返った文を全部出す（新しく作る上位領域の名前を打っても数え直さない）', () => {
    const notice = vi.fn((gaining: FeatureId | undefined) =>
      gaining === asFeatureId('leaf-b') ? [] : ['「X」は下位領域をすべて失うため、この年から存在しなくなります。', '存在しなくなる「X」は、3400年から再び存在します。'],
    );
    render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={() => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } })}
        emptiedNotice={notice}
        onConfirm={vi.fn() as never}
        onCancel={vi.fn()}
      />,
    );
    // 既定は最上位（結果の地物を得る地物は無い）。
    expect(notice).toHaveBeenLastCalledWith(undefined);
    expect(screen.getAllByTestId('merge-emptied-notice').map((p) => p.textContent)).toEqual([
      '「X」は下位領域をすべて失うため、この年から存在しなくなります。',
      '存在しなくなる「X」は、3400年から再び存在します。',
    ]);
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    expect(notice).toHaveBeenLastCalledWith(asFeatureId('leaf-a'));
    fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'leaf-b' } });
    expect(screen.queryAllByTestId('merge-emptied-notice')).toEqual([]);
    fireEvent.click(screen.getByTestId('merge-parent-create'));
    const calls = notice.mock.calls.length;
    fireEvent.change(screen.getByTestId('merge-parent-create-name'), { target: { value: '新しい国' } });
    expect(notice.mock.calls.length).toBe(calls);
    expect(screen.getAllByTestId('merge-emptied-notice')).toHaveLength(2);
  });
});

describe('MergeOptionsDialog — 結合で消える地物の後の年の錨（B218）', () => {
  const CANDIDATES = [
    { featureId: asFeatureId('leaf-a'), displayName: 'leaf-a', absent: false },
    { featureId: asFeatureId('leaf-b'), displayName: 'leaf-b', absent: false },
  ] as const;
  const buildNew = (): PropertyDecision => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } });

  it('後の年の錨の一覧の行と、消える地物が結合した年で終わることを言う 1 文を出す。扱いは選ばせない', () => {
    render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={buildNew}
        laterAnchorLines={['「国 N」には、3500年からの歴史の錨があります。']}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByTestId('merge-options-later-anchors')).toHaveTextContent('結合で終了する地物の、より新しい年の歴史の錨');
    expect(screen.getAllByTestId('merge-later-anchors-line').map((p) => p.textContent)).toEqual([
      '「国 N」には、3500年からの歴史の錨があります。',
    ]);
    expect(screen.getByTestId('merge-later-anchors-ending').textContent).toBe(
      '一覧の地物は、結合した年で終了します。その下位領域は、この結合で一覧の地物が存在しなくなる期間だけ、結合後の地物を上位領域にします。より新しい年に加わる下位領域も同じです。',
    );
    expect(within(screen.getByTestId('merge-options-later-anchors')).queryAllByRole('radio')).toEqual([]);
  });

  it('結果地物が引き継ぐ変化の行を別の欄に出し、結合した年で終わることを言う 1 文は 1 回だけ出す', () => {
    const dialog = (laterAnchorLines: readonly string[]) => (
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={buildNew}
        inheritedLines={['1900年: 「B」の形の変化を引き継ぎます。', '1946年: 結合後の地物が終了します。']}
        laterAnchorLines={laterAnchorLines}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(dialog([]));
    expect(screen.getByTestId('merge-options-inherited')).toHaveTextContent('結合後の地物が引き継ぐ変化');
    expect(screen.getAllByTestId('merge-inherited-line').map((p) => p.textContent)).toEqual([
      '1900年: 「B」の形の変化を引き継ぎます。',
      '1946年: 結合後の地物が終了します。',
    ]);
    expect(within(screen.getByTestId('merge-options-inherited')).getAllByTestId('merge-later-anchors-ending')).toHaveLength(1);
    rerender(dialog(['「A」には、1880年からの歴史の錨があります。']));
    expect(screen.getAllByTestId('merge-later-anchors-ending')).toHaveLength(1);
    expect(within(screen.getByTestId('merge-options-later-anchors')).getAllByTestId('merge-later-anchors-ending')).toHaveLength(1);
  });

  it('断りがあるときは、上位領域を選んでも、確定した後のことを言う文と直轄領の名前の欄を出さない', () => {
    const dialog = (refusal: string | undefined) => (
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={[{ featureId: asFeatureId('p'), displayName: '国 P', absent: true }]}
        propertyCandidates={CANDIDATES}
        buildNewProperties={buildNew}
        parentAbsenceNotice={() => '居なくなる'}
        emptiedNotice={() => ['自動で消える']}
        directDomainPreview={() => ({ ownerId: asFeatureId('p'), ownerName: '国 P', defaultName: '国 P 直轄領', reused: false })}
        refusal={refusal}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const PREMISES = ['merge-parent-absent-notice', 'merge-parent-absence-notice', 'merge-emptied-notice', 'merge-direct-domain-notice', 'merge-direct-domain'];
    const { rerender } = render(dialog(undefined));
    fireEvent.click(screen.getByTestId('merge-parent-existing'));
    for (const id of PREMISES) expect(screen.getByTestId(id)).toBeInTheDocument();
    rerender(dialog('作れない'));
    for (const id of PREMISES) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('作れない');
  });

  it('後の年の錨が無ければ、欄ごと出さない', () => {
    render(
      <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
        at={timePointYear(1200)}
        parentCandidates={CANDIDATES}
        propertyCandidates={CANDIDATES}
        buildNewProperties={buildNew}
        laterAnchorLines={[]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('merge-options-later-anchors')).toBeNull();
  });
});

describe('MergeToolController — 結合で消える地物の後の年の錨の一覧（B218）', () => {
  it('選んだ対象をホストへ渡し、返る一覧を出す', () => {
    const notice = vi.fn((targetIds: readonly FeatureId[]): MergeLaterNotice => ({
      inheritedLines: targetIds.length === 2 ? ['1600年: 結合後の地物が終了します。'] : [],
      laterAnchorLines: targetIds.length === 2 ? ['「leaf-a」には、1500年からの歴史の錨があります。'] : [],
    }));
    const { store } = mountMerge(notice);
    openDialog(store);
    expect(notice).toHaveBeenLastCalledWith([asFeatureId('leaf-a'), asFeatureId('leaf-b')], undefined);
    expect(screen.getAllByTestId('merge-later-anchors-line').map((p) => p.textContent)).toEqual([
      '「leaf-a」には、1500年からの歴史の錨があります。',
    ]);
    expect(screen.getAllByTestId('merge-inherited-line').map((p) => p.textContent)).toEqual(['1600年: 結合後の地物が終了します。']);
    expect(screen.queryByTestId('merge-options-refusal')).toBeNull();
    expect(screen.getByTestId('merge-options-confirm')).toBeEnabled();
  });

  it('より新しい年の形を作れない合体は、断りを板の本文に出し、［結合を実行］を押せなくする', () => {
    const refusal = '1900年の「leaf-a」と「leaf-b」を合わせた形を作成できないため、結合できません。';
    const { store, lastProposal } = mountMerge(() => ({ refusal, inheritedLines: [], laterAnchorLines: [] }));
    openDialog(store);
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('merge-options-refusal'));
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    expect(screen.queryByTestId('merge-options-inherited')).toBeNull();
    expect(screen.queryByTestId('merge-later-anchors-ending')).toBeNull();
    expect(screen.getByTestId('merge-options-confirm')).toBeDisabled();
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(lastProposal()).toBeNull();
    // 選び直すことはできる。
    fireEvent.click(screen.getByTestId('merge-options-cancel'));
    expect(screen.queryByTestId('merge-options-dialog')).toBeNull();
  });
});

describe('B1303: 同文の予告を別の行として保つ', () => {
  const candidates = [
    { featureId: asFeatureId('a'), displayName: '同じ国', absent: false },
    { featureId: asFeatureId('b'), displayName: '同じ国', absent: false },
  ];
  it.each(['merge-emptied-notice', 'merge-inherited-line', 'merge-later-anchors-line'] as const)('%s: 同文2行を更新しても古い行を残さない', (rowId) => {
    const sameLine = '「同じ国」には、3500年からの歴史の錨があります。';
    const nextLine = '「同じ国」には、3600年からの歴史の錨があります。';
    const dialog = (lines: readonly string[]) => <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
      at={timePointYear(1200)}
      parentCandidates={candidates}
      propertyCandidates={candidates}
      buildNewProperties={() => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } })}
      inheritedLines={rowId === 'merge-inherited-line' ? lines : []}
      laterAnchorLines={rowId === 'merge-later-anchors-line' ? lines : []}
      emptiedNotice={() => rowId === 'merge-emptied-notice' ? lines : []}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { rerender } = render(dialog([sameLine, sameLine]));
      const lines = () => screen.queryAllByTestId(rowId).map((p) => p.textContent);
      expect(lines()).toEqual([sameLine, sameLine]);
      rerender(dialog([nextLine]));
      expect(lines()).toEqual([nextLine]);
      rerender(dialog([sameLine, nextLine, sameLine]));
      expect(lines()).toEqual([sameLine, nextLine, sameLine]);
      rerender(dialog([]));
      expect(lines()).toEqual([]);
      expect(error.mock.calls.flat().join(' ')).not.toContain('same key');
    } finally {
      error.mockRestore();
    }
  });
});

it('B1303: 同名の2つの集約地物を結合するとき、実際の予告を期間を越える／止めるで選び直せる', () => {
  // A、B は同名。下位領域が消える2000〜3000年を挟んで記録は続き、両者とも3500年に改名する。
  // C は途切れず別の名前を持ち、3600年に改名する。
  const rename = (feature: Feature, name: string): Feature => ({ ...feature, attributes: { ...feature.attributes, name } });
  const a = rename(aggregate('a'), '同じ国');
  const b = rename(aggregate('b'), '同じ国');
  const c = rename(aggregate('c'), '別の国');
  const p = leafTile('p', 0, 0, 10, 10, 'a');
  const q = leafTile('q', 10, 0, 10, 10, 'b', [p]);
  const r = leafTile('r', 20, 0, 10, 10, 'c', [q]);
  const root = projectOf([
    history('a', [{ year: 1000, features: [a], vertices: [] }, { year: 3500, features: [rename(a, 'Aの後の名')], vertices: [] }]),
    history('b', [{ year: 1000, features: [b], vertices: [] }, { year: 3500, features: [rename(b, 'Bの後の名')], vertices: [] }]),
    history('c', [{ year: 1000, features: [c], vertices: [] }, { year: 3600, features: [rename(c, 'Cの後の名')], vertices: [] }]),
    ...[p, q].map((t) => history(String(t.feature.id), [
      { year: 1000, end: 2000, features: [t.feature], vertices: t.vertices },
      { year: 3000, features: [t.feature], vertices: t.vertices },
    ])),
    history('r', [{ year: 1000, features: [r.feature], vertices: r.vertices }]),
  ]);
  const at = timePointYear(1200);
  const calendar = getCalendar('gregorian');
  const features = featuresAt(root, at);
  const targetIds = [a.id, b.id, c.id];
  const candidates = [a, b, c].map((f) => ({ featureId: f.id, displayName: f.attributes.name, absent: false }));
  const notice = (carry: CarryAcrossAbsence) => mergeLaterNotice(root.histories, features, targetIds, at, calendar, carry);
  const same = '「同じ国」には、3500年からの歴史の錨があります。';
  const other = '「別の国」には、3600年からの歴史の錨があります。';
  expect(notice(CARRY_ACROSS_ABSENCE.Carry).laterAnchorLines).toEqual([same, same, other]);
  expect(notice(CARRY_ACROSS_ABSENCE.Stop).laterAnchorLines).toEqual([other]);
  function Harness(): JSX.Element {
    const [carry, setCarry] = useState<CarryAcrossAbsence>(CARRY_ACROSS_ABSENCE.Carry);
    return <MergeOptionsDialog
        parentTree={EMPTY_PARENT_TREE}
      at={at}
      parentCandidates={[]}
      propertyCandidates={candidates}
      buildNewProperties={() => ({ kind: 'new', properties: { attributes: createBasicAttributes('x', 0, 100), color } })}
      {...notice(carry)}
      absenceChoice={{ lines: ['2000年から3000年までは下位領域がいません。'], value: carry, onChange: setCarry }}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />;
  }
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(<Harness />);
    const lines = () => screen.getAllByTestId('merge-later-anchors-line').map((p) => p.textContent);
    expect(lines()).toEqual([same, same, other]);
    fireEvent.click(screen.getByTestId('merge-absence-stop'));
    expect(lines()).toEqual([other]);
    fireEvent.click(screen.getByTestId('merge-absence-carry'));
    expect(lines()).toEqual([same, same, other]);
    expect(error.mock.calls.flat().join(' ')).not.toContain('same key');
  } finally {
    error.mockRestore();
  }
});
