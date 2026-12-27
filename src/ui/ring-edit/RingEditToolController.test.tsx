// U25 — CROSS-LAYER INTEGRATION test (FR-22 穴/飛び地追加 / FR-24 リング削除).
//
// The domain core (auto-mode / draft / commands / confirm) is covered in isolation
// under src/domain/ring-edit. THIS test is the layer-crossing verification the lens
// flags as missing: it mounts the REAL RingEditToolController over ONE session store
// and drives the whole flow through the actual UI —
//   - FR-22: tool select → target-face click → ring-vertex clicks (the first one
//     auto-classifies 穴 / 飛び地) → 確定 runs addRing and drives the injected U24→U13
//     process (the COMPLETE trigger is wired and fires — 教訓 5.7);
//   - FR-24: delete sub-mode → target-face click → click inside a hole ring →
//     deleteHoleRing drives the same confirm; a last-territory delete drops the feature;
//   - a rejection surfaces a Japanese message and does NOT confirm (教訓 5.22);
//   - the transient draft is discarded on every exit path (Escape / tool switch / sub-mode
//     switch) and the render batch is pushed to the sink + cleared on discard (教訓 5.2).
//
// Runs in jsdom: the renderer transform + draw sink are faked; the WIRING under test is
// the production component graph.

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { ADD_STRINGS } from '../add/strings';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import {
  PROCESS_STATUS,
  createEditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { Command } from '../../domain/command/command';
import { EMPTY_COMMAND_RESULT } from '../../domain/command/result';
import { createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore, type VertexStore } from '../../domain/vertex';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import {
  EDIT_REFUSAL,
  RELEASE_OUTCOME,
  buildSnapshot,
  type ReleaseOutcome,
} from '../../domain/editing/index';

import type { DrawPrimitive } from '../../render/map-renderer';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { createSessionStore, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { TOOL_ID } from '../shell/tools';

import {
  RingEditToolController,
  type RingEditDrawSink,
} from './RingEditToolController';
import type { ScreenToWorld, FeatureAtPoint } from '../shell/tool-ports';
import { PROPERTY_STRINGS } from '../property/messages';
import { REPARENT_STRINGS } from '../reparent/strings';
import { RING_EDIT_STRINGS } from './strings';

// --- Fixtures ---------------------------------------------------------------

type S = { tag: string };
const NEXT_STATE: S = { tag: 'committed' };

const noopCommand: Command<S> = {
  kind: 'composite' as Command<S>['kind'],
  label: 'ring-edit',
  execute: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
  undo: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
  redo: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
};

const committed: ProcessResult<S> = {
  status: PROCESS_STATUS.Committed,
  state: NEXT_STATE,
  command: noopCommand,
};

const ATTRS = createBasicAttributes('target', 0, 100);
const COLOR = createColorInfo(true, '#fff', '#0f0', '#000');
const ANCHOR = timePointYearMonthDay(1000, 1, 1);

const TARGET_ID = asFeatureId('leaf');

/** A [0,20]² territory leaf with a [5,15]² hole punched into it, + its store. */
function targetLeaf(): { feature: LeafFeature; store: VertexStore } {
  const outer = [
    createCoordinate(0, 0),
    createCoordinate(20, 0),
    createCoordinate(20, 20),
    createCoordinate(0, 20),
  ];
  const hole = [
    createCoordinate(5, 5),
    createCoordinate(15, 5),
    createCoordinate(15, 15),
    createCoordinate(5, 15),
  ];
  const outerVids = outer.map((_, i) => asVertexId(`ov-${i}`));
  const holeVids = hole.map((_, i) => asVertexId(`hv-${i}`));
  const vertices = [
    ...outer.map((c, i) => createVertex(outerVids[i]!, c)),
    ...hole.map((c, i) => createVertex(holeVids[i]!, c)),
  ];
  const territory = createTerritoryRing(asRingId('tr-0'), outerVids);
  const holeRing = createHoleRing(asRingId('hr-0'), holeVids, territory.id);
  const feature = createLeafFeature(TARGET_ID, ATTRS, COLOR, createShape([territory, holeRing]));
  return { feature, store: createVertexStore(vertices) };
}

// Identity screen→world so a click at (clientX, clientY) lands at world (x, y).
const screenToWorld: ScreenToWorld = (clientX, clientY) => ({ lon: clientX, lat: clientY });

let counter = 0;
const ids = () => ({
  nextRingId: () => asRingId(`nr-${counter++}`),
  nextVertexId: () => asVertexId(`nv-${counter++}`),
});

interface Harness {
  readonly store: StoreApi<SessionStore<S>>;
  readonly startProcess: ReturnType<typeof vi.fn>;
  readonly drawSink: RingEditDrawSink & { batches: number[] };
  /** 帯（オプションバー）―― 確定欄・次の一手・対象欄はここに出る（設計書 §C.4）。 */
  readonly optionBar: OptionBarStore;
  readonly vertexStore: VertexStore;
  readonly unmount: () => void;
}

/**
 * The injected confirm process. By default it returns a Processed→Committed outcome
 * (so a confirm exercises the whole COMPLETE trigger). The snapshot the hook assembled
 * is captured on `startProcess` so a test can assert what was confirmed.
 */
/** A committed Processed outcome carrying a well-formed (unused) proposal. */
const committedOutcome: ReleaseOutcome<S> = {
  kind: RELEASE_OUTCOME.Processed,
  result: committed,
  proposal: createEditProposal(TARGET_ID, ANCHOR, buildSnapshot({ vertices: [] })),
};

/** 確定の関門（U24）が断ったときの結果（増分 3 の手直し 2 回目）。 */
const refusedOutcome: ReleaseOutcome<S> = {
  kind: RELEASE_OUTCOME.Refused,
  reason: EDIT_REFUSAL.LongDrag,
};

function mountRing(
  outcome: ReleaseOutcome<S> = committedOutcome,
  describeEmptiedAfterDelete?: (featureId: typeof TARGET_ID) => readonly string[],
  onDraftDiscarded?: (count: number) => void,
  onConflicts?: (result: unknown, proposal: unknown, drawnShape: boolean, resume: () => void) => void,
): Harness {
  const { feature, store: vstore } = targetLeaf();
  const store = createSessionStore<S>({
    initialDomain: { tag: 'initial' },
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });

  const startProcess = vi.fn((): ReleaseOutcome<S> => outcome);

  const batches: number[] = [];
  const drawSink: RingEditDrawSink & { batches: number[] } = {
    batches,
    drawRingEdit(prims) {
      batches.push(prims.length);
    },
  };

  const resolveFeature = (fid: typeof TARGET_ID): Feature | undefined =>
    fid === TARGET_ID ? feature : undefined;
  const resolveStore = (): VertexStore => vstore;
  // Clicking anywhere inside [0,20]² resolves the target; outside → miss.
  const featureAtPoint: FeatureAtPoint = (p) =>
    p.lon >= 0 && p.lon <= 20 && p.lat >= 0 && p.lat <= 20 ? TARGET_ID : null;

  // **増分 5d: 確定の列はオプションバーの確定欄に出る**ので、帯も一緒に載せる
  // （検査の都合ではなく、実物がそうなっている）。
  const optionBar = new OptionBarStore();
  const utils = render(
    <>
      <OptionBar store={optionBar} />
      <RingEditToolController<S>
        optionBar={optionBar}
        store={store}
        startProcess={startProcess}
        ids={ids()}
        resolveFeature={resolveFeature}
        resolveStore={resolveStore}
        anchorTime={() => ANCHOR}
        current={() => store.getState().domain}
        screenToWorld={screenToWorld}
        featureAtPoint={featureAtPoint}
        drawSink={drawSink}
        describeEmptiedAfterDelete={describeEmptiedAfterDelete}
        {...(onDraftDiscarded ? { onDraftDiscarded } : {})}
        {...(onConflicts ? { onConflicts } : {})}
      />
    </>,
  );

  return { store, startProcess, drawSink, optionBar, vertexStore: vstore, unmount: utils.unmount };
}

function activateRing(store: StoreApi<SessionStore<S>>): void {
  act(() => {
    store.getState().setMode(EDIT_MODE.Edit);
    store.getState().setActiveTool(TOOL_ID.EditRing);
  });
}

function clickInput(lon: number, lat: number): void {
  const layer = screen.getByTestId('ring-edit-input-layer');
  fireEvent.pointerDown(layer, { clientX: lon, clientY: lat, button: 0 });
}

/**
 * Phase 1 of every ring-edit interaction: pick the target FACE with its own click
 * (教訓 U-C 到達可能性). The later clicks are hit-test independent, which is what makes
 * 飛び地追加 (a first vertex OUTSIDE the face) and 穴リング削除 (a click in the hole void,
 * where the production 穴透過 hit-test reports a miss) reachable at all — see
 * ring-edit-reachability.test.tsx. Selecting places NO vertex.
 */
function selectTargetFace(): void {
  clickInput(2, 2);
}

// --- 増分 5 の手直し B3: 対象欄と段階表示は道具が自分で押し込む -----------------
//
// `shell/ToolOptionBar` の `TOOLS_WITH_OWN_TARGET` に輪郭が入った（バグ狩り #6）。
// それまでは対象欄を `activeFeature` から作っていたので、**1 度も面を押していないのに
// 一覧で選んだ地物の名前が出て**、次の一手の「編集する面を選んでください」と矛盾していた。

describe('RingEditToolController — 対象欄は道具が押し込む (増分 5 の手直し B3)', () => {
  it('掴む前は空、掴んだら名前と「手順 n/2」が出る', () => {
    const h = mountRing();
    activateRing(h.store);
    expect(h.optionBar.get().target).toEqual({
      stage: RING_EDIT_STRINGS.stage(1),
      name: null,
    });

    selectTargetFace();
    expect(h.optionBar.get().target).toEqual({
      stage: RING_EDIT_STRINGS.stage(2),
      name: 'target（末端地物）',
    });
    h.unmount();
  });

  it('一覧で地物を選んでから構えても、押していない対象の名前は出ない（バグ狩り #6）', () => {
    const h = mountRing();
    // 「編集モードで一覧の行を押してから、輪郭の道具を構える」操作の再現。`setMode` を
    // 挟まないのは、同じモードへの `setMode` が選択を解除する仕様だからである（store.ts）。
    act(() => h.store.getState().setActiveFeature(TARGET_ID));
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditRing));
    // 選択は残る（増分 5c の裁定）が、**道具の対象ではない**ので対象欄は空である。
    expect(h.store.getState().activeFeature).toBe(TARGET_ID);
    expect(h.optionBar.get().target.name).toBeNull();
    h.unmount();
  });

  it('対象を離すと対象欄も空へ戻り、道具を降りると帯から消える', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    expect(h.optionBar.get().target.name).toBe('target（末端地物）');

    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 対象の面を離す
    expect(h.optionBar.get().target).toEqual({
      stage: RING_EDIT_STRINGS.stage(1),
      name: null,
    });

    act(() => h.store.getState().setActiveTool(null));
    expect(h.optionBar.get().target).toEqual({ stage: null, name: null });
    h.unmount();
  });
});

