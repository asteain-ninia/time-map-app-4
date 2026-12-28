// U30 — CROSS-LAYER INTEGRATION test (bughunt3: merge-no-reduction 回帰防止).
//
// REGRESSION CONTEXT (bughunt3): the 結合 (merge, edit.merge) toolbar tool was a DEAD
// button — it armed (aria-pressed toggled) but performed NO action. The whole
// src/domain/merge core (buildMergeProposal / MergeProposal / precondition / decision /
// command) was unit-tested but UNREACHABLE: NO UI consumed it (教訓 5.7「ロジックがあっても
// UI から呼ばれず機能しない」). Clicking two adjacent split-sibling faces left the feature
// count unchanged (9→9). The fix wired the missing消費する ui コンシューマ —
// {@link MergeToolController} + {@link useMergeTool} + the LIVE U13 merge binding
// (createLiveMergeBinding) + U44's applyMergeProposal — so 結合 actually folds the
// selected faces into one.
//
// THIS test mounts the REAL MergeToolController over ONE session store wired to the
// REAL createLiveMergeBinding (the production graph, no stub U13), drives the whole
// merge flow through the actual UI, and asserts the committed project's effective
// feature count DROPS (the exact reduction the dead button never produced). Runs in
// jsdom: the renderer transform + featureAtPoint are faked so the test is deterministic;
// the WIRING + the domain pipeline under test are production code.

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createLeafFeature, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, type Vertex } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';

import { createSessionStore, TIME_CHANGE_SOURCE, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { TOOL_ID } from '../shell/tools';
import { AppShell } from '../shell';
import { CommandRegistry, COMMAND_ID } from '../shell/commands';
import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { featureShapesAt } from '../discovery/marked-shapes';
import { createSharedIdMint } from '../tool-bootstraps';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';

import type { DrawPrimitive } from '../../render/map-renderer';
import { DEFAULT_MERGE_TARGET_STYLE } from '../../render/reaffiliation-batch';

import {
  MergeToolController,
  type MergeDrawSink,
} from './MergeToolController';
import type { ScreenToWorld, FeatureAtPoint, ResolveShapes } from '../shell/tool-ports';
import { MERGE_STRINGS } from './strings';
import { MSG_MERGE_NOT_PRESENT, MSG_MERGE_VERTICAL } from '../../domain/merge/messages';
import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createAggregateFeature } from '../../domain/feature';
import { asAnchorId } from '../../domain/ids';
import { createVertexStore } from '../../domain/vertex';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const ANCHOR = timePointYear(1000);

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** An axis-aligned [ox,ox+w]×[0,2] leaf + its vertices. */
function rectLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  w: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + w, 0],
    [ox + w, 2],
    [ox, 2],
  ];
  return leafFromCorners(idRaw, vPrefix, corners);
}

/** Build a single-territory leaf from explicit [lon, lat] corners. */
function leafFromCorners(
  idRaw: string,
  vPrefix: string,
  corners: readonly (readonly number[])[],
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]!, lat: c[1]! }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 1000, 1000),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

/** A project with TWO edge-adjacent leaves (share the x=2 boundary) at year 1000. */
function twoAdjacentLeaves(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2); // [0,2]×[0,2]
  const b = rectLeaf('leaf-b', 'vb', 2, 2); // [2,4]×[0,2] — adjacent on x=2
  let project = applyAddProposal(emptyProject(), {
    featureId: a.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: a.feature, vertices: a.vertices, sharedCandidateIds: new Map() },
  });
  project = applyAddProposal(project, {
    featureId: b.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: b.feature, vertices: b.vertices, sharedCandidateIds: new Map() },
  });
  return project;
}

/**
 * 経度 [-170,0] と [0,170] に広がる、辺を接した 2 つの横長の面 (緯度は [0,2])。途中に頂点が
 * あるのでどちらも 1 辺は 90 度以下 ―― それぞれ単体では保存できる。論理和は一直線上に並ぶ
 * 途中の頂点を落とし、結合後の上下の辺を「1 本で 340 度」にする (N-51)。結合はその頂点を
 * 挿し直す (B265)。
 */
