// U28 — useReparentTool 単体テスト (bughunt: 所属変更ツールの欠落配線 回帰防止).
//
// Locks the three confirmed bughunt fixes at the hook seam:
//   A. parentNone (最上位化 / detach) had NO UI entry point — only parentExisting was
//      reachable. confirmNone + canConfirmNone are the missing entry point. Asserts a
//      target-only confirmNone builds a parentNone proposal (the target ends up 親なし).
//   B. buildAffiliationProposal was called WITHOUT a vertexStore, so the post-reparent
//      形状=和・隙間なし check (checkAggregateShapes via validateHierarchy) was silently
//      skipped. Asserts a gap-creating reparent is now CAUGHT (Rejected) WHEN resolveStore
//      is wired, and slips through (proposal built → startProcess called) when it is NOT.
//   C. pick() captured a stale targetId in the Rejected / ConflictPaused state, so the
//      first click after a rejection was mistreated as a NEW-PARENT pick. Asserts the
//      post-rejection click is a FRESH TARGET pick.

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { parentCreate, parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
} from '../../domain/feature';
import { createIdGeneratorState, nextRawId } from '../../domain/id-generator';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { AffiliationSnapshot } from '../../domain/editing/apply-affiliation-proposal';

import { PREVIEW_NEEDS_OVERLAP_RESOLUTION, needsOverlapResolution } from './preview-decision';
import { REPARENT_FLOW, useReparentTool, type StartAffiliationProcess } from './useReparentTool';

const COLOR = createColorInfo(true, '#111', '#222', '#333');
const ANCHOR = timePointYear(50);
const fid = (s: string): FeatureId => asFeatureId(s);

/** A unit-square leaf at (ox,oy)..(ox+1,oy+1) + its 4 vertices (real geometry for 形状検査). */
function squareLeaf(
  id: string,
  ox: number,
  oy: number,
  parent?: string,
): { feature: Feature; vertices: Vertex[] } {
  const vids = [0, 1, 2, 3].map((i) => asVertexId(`${id}-v${i}`));
  const coords = [
    createCoordinate(ox, oy),
    createCoordinate(ox + 1, oy),
    createCoordinate(ox + 1, oy + 1),
    createCoordinate(ox, oy + 1),
  ];
  const vertices = vids.map((vid, i) => createVertex(vid, coords[i]!));
  const ring = createTerritoryRing(asRingId(`${id}-r`), vids);
  const optional = parent === undefined ? {} : { parentId: fid(parent) };
  const feature = createLeafFeature(fid(id), createBasicAttributes(id, 0, 100), COLOR, createShape([ring]), optional);
  return { feature, vertices };
}

function agg(id: string, parent?: string): Feature {
  const optional = parent === undefined ? {} : { parentId: fid(parent) };
  return createAggregateFeature(fid(id), createBasicAttributes(id, 0, 100), COLOR, [], optional);
}

interface CommitProbe {
  readonly startProcess: StartAffiliationProcess<unknown>;
  /** The last EditProposal startProcess received (null if it was never called). */
  readonly lastProposal: () => EditProposal<AffiliationSnapshot> | null;
  readonly callCount: () => number;
}

/** A startProcess stub that records the proposal and returns a scripted result. */
function commitProbe(result: ProcessResult<unknown>): CommitProbe {
  let last: EditProposal<AffiliationSnapshot> | null = null;
  let calls = 0;
  const startProcess: StartAffiliationProcess<unknown> = (proposal) => {
    last = proposal;
    calls += 1;
    return result;
  };
  return { startProcess, lastProposal: () => last, callCount: () => calls };
}

const COMMITTED: Extract<ProcessResult<unknown>,{status: typeof PROCESS_STATUS.Committed}> = {
  status: PROCESS_STATUS.Committed,
  state: {},
  command: { label: 'noop', execute: (s: unknown) => ({ state: s, result: undefined }) } as never,
};

/** 確定まで進んだ試しの結果の状態。重なりの解決で止まる試し・断られる試しは undefined。 */
const trialState = (trial: ReturnType<ReturnType<typeof useReparentTool<unknown>>['previewTrialWith']>): unknown =>
  trial === null || needsOverlapResolution(trial) ? undefined : trial.result.state;

const CONFLICTS_PENDING: ProcessResult<unknown> = {
  status: PROCESS_STATUS.ConflictsPending,
  conflicts: [],
  unresolvedConflictIds: [],
  trialState: {},
};