// --- FR-22: add a HOLE (first click in solid) → confirm drives U13 ------------

describe('RingEditToolController — hole/enclave add (FR-22)', () => {
  it('starting the tool shows the select-target guide and pushes an overlay batch', () => {
    const h = mountRing();
    activateRing(h.store);
    expect(screen.getByTestId('ring-edit-guide').textContent).toContain('面をクリック');
    // The render sink received an (empty) batch on the initial draft push.
    expect(h.drawSink.batches.length).toBeGreaterThan(0);
    h.unmount();
  });

  it('selecting a leaf target promotes it into the store selection', () => {
    const h = mountRing();
    activateRing(h.store);
    expect(h.store.getState().activeFeature).toBeNull();
    // A click in the SOLID fill (e.g. (2,2)) picks the target face (phase 1) — it starts
    // the draft but places NO vertex; the ring's own vertices come from the next clicks.
    selectTargetFace();
    expect(h.store.getState().activeFeature).toBe(TARGET_ID);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('0');
    h.unmount();
  });

  it('a hole draft (first click in solid) confirms via addRing → U13', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace(); // phase 1: the target face
    // Three clicks INSIDE the hole void ([5,15]²) are OUTSIDE the solid → would be enclave;
    // instead place a small hole INSIDE the solid ring (between outer 0..20 and hole 5..15).
    clickInput(1, 1); // first RING click in solid fill → hole mode
    clickInput(3, 1);
    clickInput(2, 3);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('3');
    // Confirm the drafted ring: addRing succeeds and the injected U13 process is called.
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    // On commit the draft is discarded (教訓 5.2) and the tool re-arms fresh for another
    // ring — the chrome stays mounted (like knife/merge) but the vertex draft is empty.
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('0');
    h.unmount();
  });

  it('undo removes the last placed vertex (FR-78)', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    fireEvent.click(screen.getByTestId('ring-edit-undo'));
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('1');
    h.unmount();
  });

  // B606: 穴あけ（B594）と同じく、足りない数 → 確定の方法、と段ごとに変わる。Enter はこの段では効かない。
  it('穴・飛び地の頂点の案内は、足りない点の数を言い、3 点目から［リングを確定］を言う', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    const guide = (): string => screen.getByTestId('ring-edit-guide').textContent ?? '';
    const confirm = `［${RING_EDIT_STRINGS.confirmRing}］`;
    expect(guide()).toBe(RING_EDIT_STRINGS.guideDrawRing);
    clickInput(1, 1);
    expect(guide()).toContain('あと 2 点');
    clickInput(3, 1);
    expect(guide()).toContain('あと 1 点');
    expect(guide()).not.toContain(confirm);
    clickInput(2, 3);
    expect(guide()).toContain(confirm);
    expect(guide()).not.toContain('Enter');
    fireEvent.click(screen.getByTestId('ring-edit-undo'));
    expect(guide()).toContain('あと 1 点');
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    expect(guide()).toBe(RING_EDIT_STRINGS.guideSelectDeleteTarget);
    h.unmount();
  });

  it('confirm is disabled below 3 vertices', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-confirm')).toBeDisabled();
    clickInput(2, 3);
    expect(screen.getByTestId('ring-edit-confirm')).not.toBeDisabled();
    h.unmount();
  });
});