function twoWideLeaves(): DomainRoot {
  const a = leafFromCorners('leaf-a', 'va', [
    [-170, 0],
    [-90, 0],
    [0, 0],
    [0, 2],
    [-90, 2],
    [-170, 2],
  ]);
  const b = leafFromCorners('leaf-b', 'vb', [
    [0, 0],
    [90, 0],
    [170, 0],
    [170, 2],
    [90, 2],
    [0, 2],
  ]);
  let project = applyAddProposal(emptyProject(), {
    featureId: a.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: a.feature, vertices: a.vertices, sharedCandidateIds: new Map() },
  });
  project = applyAddProposal(project, {
    featureId: b.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: b.feature, vertices: b.vertices, sharedCandidateIds: new Map() },
  });
  return project;
}

// Identity screen→world so a click at (clientX, clientY) lands at world (lon, lat).
const screenToWorld: ScreenToWorld = (clientX, clientY) => ({ lon: clientX, lat: clientY });

interface Harness {
  readonly store: StoreApi<SessionStore<DomainRoot>>;
  /** The LAST highlight batch the controller pushed to the render sink (HB3-15(c)). */
  readonly lastHighlight: () => readonly DrawPrimitive[];
  /** オプションバー（設計書 §C.4）。対象欄への押し込みを見るために持たせる。 */
  readonly optionBar: OptionBarStore;
  readonly unmount: () => void;
}

/** 隣り合う 2 面 ([0,2]² と [2,4]×[0,2]) 用の当たり判定 (本番の口の代役)。 */
const adjacentFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
  return null;
};

/** 横長の 2 面 ([-170,0] と [0,170]) 用の当たり判定。 */
const wideFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= -170 && p.lon < 0) return asFeatureId('leaf-a');
  if (p.lon >= 0 && p.lon <= 170) return asFeatureId('leaf-b');
  return null;
};