const REJECTED: ProcessResult<unknown> = {
  status: PROCESS_STATUS.Rejected,
  kind: 'constraint' as never,
  message: 'U13 が拒否しました',
};

function mount(opts: {
  features: readonly Feature[];
  startProcess: StartAffiliationProcess<unknown>;
  resolveStore?: VertexStore;
  /** 確定の年の切り口には居ない（別の年にだけ居る）地物の id。 */
  idsInOtherYears?: readonly string[];
}) {
  return renderHook(() =>
    useReparentTool<unknown>({
      resolveFeatures: () => opts.features,
      resolveReservedIds: () => new Set([...opts.features.map((f) => f.id as string), ...(opts.idsInOtherYears ?? [])]),
      anchorTime: () => ANCHOR,
      startProcess: opts.startProcess,
      ...(opts.resolveStore ? { resolveStore: () => opts.resolveStore! } : {}),
    }),
  );
}

describe('useReparentTool — bughunt 欠落配線', () => {
  // --- BUG A: parentNone (最上位化 / detach) UI entry point ------------------
  describe('A. confirmNone (最上位化 / parentNone)', () => {
    it('canConfirmNone is true once a target is picked (no new parent needed)', () => {
      const child = squareLeaf('child', 0, 0, 'A'); // child of aggregate A
      const sib = squareLeaf('sib', 2, 0, 'A'); // keep A from being an empty aggregate
      const { result } = mount({
        features: [agg('A'), child.feature, sib.feature],
        startProcess: commitProbe(COMMITTED).startProcess,
      });
      act(() => result.current.start());
      expect(result.current.canConfirmNone).toBe(false); // no target yet
      act(() => result.current.pick(fid('child')));
      expect(result.current.canConfirmNone).toBe(true); // target alone is enough
    });

    it('confirmNone builds a parentNone proposal — the target is detached to 親なし', () => {
      const child = squareLeaf('child', 0, 0, 'P');
      const sib = squareLeaf('sib', 2, 0, 'P'); // keep P alive after child detaches
      const probe = commitProbe(COMMITTED);
      const { result } = mount({
        features: [agg('P'), child.feature, sib.feature],
        startProcess: probe.startProcess,
      });
      act(() => result.current.start());
      act(() => result.current.pick(fid('child')));
      act(() => result.current.confirmNone());

      expect(probe.callCount()).toBe(1);
      const proposal = probe.lastProposal();
      expect(proposal).not.toBeNull();
      // The committed snapshot's next features place `child` at top level (parentId gone).
      const moved = proposal!.snapshot.nextFeatures.find((f) => f.id === fid('child'));
      expect(moved?.parentId).toBeUndefined();
    });

    it('confirmNone with no target is a no-op (does not drive U13)', () => {
      const probe = commitProbe(COMMITTED);
      const { result } = mount({ features: [agg('P')], startProcess: probe.startProcess });
      act(() => result.current.start());
      act(() => result.current.confirmNone());
      expect(probe.callCount()).toBe(0);
    });
  });

  // --- BUG B: vertexStore threads the post-reparent 形状=和 check ------------
  describe('B. vertexStore enables the post-reparent 形状=和・隙間なし check', () => {
    // Mirror the domain test (affiliation.test.ts「形状解決不能 (頂点欠落)」): reparent leaf
    // `c` under aggregate `B`, but with an EMPTY vertexStore (c's vertices missing). The
    // 形状=和 check then fails to resolve c's shape (ShapeUnresolved) → 'hierarchy' reject —
    // but ONLY when a vertexStore is threaded. Without it the check is skipped and the same
    // reparent commits. This proves the hook actually wires resolveStore → buildAffiliation-
    // Proposal's vertexStore (the bughunt wiring gap).
    function shapeScenario(): { features: Feature[]; emptyStore: VertexStore } {
      const c = squareLeaf('c', 5, 5, 'A'); // c starts under A; we move it to B
      const features = [agg('A'), agg('B'), c.feature];
      const emptyStore = createVertexStore([]); // c's vertices are NOT in the store
      return { features, emptyStore };
    }

    it('WITH resolveStore: a reparent whose shape cannot resolve is REJECTED (check runs)', () => {
      const { features, emptyStore } = shapeScenario();
      const probe = commitProbe(COMMITTED);
      const { result } = mount({ features, startProcess: probe.startProcess, resolveStore: emptyStore });
      act(() => result.current.start());
      act(() => result.current.pick(fid('c'))); // target
      act(() => result.current.pick(fid('B'))); // new parent (aggregate)
      act(() => result.current.confirm());
      // The 形状=和 check ran, failed to resolve, and rejected BEFORE U13.
      expect(result.current.flow).toBe(REPARENT_FLOW.Rejected);
      expect(result.current.message).not.toBeNull();
      expect(probe.callCount()).toBe(0);
    });

    it('WITHOUT resolveStore: the SAME reparent slips through (shape check skipped)', () => {
      const { features } = shapeScenario();
      const probe = commitProbe(COMMITTED);
      const { result } = mount({ features, startProcess: probe.startProcess });
      act(() => result.current.start());
      act(() => result.current.pick(fid('c')));
      act(() => result.current.pick(fid('B')));
      act(() => result.current.confirm());
      // No vertexStore → topological-only check passes → proposal built → U13 driven.
      expect(probe.callCount()).toBe(1);
    });
  });

  // --- BUG C: post-rejection pick is a FRESH target pick --------------------
  describe('C. pick() after a rejection / paused conflict is a fresh target pick', () => {
    it('the first click after a Rejected confirm becomes the TARGET (not a new parent)', () => {
      // Two disjoint top-level leaves; the live binding stub rejects the first confirm so the
      // flow lands in Rejected with a STALE target/newParent still held.
      const a = squareLeaf('A', 0, 0);
      const b = squareLeaf('B', 3, 0);
      const c = squareLeaf('C', 6, 0);
      const probe = commitProbe(REJECTED);
      const { result } = mount({
        features: [a.feature, b.feature, c.feature],
        startProcess: probe.startProcess,
      });
      act(() => result.current.start());
      act(() => result.current.pick(fid('A'))); // target = A
      act(() => result.current.pick(fid('B'))); // new parent = B
      act(() => result.current.confirm()); // U13 stub rejects
      expect(result.current.flow).toBe(REPARENT_FLOW.Rejected);
      expect(result.current.targetId).toBe(fid('A')); // stale selection still held

      // Next click after the rejection: it MUST start a fresh target pick on C, NOT be read
      // as a new parent against the stale target A.
      act(() => result.current.pick(fid('C')));
      expect(result.current.targetId).toBe(fid('C'));
      expect(result.current.newParentId).toBeNull();
      expect(result.current.flow).toBe(REPARENT_FLOW.PickParent);
    });

    it('a fresh post-rejection pick of the SAME id still re-targets it (not a toggle-off)', () => {
      const a = squareLeaf('A', 0, 0);
      const b = squareLeaf('B', 3, 0);
      const probe = commitProbe(REJECTED);
      const { result } = mount({ features: [a.feature, b.feature], startProcess: probe.startProcess });
      act(() => result.current.start());
      act(() => result.current.pick(fid('A')));
      act(() => result.current.pick(fid('B')));
      act(() => result.current.confirm());
      expect(result.current.flow).toBe(REPARENT_FLOW.Rejected);
      // Click A again after rejection: A becomes the fresh target (it is NOT toggled off via
      // the stale-target same-id rule, which was the bug).
      act(() => result.current.pick(fid('A')));
      expect(result.current.targetId).toBe(fid('A'));
      expect(result.current.newParentId).toBeNull();
      expect(result.current.flow).toBe(REPARENT_FLOW.PickParent);
    });
  });

  // --- B209: 新しく作る上位領域の id は、別の年にだけ居る地物の id も避ける ----
  describe('D. 新しい上位領域の採番は、プロジェクトの全部の年の id を避ける（B209）', () => {
    it('確定の年に居ない地物と同じ id を、新しい上位領域に付けない', () => {
      const NOW = 1_700_000_000_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
      try {
        // 新しい採番器がこの時刻で最初に出す id を、別の年にだけ居る地物が持っている。
        const taken = nextRawId('f', createIdGeneratorState(), () => NOW).value;
        const a = squareLeaf('A', 0, 0);
        const probe = commitProbe(COMMITTED);
        const { result } = mount({
          features: [a.feature],
          startProcess: probe.startProcess,
          idsInOtherYears: [taken],
        });
        act(() => result.current.start());
        act(() => result.current.pick(fid('A')));
        act(() => {
          result.current.confirmWith(parentCreate({ name: '連邦' }, parentNone));
        });
        const snapshot = probe.lastProposal()?.snapshot;
        expect(snapshot?.createdIds).toHaveLength(1);
        expect(snapshot?.createdIds).not.toContain(fid(taken));
      } finally {
        clock.mockRestore();
      }
    });
  });
});