// --- FR-78: グリッドスナップ — the toggle actually quantizes placed vertices ----------
//
// 整合レビュー穴1 (dead grid-snap toggle): placeAddVertex used to pass the raw click
// straight to placeFirstVertex/placeVertex, so the FR-78 grid-snap checkbox was a no-op
// (HB-4 class of dead toggle). The fix routes placement through the SAME resolveSnap
// single-source the add tool uses, quantizing to the project graticule. These drive the
// REAL controller and read the confirmed snapshot's vertices (what the confirm assembles).

describe('RingEditToolController — grid snap quantizes placed vertices (FR-78)', () => {
  // Raw clicks at NON-integer positions that, at a 1° graticule, snap to the exact
  // (1,1)(3,1)(2,3) solid-fill triangle the FR-22 confirm test uses.
  const rawClicks: ReadonlyArray<readonly [number, number]> = [
    [1.4, 1.4],
    [3.4, 0.6],
    [1.6, 3.4],
  ];

  function firstConfirmedVertices(h: Harness): ReadonlyArray<{ lon: number; lat: number }> {
    const call = h.startProcess.mock.calls[0]!;
    const snapshot = call[0] as { vertices: ReadonlyArray<{ coordinate: { lon: number; lat: number } }> };
    return snapshot.vertices.map((v) => v.coordinate);
  }

  it('B777: 吸着の切り替えは、右の表示の切り替え［グリッド］と違う名前で出る', () => {
    const h = mountRing();
    activateRing(h.store);
    expect(screen.getByTestId('ring-edit-gridsnap').closest('label')).toHaveTextContent('グリッドに吸着');
  });

  it('with grid snap ON the placed coordinates land on the graticule (quantized)', () => {
    const h = mountRing();
    // Fine 1° graticule so the snapped points are inside the solid fill (not degenerate).
    act(() => h.store.getState().updateProjectSetting('gridSpacingDeg', 1));
    activateRing(h.store);
    // Enable the grid-snap draft toggle, then pick the face and place the ring.
    act(() => {
      fireEvent.click(screen.getByTestId('ring-edit-gridsnap'));
    });
    selectTargetFace();
    for (const [lon, lat] of rawClicks) clickInput(lon, lat);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    // Every placed vertex snapped to the 1° graticule (integers) — NOT the raw click.
    expect(firstConfirmedVertices(h)).toEqual([
      { lon: 1, lat: 1 },
      { lon: 3, lat: 1 },
      { lon: 2, lat: 3 },
    ]);
    h.unmount();
  });

  it('with grid snap OFF the placed coordinates keep the raw (non-snapped) click', () => {
    const h = mountRing();
    act(() => h.store.getState().updateProjectSetting('gridSpacingDeg', 1));
    activateRing(h.store);
    // Leave grid snap OFF (default): the same raw clicks must NOT be quantized.
    selectTargetFace();
    for (const [lon, lat] of rawClicks) clickInput(lon, lat);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    expect(firstConfirmedVertices(h)).toEqual([
      { lon: 1.4, lat: 1.4 },
      { lon: 3.4, lat: 0.6 },
      { lon: 1.6, lat: 3.4 },
    ]);
    h.unmount();
  });
});