function mountMerge(
  project: DomainRoot = twoAdjacentLeaves(),
  featureAtPoint: FeatureAtPoint = adjacentFeatureAtPoint,
): Harness {
  const store = createSessionStore<DomainRoot>({
    initialDomain: project,
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });
  // Park the timeline at the leaves' anchor year so they are effective (the merge
  // anchor time the controller reads = store.currentTime).
  act(() => {
    store.getState().setCurrentTime(ANCHOR, TIME_CHANGE_SOURCE.NumericJump);
  });

  // The SHARED id minter (the SAME factory App uses) over the live root, so merge-minted
  // ids never collide with loaded ones (教訓 5.37).
  const mint = createSharedIdMint(() => store.getState().domain);
  const ids = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // The REAL live U13 merge binding (production pipeline; applyMergeProposal under it).
  const live = createLiveMergeBinding({
    getRoot: () => store.getState().domain,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });

  const resolveFeatures = () => featuresAt(store.getState().domain, store.getState().currentTime);
  const resolveStore = () => verticesAt(store.getState().domain, store.getState().currentTime);

  // 押した位置の地物を取得する処理。本番の処理（いま描画されている地物を選ぶ）は `map-pick-drawn.test.tsx` で
  // 確認する。ここは最上位の面だけなので、押した位置の面と同じになる。並びの違う組（横長の 2 面）は独自の処理を
  // 渡す。

  // HB3-15(c): the live shape resolver (the SAME live-lookup the App bootstrap uses).
  const resolveShapes: ResolveShapes = (id) =>
    featureShapesAt(store.getState().domain, store.getState().currentTime, id);

  // Capture the highlight batch the controller pushes on every selection change.
  let highlight: readonly DrawPrimitive[] = [];
  const drawSink: MergeDrawSink = {
    drawHighlight(primitives): void {
      highlight = primitives;
    },
  };

  // On commit, record the committed project back into the store (the SAME single
  // store-write App's recordCommit performs — applyCommandResult swaps the domain).
  const onCommitted = (result: ProcessResult<DomainRoot>): void => {
    if (result.status !== PROCESS_STATUS.Committed) return;
    const outcome = result.command.execute(store.getState().domain);
    act(() => {
      store.getState().applyCommandResult(outcome.state, outcome.result);
    });
  };

  // オプションバー（設計書 §C.4）。本番の合成ルートでは `ToolOptionBar` が持っているのと同じものを
  // 渡す（このツールは自身で持たず、対象欄だけを追加する）。
  const optionBar = new OptionBarStore();

  // **増分 5d: 確定の列はオプションバーの確定欄に出る**（地図の上には無い）。
  // 帯そのものを一緒に載せないと確定ボタンが DOM に現れない ―― 検査の都合ではなく、
  // **実物がそうなっている**ということである。
  const utils = render(
    <>
      <OptionBar store={optionBar} />
      <MergeToolController<DomainRoot>
        neighbourBorders={() => () => true}
        store={store}
        describeAbsent={(_d, _t, id) => (id === asFeatureId('gone') ? { name: '消えた面' } : null)}
        startProcess={live.startProcess}
        ids={ids}
        resolveFeatures={resolveFeatures}
        resolveStore={resolveStore}
        anchorTime={() => store.getState().currentTime}
        screenToWorld={screenToWorld}
        featureAtPoint={featureAtPoint}
        resolveShapes={resolveShapes}
        drawSink={drawSink}
        optionBar={optionBar}
        onCommitted={onCommitted}
      />
    </>,
  );

  return { store, lastHighlight: () => highlight, optionBar, unmount: utils.unmount };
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

function effectiveCount(store: StoreApi<SessionStore<DomainRoot>>): number {
  return featuresAt(store.getState().domain, store.getState().currentTime).length;
}

describe('MergeToolController — 結合 actually merges (bughunt3 merge-no-reduction 回帰防止)', () => {
  it('arming the tool shows the select guide and the disabled confirm button', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(screen.getByTestId('merge-guide').textContent).toContain('2 つ以上');
    // Confirm is disabled with fewer than 2 targets.
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    h.unmount();
  });

  it('clicking two adjacent faces then 結合を確定 → options dialog → 結合を実行 folds them into ONE (count 2→1)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(effectiveCount(h.store)).toBe(2);

    // Toggle both adjacent leaves into the target set.
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    // With 2 valid, non-vertically-related targets present at the time, confirm enables.
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();

    // CONFIRM opens the FR-52 options dialog (it no longer commits directly).
    fireEvent.click(screen.getByTestId('merge-confirm'));
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    // Accept the seeded defaults (親なし + inherit-first) and run → count drops.
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(effectiveCount(h.store)).toBe(1);
    h.unmount();
  });

  it('clicking the same face twice toggles it OUT (no merge possible with <2)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1); // add leaf-a
    clickInput(1, 1); // remove leaf-a
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    h.unmount();
  });

  it('toggled targets render a tool-specific highlight; clearing empties it (HB3-15(c))', () => {
    const h = mountMerge();
    activateMerge(h.store);
    // No targets yet → an empty highlight frame (教訓 5.18).
    expect(h.lastHighlight()).toEqual([]);

    // Toggle both adjacent leaves: each picked target gets an emphasis shape in the
    // merge tool colour, so the user SEES the chosen targets.
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    const shapes = h.lastHighlight().filter((p) => p.kind === 'shape');
    expect(shapes).toHaveLength(2);
    for (const s of shapes) {
      expect(s.kind).toBe('shape');
      if (s.kind === 'shape') expect(s.fill).toBe(DEFAULT_MERGE_TARGET_STYLE.fill);
    }

    // Untoggling one leaf drops its highlight (single truth: highlight == selection).
    clickInput(1, 1); // remove leaf-a
    expect(h.lastHighlight().filter((p) => p.kind === 'shape')).toHaveLength(1);
    h.unmount();
  });

  it('leaving the merge tool discards the transient target set (教訓 5.2 全経路で破棄)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    // Switch to another edit tool: the controller unmounts its chrome (idle).
    act(() => {
      h.store.getState().setActiveTool(TOOL_ID.EditSelect);
    });
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
    // Re-arming starts fresh with no leaked targets.
    act(() => {
      h.store.getState().setActiveTool(TOOL_ID.EditMerge);
    });
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    h.unmount();
  });
});

// --- B135: 存在の正本は錨。飾りの開始年／終了年で確定を止めず、止めるときは理由を言う ---
//
// 実機の欠陥（2026-11-01 の探索）: 3000 年に国を分けると新しい片の飾りの年は 3000 / 3000 に
// なる。3200 年へ動いて片どうしを結ぼうとすると、対象数は 2 なのに［結合を確定］が押せず、
// 案内も変わらなかった。前提の判定が錨ではなく飾りの年を読んでいた。ここの材料
// （`rectLeaf`）は飾りの年が 1000 / 1000 で錨が 1000 年から続く ―― 片と同じ形である。