describe('B466: 確認の試しと確定の一致',()=>{
  it('試しでは履歴を確定せず、根と時刻が同じなら試した命令そのものを一度だけ渡す',()=>{
    const probe=commitProbe(COMMITTED);
    const root={};
    const onCommitted=vi.fn();
    const child=squareLeaf('child',0,0,'A');
    const features=[child.feature,agg('A'),squareLeaf('sib',2,0,'A').feature];
    const {result}=renderHook(()=>useReparentTool<unknown>({
      resolveFeatures:()=>features,resolveReservedIds:()=>new Set(),anchorTime:()=>ANCHOR,
      startProcess:probe.startProcess,readPreviewRoot:()=>root,onCommitted,
    }));
    act(()=>{result.current.start();result.current.pick(fid('child'));});
    expect(trialState(result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    expect(probe.callCount()).toBe(1);
    expect(onCommitted).not.toHaveBeenCalled();
    const proposal=probe.lastProposal();
    act(()=>{expect(result.current.confirmWith(parentNone)).toBe(true);});
    expect(probe.callCount()).toBe(1);
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(onCommitted.mock.calls[0]?.[1]).toBe(proposal?.snapshot);
  });
  it('根が差し替わったときは前の確認で確定せず、もう一度試す',()=>{
    const probe=commitProbe(COMMITTED);
    let root={};
    const onCommitted=vi.fn();
    const child=squareLeaf('child',0,0,'A');
    const features=[child.feature,agg('A'),squareLeaf('sib',2,0,'A').feature];
    const {result}=renderHook(()=>useReparentTool<unknown>({
      resolveFeatures:()=>features,resolveReservedIds:()=>new Set(),anchorTime:()=>ANCHOR,
      startProcess:probe.startProcess,readPreviewRoot:()=>root,onCommitted,
    }));
    act(()=>{result.current.start();result.current.pick(fid('child'));});
    expect(trialState(result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    root={};
    act(()=>{expect(result.current.confirmWith(parentNone)).toBe(false);});
    act(()=>{expect(result.current.confirmWith(parentNone)).toBe(false);});
    expect(onCommitted).not.toHaveBeenCalled();
    expect(probe.callCount()).toBe(1);
    expect(trialState(result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    act(()=>{expect(result.current.confirmWith(parentNone)).toBe(true);});
    expect(probe.callCount()).toBe(2);
    expect(onCommitted).toHaveBeenCalledTimes(1);
  });
});

describe('Q25: 構造試行の境界と確定',()=>{
  function harness(startProcess:StartAffiliationProcess<unknown>, readTime=()=>ANCHOR){
    const root={};
    const onCommitted=vi.fn();
    const features=[squareLeaf('child',0,0,'A').feature,agg('A'),squareLeaf('sib',2,0,'A').feature];
    const {result}=renderHook(()=>useReparentTool<unknown>({
      resolveFeatures:()=>features,resolveReservedIds:()=>new Set(),anchorTime:readTime,
      startProcess,readPreviewRoot:()=>root,onCommitted,
    }));
    act(()=>{result.current.start();result.current.pick(fid('child'));});
    return {result,onCommitted};
  }
  it('時刻が変わったら同じ決定でも古い試行を使わない',()=>{
    let time=ANCHOR;
    const probe=commitProbe(COMMITTED),h=harness(probe.startProcess,()=>time);
    expect(trialState(h.result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    time=timePointYear(60);
    act(()=>{expect(h.result.current.confirmWith(parentNone)).toBe(false);});
    expect(h.onCommitted).not.toHaveBeenCalled();
    expect(probe.callCount()).toBe(1);
    expect(trialState(h.result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    act(()=>{expect(h.result.current.confirmWith(parentNone)).toBe(true);});
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });
  it('行き先の構造が違えば確定を断り、新しい試行を要求する',()=>{
    const probe=commitProbe(COMMITTED),h=harness(probe.startProcess);
    expect(trialState(h.result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    const next=parentCreate({name:'新'},parentNone);
    act(()=>{expect(h.result.current.confirmWith(next)).toBe(false);});
    expect(probe.callCount()).toBe(1);
    expect(h.onCommitted).not.toHaveBeenCalled();
    expect(trialState(h.result.current.previewTrialWith(next))).toBe(COMMITTED.state);
    act(()=>{expect(h.result.current.confirmWith(next)).toBe(true);});
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });
  it('B663: 重なりの解決で止まる試しは、断られる試しと区別して返す。確定は試しを使わず、重なりの解決へ進む',()=>{
    const probe=commitProbe(CONFLICTS_PENDING),root={},onConflicts=vi.fn();
    const features=[squareLeaf('child',0,0,'A').feature,agg('A'),squareLeaf('sib',2,0,'A').feature];
    const {result}=renderHook(()=>useReparentTool<unknown>({
      resolveFeatures:()=>features,resolveReservedIds:()=>new Set(),anchorTime:()=>ANCHOR,
      startProcess:probe.startProcess,readPreviewRoot:()=>root,onConflicts,
    }));
    act(()=>{result.current.start();result.current.pick(fid('child'));});
    const trial=result.current.previewTrialWith(parentNone);
    expect(trial).toBe(PREVIEW_NEEDS_OVERLAP_RESOLUTION);
    expect(probe.callCount()).toBe(1);
    act(()=>{expect(result.current.confirmWith(parentNone)).toBe(true);});
    expect(probe.callCount()).toBe(2);
    expect(onConflicts).toHaveBeenCalledTimes(1);
  });
  it('B663: 断られる試しは null のまま',()=>{
    const h=harness(commitProbe(REJECTED).startProcess);
    expect(h.result.current.previewTrialWith(parentNone)).toBeNull();
  });
  it('直轄領名の区分が変わった確定には新しい試しが必要',()=>{
    const probe=commitProbe(COMMITTED),h=harness(probe.startProcess);
    expect(h.result.current.previewTrialWith(parentNone,{directDomainPreviewKey:'blank'})).not.toBeNull();
    act(()=>{expect(h.result.current.confirmWith(parentNone,{directDomainPreviewKey:'novel'})).toBe(false);});
    expect(probe.callCount()).toBe(1);
    expect(h.onCommitted).not.toHaveBeenCalled();
    expect(h.result.current.previewTrialWith(parentNone,{directDomainPreviewKey:'novel'})).not.toBeNull();
    act(()=>{expect(h.result.current.confirmWith(parentNone,{directDomainPreviewKey:'novel'})).toBe(true);});
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });
  it('名前と種別が変わった確定は同じ採番で作り直し、連続押しは一手だけ',()=>{
    const probe=commitProbe(COMMITTED),h=harness(probe.startProcess);
    const preview=parentCreate({name:'仮'},parentNone);
    expect(trialState(h.result.current.previewTrialWith(preview))).toBe(COMMITTED.state);
    const ids=probe.lastProposal()!.snapshot.createdIds;
    const next=parentCreate({name:'現実の名',kindLabel:'連邦'},parentNone);
    act(()=>{
      expect(h.result.current.confirmWith(next)).toBe(true);
      expect(h.result.current.confirmWith(next)).toBe(false);
    });
    expect(probe.callCount()).toBe(2);
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
    expect(probe.lastProposal()!.snapshot.createdIds).toEqual(ids);
    expect(probe.lastProposal()!.snapshot.nextFeatures.find(f=>ids.includes(f.id)))
      .toMatchObject({attributes:{name:'現実の名'},kindLabel:'連邦'});
  });
  it('確定し直して断られたら、以前試した命令をもう再利用しない',()=>{
    const start=vi.fn<StartAffiliationProcess<unknown>>().mockReturnValueOnce(COMMITTED).mockReturnValueOnce(REJECTED).mockReturnValueOnce(COMMITTED);
    const h=harness(start);
    const initial=parentCreate({name:'仮'},parentNone);
    expect(trialState(h.result.current.previewTrialWith(initial))).toBe(COMMITTED.state);
    act(()=>{expect(h.result.current.confirmWith(parentCreate({name:'別名'},parentNone))).toBe(false);});
    expect(h.onCommitted).not.toHaveBeenCalled();
    act(()=>{expect(h.result.current.confirmWith(initial)).toBe(true);});
    expect(start).toHaveBeenCalledTimes(3);
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });
  it('試行の例外を扱い、以前の命令も残さない',()=>{
    const start=vi.fn<StartAffiliationProcess<unknown>>().mockReturnValueOnce(COMMITTED).mockImplementationOnce(()=>{throw new Error('trial');}).mockReturnValueOnce(COMMITTED);
    const h=harness(start);
    expect(trialState(h.result.current.previewTrialWith(parentNone))).toBe(COMMITTED.state);
    expect(h.result.current.previewTrialWith(parentCreate({name:'仮'},parentNone))).toBeNull();
    act(()=>{expect(h.result.current.confirmWith(parentNone)).toBe(true);});
    expect(start).toHaveBeenCalledTimes(3);
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });
});