// --- FR-24: delete a ring by clicking inside it -------------------------------

describe('RingEditToolController — ring delete (FR-24)', () => {
  it('delete sub-mode: clicking inside the hole deletes it via deleteHoleRing → U13', () => {
    const h = mountRing();
    activateRing(h.store);
    // Switch to delete sub-mode.
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    // **画面の言葉を直書きしない**（開発ガイド §5.64。旧版は '削除' の 2 文字を直に
    // 見ていたので、増分 5 の手直し E2 で案内文を「穴・飛び地を削除…」へ言い換えたときに
    // ここだけ置き去りになって落ちた）。見たいのは「消す側の案内に切り替わったか」なので、
    // 画面と同じ定数と突き合わせる。
    expect(screen.getByTestId('ring-edit-guide').textContent).toBe(
      RING_EDIT_STRINGS.guideSelectDeleteTarget,
    );
    selectTargetFace(); // phase 1: the face whose ring is deleted
    // Click inside the hole void ([5,15]²) → the deepest containing ring is the hole.
    clickInput(10, 10);
    // **増分 7 の中身 7**: 押した瞬間には消さず、影響の一覧を出してから確定する
    // （N-05 / 設計書 §A.3。器は地物・錨・頂点の削除と同じ 1 つ）。
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(screen.getByTestId('ring-delete-impact')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ring-delete-impact-confirm'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it('最後の外周を消すときは、自動で消える上位領域を「自動で消える地物」の群で予告する（H2）', () => {
    const notice = REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年');
    const asked: (typeof TARGET_ID)[] = [];
    const h = mountRing(committedOutcome, (featureId) => {
      asked.push(featureId);
      return [notice];
    });
    activateRing(h.store);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    selectTargetFace();
    // 外周と穴の間（[0,20]² の外周の中で、穴 [5,15]² の外）を押すと、最後の外周を消す。
    clickInput(2, 2);
    expect(asked).toEqual([TARGET_ID]);
    const auto = screen.getByTestId('ring-delete-impact-auto');
    expect(auto.textContent).toContain(PROPERTY_STRINGS.impactHeadingAuto);
    expect(auto.textContent).toContain(notice);
    h.unmount();
  });

  it('穴を消すときは、自動で消える上位領域の群を出さない', () => {
    const h = mountRing(committedOutcome, () => ['出ないはずの文']);
    activateRing(h.store);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    selectTargetFace();
    clickInput(10, 10);
    expect(screen.getByTestId('ring-delete-impact')).toBeInTheDocument();
    expect(screen.queryByTestId('ring-delete-impact-auto')).not.toBeInTheDocument();
    h.unmount();
  });

  it('輪郭の削除は［キャンセル］で何も起きない（確定までドメインを壊さない＝教訓 5.22）', () => {
    const h = mountRing();
    activateRing(h.store);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    selectTargetFace();
    clickInput(10, 10);
    fireEvent.click(screen.getByTestId('ring-delete-impact-cancel'));
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ring-delete-impact')).not.toBeInTheDocument();
    h.unmount();
  });

  it('a click that hits no ring surfaces a Japanese message and does not confirm', () => {
    const h = mountRing();
    activateRing(h.store);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    selectTargetFace(); // phase 1: the face
    // Phase 2 is hit-test INDEPENDENT, so a click far outside the face still reaches
    // deleteRingAt — where ringAtPoint finds no containing ring. That branch must say
    // WHY (教訓 5.12) and must NOT drive U13.
    clickInput(80, 80);
    expect(screen.getByTestId('ring-edit-message').textContent).toContain(
      '対象のリングが見つかりませんでした',
    );
    expect(h.startProcess).not.toHaveBeenCalled();
    h.unmount();
  });
});

// --- 世界を一周するリング (N-51 / 技術方針 §6.8) -----------------

describe('RingEditToolController — 保存できない長さの辺と、世界を一周するリング', () => {
  it('閉じる辺がちょうど 180 度のリングは、途中に頂点を配置するよう案内して断る (N-51)', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    // 面の外から描き始めるので飛び地。どちら回りか決まらないので、一周とも読まない。
    clickInput(-90, 50);
    clickInput(0, 70);
    clickInput(90, 50);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(screen.getByTestId('ring-edit-message').textContent).toContain('世界を半周以上');
    expect(screen.getByTestId('ring-edit-message').textContent).toContain('途中に頂点を配置して');
    h.unmount();
  });

  it('北極と南極の頂点が隣り合えば、断りの理由を日本語で出す', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(-170, 50);
    clickInput(-150, 90);
    clickInput(-150, -90);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(screen.getByTestId('ring-edit-message').textContent).toBe(ADD_STRINGS.polesAdjacentRefused);
    h.unmount();
  });
});