/** 1000 年に始まる 2 面のうち、leaf-b だけ 1100 年で終わる（錨の終わり）。 */
function twoLeavesOneEnding(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2);
  const b = rectLeaf('leaf-b', 'vb', 2, 2);
  const historyOf = (
    id: string,
    feature: LeafFeature,
    vertices: Vertex[],
    end: ReturnType<typeof timePointYear> | null,
  ) => ({
    featureId: feature.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${id}`), { features: [feature], vertices: createVertexStore(vertices) }),
          ANCHOR,
          end,
        ),
      ],
    },
  });
  return {
    ...emptyProject(),
    histories: [
      historyOf('a', a.feature, a.vertices, null),
      historyOf('b', b.feature, b.vertices, timePointYear(1100)),
    ],
  };
}

/** 集約地物 agg とその下位 leaf-a（[0,2]²）。[2,4] を押すと集約地物が選ばれる当たり判定と組で使う。 */
function aggregateWithChild(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2);
  const child: LeafFeature = { ...a.feature, parentId: asFeatureId('agg') };
  const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('agg', 1000, 1000), color);
  return {
    ...emptyProject(),
    histories: [
      {
        featureId: agg.id,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-agg'), {
                features: [agg, child],
                vertices: createVertexStore(a.vertices),
              }),
              ANCHOR,
            ),
          ],
        },
      },
    ],
  };
}

const aggregateFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('agg');
  return null;
};

function moveTimeTo(h: Harness, year: number): void {
  act(() => {
    h.store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
  });
}

function nextStepText(): string {
  return screen.getByTestId('option-bar-next-step').textContent ?? '';
}

describe('MergeToolController — 存在の正本は錨で、飾りの年では確定を止めない (B135)', () => {
  it('飾りの年が 1000 / 1000 の 2 面を 1200 年で結べる（切った年より後の年で片を結ぶ形）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    moveTimeTo(h, 1200);
    expect(effectiveCount(h.store)).toBe(2); // 錨は 1000 年から続くので 1200 年にも居る。

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    expect(nextStepText()).toBe(MERGE_STRINGS.guideReady);

    fireEvent.click(screen.getByTestId('merge-confirm'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(effectiveCount(h.store)).toBe(1);
    h.unmount();
  });

  it('選んだあとで時間を動かして対象の 1 つが終わっていたら、確定が押せず、その理由が案内に出る', () => {
    const h = mountMerge(twoLeavesOneEnding());
    activateMerge(h.store);
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b（1100 年で終わる）
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();

    moveTimeTo(h, 1200); // leaf-b はもう居ない。
    expect(effectiveCount(h.store)).toBe(1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    expect(screen.getByTestId('merge-message').textContent).toBe(MSG_MERGE_NOT_PRESENT);
    expect(nextStepText()).toBe(MSG_MERGE_NOT_PRESENT);

    // 戻せば、また押せる（理由も消える）。
    moveTimeTo(h, 1050);
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    h.unmount();
  });

  it('上位と下位を一緒に選んだら、確定が押せず、その理由が案内に出る', () => {
    const h = mountMerge(aggregateWithChild(), aggregateFeatureAtPoint);
    activateMerge(h.store);
    clickInput(1, 1); // leaf-a（下位）
    clickInput(3, 1); // agg（上位）
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    expect(screen.getByTestId('merge-message').textContent).toBe(MSG_MERGE_VERTICAL);
    expect(nextStepText()).toBe(MSG_MERGE_VERTICAL);

    // 片方を外せば理由は消え、案内は「2 つ以上選んで」へ戻る。
    clickInput(3, 1);
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    expect(nextStepText()).toBe(MERGE_STRINGS.guideSelect);
    h.unmount();
  });
});

// --- W3-AB fix-forward: キャンセル後の再アーム (knife / drill / ring-edit と対称) --------
//
// W3-B は knife / drill を ring-edit と同じ `setActiveTool(null)` に揃えたが merge /
// reparent は `onCancelled` フックすら持たず、cancel が `reset(Idle)` だけだった。
// コントローラは Idle で `return null` なので、キャンセル後は **activeTool が EditMerge の
// まま(toolbar は aria-pressed=true)でセッションだけ消える** — 同じボタンをもう一度押すと
// ストアの press-toggle が tool→null を走らせて「何も起きない」。knife/drill で潰したのと
// 完全に同一の dead-button バグが 2 ツールに残っていた (規約が 5 ツール中 3 でしか成立して
// いなかった)。
describe('MergeToolController — キャンセルはツール選択も解除して再アームできる (W3-AB)', () => {
  // **増分 5 の手直し B1: 道具を降りるのは［キャンセル］ボタンだけになった。** Escape は
  // 1 回で 1 段戻る階段で、道具を降りるのは大域の階段のいちばん下（設計書 §D.4）。
  // ここが固定したいのは「取りやめたあと同じボタンをもう一度押せば構え直せる」ことである。
  it('キャンセル（［キャンセル］）で activeTool が null になり、同じツールの再選択で復活する', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');

    act(() => {
      fireEvent.click(screen.getByTestId('merge-cancel'));
    });
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
    // The toolbar's aria-pressed mirrors `activeTool`; it must NOT stay pressed.
    expect(h.store.getState().activeTool).toBeNull();

    // 実機 repro: the user pressed the SAME button again and nothing happened.
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditMerge));
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    h.unmount();
  });

  it('キャンセルボタンも同じ経路 (単一の解除経路)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    fireEvent.click(screen.getByTestId('merge-cancel'));
    expect(h.store.getState().activeTool).toBeNull();
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
    h.unmount();
  });

  it('FR-52 ダイアログの取消 (cancelChoose) はツールを解除しない (対象選択へ戻るだけ)', () => {
    // cancelChoose は「セッションを畳む」ではなく「選択へ戻る」なので cancel とは別経路。
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    clickInput(3, 1);
    fireEvent.click(screen.getByTestId('merge-confirm'));
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('merge-options-cancel'));
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    h.unmount();
  });
});

// bughunt-review — the e63c8b9 global-shortcut suspension MISSED the merge flow. The
// FR-52 MergeOptionsDialog (opened at MERGE_FLOW.Choosing) is a real keyboard-owning
// modal that handles ONLY Esc via React onKeyDown, transparent to the global window
// keydown listener. Without the controller reporting onDrawingChange(true), a global
// Ctrl+Z would fire EditUndo straight THROUGH the open dialog and undo the last
// committed domain op. This block mounts the REAL production graph (AppShell wiring
// useShortcuts + MergeToolController) over ONE store, with the host derivation
// (suspended = mergeDrawing) the App uses, plus a live EditUndo on the SAME registry
// the shell dispatches — the exact production mechanism, no stand-in for the suspension.
describe('MergeToolController bughunt-review: Ctrl+Z does NOT leak through the merge flow', () => {
  function mountWithGlobalUndo(): {
    store: StoreApi<SessionStore<DomainRoot>>;
    globalUndo: ReturnType<typeof vi.fn>;
  } {
    const store = createSessionStore<DomainRoot>({
      initialDomain: twoAdjacentLeaves(),
      initial: { mode: EDIT_MODE.Edit, activeTool: null },
    });
    act(() => {
      store.getState().setCurrentTime(ANCHOR, TIME_CHANGE_SOURCE.NumericJump);
    });

    const registry = new CommandRegistry();
    const globalUndo = vi.fn();
    registry.register(COMMAND_ID.EditUndo, { run: globalUndo });

    const mint = createSharedIdMint(() => store.getState().domain);
    const ids = {
      nextFeatureId: () => asFeatureId(mint('f')),
      nextVertexId: () => asVertexId(mint('v')),
      nextRingId: () => asRingId(mint('r')),
    };
    const live = createLiveMergeBinding({
      getRoot: () => store.getState().domain,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    });
    const resolveFeatures = () =>
      featuresAt(store.getState().domain, store.getState().currentTime);
    const resolveStore = () =>
      verticesAt(store.getState().domain, store.getState().currentTime);
    const featureAtPoint: FeatureAtPoint = (p) => {
      if (p.lat < 0 || p.lat > 2) return null;
      if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
      if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
      return null;
    };

    // Mirror the App.tsx host wiring: hold the merge-drawing flag, thread it as
    // `suspended` into AppShell, and feed the controller's onDrawingChange back into it.
    // **増分 5d: 確定の列はオプションバーの確定欄に出る**ので、シェルの
    // `optionBar` スロットへ帯を載せる（本番の合成ルートと同じ形）。
    const optionBar = new OptionBarStore();
    function Host(): JSX.Element {
      const [mergeDrawing, setMergeDrawing] = useState(false);
      return (
        <AppShell
          store={store}
          registry={registry}
          suspended={mergeDrawing}
          optionBar={<OptionBar store={optionBar} />}
          overlay={
            <MergeToolController<DomainRoot>
              neighbourBorders={() => () => true}
              store={store}
              optionBar={optionBar}
              startProcess={live.startProcess}
              ids={ids}
              resolveFeatures={resolveFeatures}
              resolveStore={resolveStore}
              anchorTime={() => store.getState().currentTime}
              screenToWorld={screenToWorld}
              featureAtPoint={featureAtPoint}
              onDrawingChange={setMergeDrawing}
            />
          }
        />
      );
    }
    render(<Host />);
    return { store, globalUndo };
  }

  it('the global EditUndo never fires while the MergeOptionsDialog is open', () => {
    const { store, globalUndo } = mountWithGlobalUndo();
    activateMerge(store);

    // Pick two adjacent leaves and open the FR-52 options dialog (Choosing).
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    act(() => {
      fireEvent.click(screen.getByTestId('merge-confirm'));
    });
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    // Ctrl+Z while the dialog is open: the global EditUndo (which would roll back a
    // committed domain op) is suspended because the merge flow reported drawing=true.
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(globalUndo).not.toHaveBeenCalled();
  });

  it('the global EditUndo re-arms once the merge session ends (back to Idle)', () => {
    const { store, globalUndo } = mountWithGlobalUndo();
    activateMerge(store);
    clickInput(1, 1); // a session is now active (Selecting) → suspended
    // Leaving the merge tool ends the session → suspension lifts; the global undo is live.
    act(() => store.getState().setActiveTool(TOOL_ID.EditSelect));
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(globalUndo).toHaveBeenCalledTimes(1);
  });
});

// バグハント第11波 #6 — the merge controller's OWN window keydown listener (Escape, live
// while Selecting) MUST honour the SAME focus guard the global dispatcher does (教訓 5.13
// single predicate). The timeline year field / sidebar inputs are live even while merge
// targets are being picked; an Escape with a text input focused must edit the TEXT
// natively, NOT cancel the merge. A non-editable focus still cancels as before.
describe('MergeToolController — バグハント第11波 (#6): focus guard on the Escape listener', () => {
  function focusedInput(type = 'text'): HTMLInputElement {
    const input = document.createElement('input');
    input.type = type;
    document.body.appendChild(input);
    input.focus();
    return input;
  }

  it('Escape with a text input focused does NOT cancel the merge and does NOT preventDefault', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1); // one target → Selecting
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    const input = focusedInput('text');
    const ev = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    // The merge session is still up with its target (not cancelled).
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
    h.unmount();
  });

  // 増分 5 の手直し B1: Escape は道具を終了せず、**対象を全部外す** ―― 結合ツールは対象の
  // 集合そのものが下書きなので、戻る段階は 1 段しか無い（設計書 §D.4）。
  it('Escape from a NON-editable focus still clears the merge targets (no regression)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    act(() => fireEvent.keyDown(button, { key: 'Escape' }));
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
    button.remove();
    h.unmount();
  });

  // 1 段目を降りたあとの Escape は、**道具が何もせず大域の階段へ譲る**。
  it('対象が 0 件の Escape は preventDefault せず、大域の階段へ譲る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
    h.unmount();
  });
});

// --- 和が一直線上の頂点を消して長い辺になる結合 (N-51 / 技術方針 §6.8 / B265) ----

describe('MergeToolController — 和が消した頂点を挿し直し、横長の面どうしも結合できる (B265)', () => {
  it('横長の面どうしの結合は断られずに確定し、地物が 1 つになる', () => {
    const h = mountMerge(twoWideLeaves(), wideFeatureAtPoint);
    activateMerge(h.store);
    expect(effectiveCount(h.store)).toBe(2);

    clickInput(-50, 1); // leaf-a
    clickInput(50, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');

    fireEvent.click(screen.getByTestId('merge-confirm'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    // 論理和は上下の辺の途中の頂点を消すが、元の頂点を挿し直すので「1 本で 340 度」の辺は残らない。
    expect(effectiveCount(h.store)).toBe(1);
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    h.unmount();
  });
});

// --- オプションバーの対象欄 (設計書 §C.4) ------------------------------------
//
// 実機の欠陥（増分 4）: 「結ぶ」を構えると、地物を選んでもオプションバーの対象欄が
// 「（未選択）」のままだった。この道具は自前の選択（`targetIds`）を持ち、セッションの
// `activeFeature` を書かないので、帯を持っている `ToolOptionBar` からは見えない。だから
// **この道具が自分で対象欄へ押し込む**。結合は **複数** を相手にするので、何件選んだのかが
// 読める文にする（1 件なら名前だけ、2 件以上なら「◯◯ ほか N 件」）。

/** 横に並んだ 3 つの面 ([0,2] / [2,4] / [4,6]、緯度は [0,2])。件数の文を見るための材料。 */
function threeAdjacentLeaves(): DomainRoot {
  const parts = [
    rectLeaf('leaf-a', 'va', 0, 2),
    rectLeaf('leaf-b', 'vb', 2, 2),
    rectLeaf('leaf-c', 'vc', 4, 2),
  ];
  let project = emptyProject();
  for (const part of parts) {
    project = applyAddProposal(project, {
      featureId: part.feature.id,
      anchorTime: ANCHOR,
      snapshot: { feature: part.feature, vertices: part.vertices, sharedCandidateIds: new Map() },
    });
  }
  return project;
}

/** 3 つ並んだ面の当たり判定。 */
const threeFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
  if (p.lon > 4 && p.lon <= 6) return asFeatureId('leaf-c');
  return null;
};

describe('MergeToolController — オプションバーの対象欄（設計書 §C.4）', () => {
  it('何も掴む前でも、選んだままの地物がその年に存在しなければ「存在しません」と言う（B158）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    act(() => h.store.getState().setActiveFeature(asFeatureId('gone')));
    expect(h.optionBar.get().target.name).toBe('消えた面（この年には存在しません）');
  });

  it('1 件だけ選んだときは、その地物の名前と種類だけが出る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    // 構えただけでは何も選んでいない（器が「（未選択）」を出す）。
    expect(h.optionBar.get().target.name).toBeNull();

    clickInput(1, 1); // leaf-a
    // 段階表示は「手順 1/2」（増分 5 の手直し B3 / 設計書 §C.4）。「2 件中 1 件」と
    // 誤読されないよう「手順」の 2 文字を含む。
    expect(h.optionBar.get().target).toEqual({
      stage: MERGE_STRINGS.stage(1),
      name: 'leaf-a（末端地物）',
    });
    h.unmount();
  });

  it('2 件以上選ぶと、何件選んだかが分かる文になる', () => {
    const h = mountMerge(threeAdjacentLeaves(), threeFeatureAtPoint);
    activateMerge(h.store);

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');

    clickInput(5, 1); // leaf-c
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 2 件');

    // 外すと件数も戻る（「ほか 0 件」にはしない）。
    clickInput(5, 1); // leaf-c を外す
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');
    h.unmount();
  });

  it('「選択を外す」で対象欄が空へ戻る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    clickInput(3, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');

    fireEvent.click(screen.getByTestId('merge-clear'));
    expect(h.optionBar.get().target.name).toBeNull();
    h.unmount();
  });

  it('道具を降りると対象欄が空へ戻る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    act(() => {
      h.store.getState().setActiveTool(null);
    });
    expect(h.optionBar.get().target.name).toBeNull();
    h.unmount();
  });

  it('Escape で対象を外しても対象欄が空へ戻る（道具は持ったまま）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    act(() => fireEvent.keyDown(window, { key: 'Escape' }));
    expect(h.optionBar.get().target.name).toBeNull();
    // 帯はまだこの道具のものなので、段階表示は残る（「手順 1/2」へ戻る）。
    expect(h.optionBar.get().target.stage).toBe(MERGE_STRINGS.stage(1));
    h.unmount();
  });

  it('部品ごと外れても対象欄が空へ戻る（教訓 5.2 全経路で破棄）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    h.unmount();
    expect(h.optionBar.get().target.name).toBeNull();
  });

  it('帯を奪わない（`claim` しない）― 持ち主は ToolOptionBar のまま', () => {
    // 押し込みの API は呼び出し元を確認しない規約（`option-bar.ts` の claim 注記 3）。ここで
    // `claim` するとバーが空になり、`ToolOptionBar` が入れたツール名まで消える。
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.hasOwner()).toBe(false);
    h.unmount();
  });
});