describe('RingEditToolController — 地図の外と、確定の関門の断り（増分 3 の手直し 2 回目）', () => {
  it('緯度 ±90 度の外を押すと、極の頂点になる', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(0, 120);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('1');
    clickInput(0, 90);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    expect(screen.queryByTestId('ring-edit-message')?.textContent ?? '').toBe('');
    h.unmount();
  });

  it('確定の関門が断ったら、下書きを黙って捨てずに理由を出す', () => {
    // これまでは `Refused` を `discard()` に落としていたので、確定を押しても
    // **何も起きず理由も出ない**（現状分析 C1 と同じ「無反応」）状態だった。
    const h = mountRing(refusedOutcome);
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(2, 1);
    clickInput(2, 2);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(screen.getByTestId('ring-edit-message').textContent).toContain('半周以上');
    // 下書きは残る（直して確定し直せる）。
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('3');
    h.unmount();
  });
});

// --- 一時状態全経路破棄 (教訓 5.2) --------------------------------------------

describe('RingEditToolController — transient state discarded on every exit path', () => {
  // **増分 5 の手直し B1 で契約が変わった**（設計書 §D.4）。旧版は「Escape 1 回で道具ごと
  // 消える」を固定していたが、それが GPT #8 の欠陥そのものだった ―― 1 回の Escape で
  // 「手順の対象」「元からの選択」「道具」の三段がまとめて落ちていた。いまは 1 回で 1 段。
  it('Escape は頂点列だけをまとめて捨て、対象の面も道具も保つ（階段 1 段目）', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByTestId('ring-edit-tool')).toBeInTheDocument();
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('0');
    // 下書きは残る（面を掛んだまま）ので、次に打つ点は同じ面の輪郭になる。
    expect(screen.getByTestId('ring-edit-tool').dataset['flow']).toBe('drafting');
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    h.unmount();
  });

  it('Escape 2 回目で対象の面だけを離し、道具は持ったまま（階段 2 段目）', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 1 段目: 頂点列
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 2 段目: 対象の面
    expect(screen.getByTestId('ring-edit-tool')).toBeInTheDocument();
    expect(screen.getByTestId('ring-edit-tool').dataset['flow']).toBe('selecting-target');
    expect(h.store.getState().activeFeature).toBeNull();
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    h.unmount();
  });

  it('Escape 3 回目は道具が何もせず、大域の階段へ譲る（preventDefault しない）', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 対象を離す
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    h.unmount();
  });

  it('switching away from the ring tool discards a draft in progress and clears the overlay', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    expect(screen.queryByTestId('ring-edit-tool')).not.toBeInTheDocument();
    // The render sink got a final EMPTY batch on discard (overlay cleared).
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(0);
    // Re-activating starts a FRESH session (no carried-over vertices).
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('1');
    h.unmount();
  });

  it.each([0, 1, 2])('B402: %i 点で削除へ切り替えても聞かず、捨てた点だけを知らせる', (count) => {
    const discarded = vi.fn();
    const h = mountRing(undefined, undefined, discarded);
    activateRing(h.store);
    selectTargetFace();
    if (count > 0) clickInput(1, 1);
    if (count > 1) clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-vertex-count')).toHaveTextContent(String(count));
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    expect(screen.getByTestId('ring-edit-submode')).toHaveTextContent(RING_EDIT_STRINGS.switchToAdd);
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    expect(discarded.mock.calls).toEqual(count === 0 ? [] : [[count]]);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    expect(screen.getByTestId('ring-edit-vertex-count')).toHaveTextContent('0');
    expect(discarded.mock.calls).toEqual(count === 0 ? [] : [[count]]);
    expect(h.startProcess).not.toHaveBeenCalled();
  });

  it.each([
    { part: '穴', points: [[1, 1], [3, 1], [3, 3]] },
    { part: '飛び地', points: [[24, 24], [27, 24], [27, 27]] },
  ])('B402: $part の描きかけは［続ける］や Esc で残り、承認してから削除へ切り替わる', ({ points }) => {
    const discarded = vi.fn();
    const h = mountRing(undefined, undefined, discarded);
    activateRing(h.store);
    selectTargetFace();
    for (const [lon, lat] of points) clickInput(lon!, lat!);
    const count = screen.getByTestId('ring-edit-vertex-count');
    expect(count).toHaveTextContent('3');
    const target = h.optionBar.get().target;
    const primitives = h.drawSink.batches.at(-1);
    const toggle = () => fireEvent.click(screen.getByTestId('ring-edit-submode'));
    const checkDraft = () => {
      expect(count).toHaveTextContent('3');
      expect(h.optionBar.get().target).toEqual(target);
      expect(h.store.getState().activeFeature).toBe(TARGET_ID);
      expect(h.drawSink.batches.at(-1)).toBe(primitives);
      expect(screen.getByTestId('ring-edit-submode')).toHaveTextContent(RING_EDIT_STRINGS.switchToDelete);
      expect(discarded).not.toHaveBeenCalled();
    };
    toggle();
    expect(screen.getByTestId('ring-edit-draft-discard-confirm')).toBeInTheDocument();
    checkDraft();
    fireEvent.click(screen.getByTestId('ring-edit-draft-discard-no'));
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    checkDraft();
    toggle();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    checkDraft();
    toggle();
    fireEvent.click(screen.getByTestId('ring-edit-draft-discard-yes'));
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    expect(count).toHaveTextContent('0');
    expect(h.drawSink.batches.at(-1)).toBe(0);
    expect(screen.getByTestId('ring-edit-submode')).toHaveTextContent(RING_EDIT_STRINGS.switchToAdd);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    expect(discarded.mock.calls).toEqual([[3]]);
    expect(h.startProcess).not.toHaveBeenCalled();
  });

  // The ONE piece of state deliberately EXCLUDED from the reset契約 — pinned so the
  // exclusion is a decision, not a drift (敵対レビュー LOW: 契約が暗黙だった).
  // Grid snap is a user PREFERENCE: it carries no geometry/target/draft and is always
  // visible in the checkbox, so it cannot silently leak an operation into the next one.
  it('grid snap is a PREFERENCE: it survives sub-mode switch and tool switch (not reset)', () => {
    const h = mountRing();
    activateRing(h.store);
    act(() => {
      fireEvent.click(screen.getByTestId('ring-edit-gridsnap'));
    });
    expect(screen.getByTestId('ring-edit-gridsnap')).toBeChecked();
    // A sub-mode switch (a discard path) drops the draft but keeps the preference.
    fireEvent.click(screen.getByTestId('ring-edit-submode')); // → delete
    fireEvent.click(screen.getByTestId('ring-edit-submode')); // → add
    expect(screen.getByTestId('ring-edit-gridsnap')).toBeChecked();
    // A full tool switch (resetForSwitch) + re-arm (start) likewise keeps it.
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    activateRing(h.store);
    expect(screen.getByTestId('ring-edit-gridsnap')).toBeChecked();
    h.unmount();
  });
});

// バグハント第11波 #3/#6 — the ring-edit controller's OWN window keydown listener (Escape /
// Ctrl+Z, live while a session runs) MUST honour the SAME focus guard the global dispatcher
// does (教訓 5.13 single predicate). The timeline year field / sidebar inputs are live even
// while a ring draft is drawn; a Ctrl+Z / Escape with a text input focused must edit the
// TEXT natively, NOT undo a draft vertex (#3) or cancel the ring edit (#6). A non-editable
// focus still cancels / undoes as before.
describe('RingEditToolController — バグハント第11波 (#3/#6): focus guard on the keydown listener', () => {
  function focusedInput(type = 'text'): HTMLInputElement {
    const input = document.createElement('input');
    input.type = type;
    document.body.appendChild(input);
    input.focus();
    return input;
  }

  /** 面を掴んだ直後の局面。 */
  function flowAfterTarget(): string {
    return 'drafting';
  }

  function drawTwoVertices(): void {
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
  }

  it('Ctrl+Z with a text input focused does NOT undo a vertex and does NOT preventDefault (#3)', () => {
    const h = mountRing();
    activateRing(h.store);
    drawTwoVertices();
    const input = focusedInput('number');
    const ev = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
    h.unmount();
  });

  it('Escape with a text input focused does NOT cancel the ring edit and does NOT preventDefault (#6)', () => {
    const h = mountRing();
    activateRing(h.store);
    drawTwoVertices();
    const input = focusedInput('text');
    const ev = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    // Still drafting (not cancelled): the chrome is up with its 2 vertices.
    expect(screen.getByTestId('ring-edit-tool')).toBeInTheDocument();
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('2');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
    h.unmount();
  });

  it('頂点が無いときの Ctrl+Z は掴んだ面を離して面の選び直しへ戻る（2026-11-03 の所有者の裁定）', () => {
    // B64 の取り込み（2026-11-01）で「ツール側で処理せずグローバルな取り消しへ渡す」仕様に
    // 変えたのを戻した。解除のしかたは Escape の 2 段目と同じ（ツールは選択したまま、ツールが
    // 昇格させた選択だけを戻す）。
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe(flowAfterTarget());
    expect(h.store.getState().activeFeature).not.toBeNull();
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.keyDown(button, { key: 'z', ctrlKey: true });
    });
    // 道具が受けた（大域の取り消しへは届かない）。
    expect(notPrevented).toBe(false);
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('selecting-target');
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    // 道具を構える前は何も選んでいなかったので、選択も外れる。
    expect(h.store.getState().activeFeature).toBeNull();
    button.remove();
    h.unmount();
  });

  it('Ctrl+Shift+Z はやり直しの別名なので、頂点が無くても面を離さず、頂点も戻さない（Ctrl+Y と同じ）', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    let notPrevented = false;
    act(() => {
      notPrevented = fireEvent.keyDown(button, { key: 'Z', ctrlKey: true, shiftKey: true });
    });
    // 道具は受けない（大域のやり直しの割り振りへ任せる）。面は掴んだまま。
    expect(notPrevented).toBe(true);
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe(flowAfterTarget());
    // 頂点があっても戻さない。
    clickInput(1, 1);
    act(() => {
      fireEvent.keyDown(button, { key: 'Z', ctrlKey: true, shiftKey: true });
    });
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('1');
    button.remove();
    h.unmount();
  });

  it('Escape / Ctrl+Z from a NON-editable focus still undoes / cancels (no regression)', () => {
    const h = mountRing();
    activateRing(h.store);
    drawTwoVertices();
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    act(() => fireEvent.keyDown(button, { key: 'z', ctrlKey: true }));
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('1');
    // Escape は階段の 1 段目 ―― 残りの頂点列をまとめて捨てる（道具は降りない。
    // 増分 5 の手直し B1 / 設計書 §D.4.1）。
    act(() => fireEvent.keyDown(button, { key: 'Escape' }));
    expect(screen.getByTestId('ring-edit-tool')).toBeInTheDocument();
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('0');
    button.remove();
    h.unmount();
  });
});

// B97 / 教訓 5.95 — 確定の手続きに渡して止まっている間の局面。
describe('RingEditToolController — 重なりで止まっている間 (B97 / 教訓 5.95)', () => {
  const conflictsPendingOutcome: ReleaseOutcome<S> = {
    kind: RELEASE_OUTCOME.Processed,
    result: {
      status: PROCESS_STATUS.ConflictsPending,
      conflicts: [],
      unresolvedConflictIds: [],
      trialState: NEXT_STATE,
    },
    proposal: createEditProposal(TARGET_ID, ANCHOR, buildSnapshot({ vertices: [] })),
  };

  /** 穴を 4 点打って確定し、止まった状態にする。 */
  function pausedHarness(): Harness {
    const h = mountRing(conflictsPendingOutcome);
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    clickInput(3, 3);
    clickInput(1, 3);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    return h;
  }

  it('止まった局面になり、確定は押せず、状態の知らせが出る', () => {
    const h = pausedHarness();
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('conflict-paused');
    expect(screen.getByTestId('ring-edit-conflict-paused').textContent).toBe(
      RING_EDIT_STRINGS.conflictPaused,
    );
    expect((screen.getByTestId('ring-edit-confirm') as HTMLButtonElement).disabled).toBe(true);
    h.unmount();
  });

  it('打鍵は道具に届かない（Escape で道具を降りない・Ctrl+Z で頂点を減らさない）', () => {
    const h = pausedHarness();
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    });
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('conflict-paused');
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('4');
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    h.unmount();
  });

  it('B491: 宿主が重なりの解決をやめて戻す口を呼ぶと、打った点はそのままで確定を押す前へ戻る', () => {
    let resume: (() => void) | undefined;
    const h = mountRing(conflictsPendingOutcome, undefined, undefined, (_result, _proposal, _drawnShape, back) => {
      resume = back;
    });
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    clickInput(3, 3);
    clickInput(1, 3);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('conflict-paused');
    act(() => resume!());
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).not.toBe('conflict-paused');
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('4');
    expect((screen.getByTestId('ring-edit-confirm') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    // 戻った後は普通の描きかけ: Ctrl+Z で最後の点を戻せる。
    act(() => {
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    });
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('3');
    h.unmount();
  });

  it('B491: 解決の画面を閉じた Esc・Enter を押しっぱなしにしても、戻った点を捨てず、確定し直しもしない', () => {
    let resume: (() => void) | undefined;
    const onConflicts = vi.fn((_result: unknown, _proposal: unknown, _drawnShape: boolean, back: () => void) => {
      resume = back;
    });
    const h = mountRing(conflictsPendingOutcome, undefined, undefined, onConflicts);
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    clickInput(3, 3);
    clickInput(1, 3);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    act(() => resume!());
    for (const key of ['Escape', 'Escape', 'Escape', 'Enter', 'Enter']) {
      act(() => {
        fireEvent.keyDown(document.body, { key, repeat: true });
      });
    }
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('4');
    expect(onConflicts).toHaveBeenCalledTimes(1);
    // 離して押し直した Esc は、今までどおり描きかけを捨てる段へ進む。
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect(
      screen.queryByTestId('ring-edit-draft-discard-confirm') !== null ||
        screen.getByTestId('ring-edit-vertex-count').textContent === '0',
    ).toBe(true);
    h.unmount();
  });

  it('宿主が道具を構え直しても「捨てますか」を出さず、面選びへ戻る（§5.95 の症状）', () => {
    const h = pausedHarness();
    const s = h.store.getState();
    act(() => {
      s.setActiveTool(null, s.selection);
    });
    act(() => {
      h.store.getState().setActiveTool(TOOL_ID.EditRing, s.selection);
    });
    expect(screen.queryByTestId('ring-edit-draft-discard-confirm')).toBeNull();
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('selecting-target');
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('0');
    h.unmount();
  });

  it('止まった間は、カーソルを追う辺と仮の頂点を地図に残さない（確定のボタンへ向かって地図を出た所）', () => {
    const h = mountRing(conflictsPendingOutcome);
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    clickInput(3, 3);
    clickInput(1, 3);
    const placedOnly = h.drawSink.batches[h.drawSink.batches.length - 1]!;
    const layer = screen.getByTestId('ring-edit-input-layer');
    fireEvent.pointerMove(layer, { clientX: 97, clientY: -13 });
    // 確定の前は、置いた形にカーソルへの辺と仮の頂点が足されている。
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBeGreaterThan(placedOnly);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('conflict-paused');
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(placedOnly);
    // 止まっている間にポインタが地図を通っても、下見は戻らない。
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(placedOnly);
    h.unmount();
  });

  it('B338: 描いている途中でポインタが地図を出たら、カーソルを追う辺と仮の頂点を消し、戻ればまた出す', () => {
    const h = mountRing();
    activateRing(h.store);
    selectTargetFace();
    clickInput(1, 1);
    clickInput(3, 1);
    clickInput(3, 3);
    const last = (): number => h.drawSink.batches[h.drawSink.batches.length - 1]!;
    const placedOnly = last();
    const layer = screen.getByTestId('ring-edit-input-layer');
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(last()).toBeGreaterThan(placedOnly);
    fireEvent.pointerLeave(layer);
    expect(last()).toBe(placedOnly);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('3');
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(last()).toBeGreaterThan(placedOnly);
    h.unmount();
  });

  it('消す側で止まっても、やめ方は同じ', () => {
    const h = mountRing(conflictsPendingOutcome);
    activateRing(h.store);
    fireEvent.click(screen.getByTestId('ring-edit-submode'));
    selectTargetFace();
    clickInput(10, 10);
    fireEvent.click(screen.getByTestId('ring-delete-impact-confirm'));
    expect(screen.getByTestId('ring-edit-tool').getAttribute('data-flow')).toBe('conflict-paused');
    h.unmount();
  });
});

// --- FR-25: 点を配置するたびに、穴・飛び地の制約の違反を知らせる（B894） ---------------------

describe('RingEditToolController — 描いている途中で制約の違反を知らせる（FR-25、B894）', () => {
  /** 対象の面（[0,20]² の外周と [5,15]² の穴）を選んで、点を順に置く。 */
  function drawing(points: readonly (readonly [number, number])[], onDraw?: RingEditDrawSink['drawRingEdit']): Harness {
    const h = mountRing();
    if (onDraw !== undefined) h.drawSink.drawRingEdit = onDraw;
    activateRing(h.store);
    selectTargetFace();
    for (const [lon, lat] of points) clickInput(lon, lat);
    return h;
  }
  const bar = (h: Harness): { text: string | null; refusal: boolean } => {
    const { nextStep, nextStepIsRefusal } = h.optionBar.get();
    return { text: nextStep, refusal: nextStepIsRefusal };
  };
  const { breaks, breaksOnClosing } = RING_EDIT_STRINGS;

  it('置いた線が制約に反すると、2 点でも、どの制約に反したかを断りとして出す。戻すと消える', () => {
    const h = drawing([[1, 1], [30, 1]]);
    expect(bar(h)).toEqual({ text: breaks['hole-leaves-outer'], refusal: true });
    fireEvent.click(screen.getByTestId('ring-edit-undo'));
    expect(bar(h)).toEqual({ text: RING_EDIT_STRINGS.guideDrawRingMore(2), refusal: false });
    clickInput(7, 7);
    expect(bar(h)).toEqual({ text: breaks['holes-cross'], refusal: true });
    // 点の配置は止めない。
    clickInput(1, 3);
    expect(screen.getByTestId('ring-edit-vertex-count').textContent).toBe('3');
    h.unmount();
  });

  it('飛び地が外周と重なるときと、穴の中の飛び地が穴からはみ出すときも、それぞれの文を出す', () => {
    const outside = drawing([[30, 1], [10, 1]]);
    expect(bar(outside).text).toBe(breaks['enclaves-cross']);
    outside.unmount();
    const inHole = drawing([[7, 7], [17, 7]]);
    expect(bar(inHole).text).toBe(breaks['enclave-leaves-hole']);
    inHole.unmount();
  });

  it('閉じる線だけが制約に反するときは、「閉じると」と言う。点を追加して解消すれば消える', () => {
    const h = drawing([[1, 1], [19, 1], [19, 19]]);
    expect(bar(h)).toEqual({ text: breaksOnClosing['holes-cross'], refusal: true });
    clickInput(18, 19);
    expect(bar(h).text).toBe(breaksOnClosing['holes-cross']);
    clickInput(18, 2);
    expect(bar(h)).toEqual({ text: RING_EDIT_STRINGS.guideDrawRingReady, refusal: false });
    h.unmount();
  });

  it('違反がなければ何も出さない。まだ閉じられない 2 点では、閉じた形の違反を言わない', () => {
    const h = drawing([[1, 1], [19, 1]]);
    expect(bar(h)).toEqual({ text: RING_EDIT_STRINGS.guideDrawRingMore(1), refusal: false });
    clickInput(2, 3);
    expect(bar(h)).toEqual({ text: RING_EDIT_STRINGS.guideDrawRingReady, refusal: false });
    h.unmount();
  });

  it('知らせが出たまま確定を押すと、理由と次にできることを言って断り、何も記録しない', () => {
    const h = drawing([[1, 1], [30, 1], [2, 3]]);
    fireEvent.click(screen.getByTestId('ring-edit-confirm'));
    expect(h.startProcess).not.toHaveBeenCalled();
    const refused = '穴が外周からはみ出すため、確定できません。［1 つ戻す］を押し、頂点を配置し直してください。';
    expect(screen.getByTestId('ring-edit-message').textContent).toBe(refused);
    expect(bar(h)).toEqual({ text: refused, refusal: true });
    h.unmount();
  });

  it('制約に反する線を、赤で描く', () => {
    const red = (prims: readonly DrawPrimitive[]) =>
      prims.flatMap((p) => (p.kind === 'line' && p.stroke === '#d32f2f' ? [p.points] : []));
    let last: readonly DrawPrimitive[] = [];
    const h = drawing([[1, 1], [3, 1], [30, 1]], (prims) => {
      last = prims;
    });
    // 閉じる線 (30,1)→(1,1) も外へ出る。
    expect(red(last)).toEqual([
      [{ lon: 3, lat: 1 }, { lon: 30, lat: 1 }],
      [{ lon: 30, lat: 1 }, { lon: 1, lat: 1 }],
    ]);
    h.unmount();
  });

  it('ポインターを動かしても検証し直さない', () => {
    const h = drawing([[1, 1], [30, 1], [2, 3]]);
    const reads = vi.spyOn(h.vertexStore.byId, 'get');
    const layer = screen.getByTestId('ring-edit-input-layer');
    for (let i = 0; i < 20; i += 1) fireEvent.pointerMove(layer, { clientX: i, clientY: 3 });
    expect(reads).not.toHaveBeenCalled();
    clickInput(4, 4);
    expect(reads).toHaveBeenCalled();
    h.unmount();
  });
});

describe('グリッドに吸着しているときの仮の線（B665）', () => {
  it('吸着した後の位置へ引く。そこに点を置いた形と同じになる', () => {
    const h = mountRing();
    let drawn: readonly DrawPrimitive[] = [];
    h.drawSink.drawRingEdit = (prims) => { drawn = prims; };
    act(() => h.store.getState().updateProjectSetting('gridSpacingDeg', 1));
    activateRing(h.store);
    selectTargetFace();
    fireEvent.click(screen.getByTestId('ring-edit-gridsnap'));
    clickInput(1, 1);
    clickInput(3, 1);
    fireEvent.pointerMove(screen.getByTestId('ring-edit-input-layer'), { clientX: 2.6, clientY: 3.4 });
    expect(drawn.flatMap((p) => (p.kind === 'point' ? [p.at] : []))).toContainEqual({ lon: 3, lat: 3 });
    expect(drawn.flatMap((p) => (p.kind === 'line' ? [p.points] : []))).toContainEqual([{ lon: 3, lat: 1 }, { lon: 3, lat: 3 }]);
    h.unmount();
  });
});
