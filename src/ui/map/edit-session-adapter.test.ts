// U40↔U24 integration — 受け入れ基準9 / 教訓5.7「ロジックがあっても UI から呼ばれず
// 機能しない状態を作らない」.
//
// This fixes the contract the review flagged as missing: a real edit-mode pointer
// gesture, routed by the PointerDispatcher through the EditSessionPort adapter,
// MUST actually run U24's completion trigger (confirmRelease → U13). We assert the
// U13 pipeline ran (time check + spatial detect + one command) — i.e. the confirm
// is reached from the UI, not only from the domain.

import { describe, expect, it } from 'vitest';

import { PointerDispatcher, type NormalizedPointer } from './PointerDispatcher';
import { POINTER_BUTTON, type PointerButton } from './dispatch';
import {
  createEditSessionPort,
  type EditSessionAdapterDeps,
  type SlideSnapNeighbours,
} from './edit-session-adapter';
import { touchedBoundaries, withSlideHighlightLayer } from './slide-highlight';
import { NO_MODIFIERS, type PointerModifiers, type SelectionPort } from './ports';
import {
  edgeHit,
  featureBodyHit,
  vertexHit,
  type HitResult,
} from '../../domain/selection';
import { EDIT_TOOL, type DragSession } from '../../domain/editing';
import { buildSnapshot, type FeatureSnapshot, type ReleaseOutcome } from '../../domain/editing';
import { PROCESS_STATUS, type ConsistencyPorts, type ProcessResult } from '../../domain/consistency';
import { defineCommandKind, createCommandResult, type Command } from '../../domain/command';
import { timePointYear } from '../../domain/time/time-point';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { createLineFeature } from '../../domain/feature';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import type { WorldCoordinate } from '../../domain/coordinate';
import { EDIT_MODE } from '../state/session';
import type { Camera, ScreenPoint, Viewport } from '../../render';

const VIEWPORT: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

// --- recording U13 ports (the proof the confirm pipeline ran) ---------------

interface FakeState {
  readonly applied: number;
}

const KIND = defineCommandKind('test/u40-u24');

function fakeCommand(): Command<FakeState> {
  const result = createCommandResult({});
  const outcome = (state: FakeState) => ({ state, result });
  return { kind: KIND, label: 'test', execute: outcome, undo: outcome, redo: outcome };
}

interface PortLog {
  applyProposal: number;
  checkTime: number;
  detectSpatial: number;
  makeCommand: number;
}

function recordingPorts(log: PortLog): ConsistencyPorts<FakeState, FeatureSnapshot> {
  return {
    applyProposal: (current) => {
      log.applyProposal += 1;
      return { applied: current.applied + 1 };
    },
    checkTime: () => {
      log.checkTime += 1;
      return { ok: true };
    },
    checkConstraints: () => [],
    detectSpatial: () => {
      log.detectSpatial += 1;
      return [];
    },
    applyResolution: (state) => state,
    makeCommand: () => {
      log.makeCommand += 1;
      return fakeCommand();
    },
  };
}

// --- fakes for the other dispatcher ports -----------------------------------

class FakeCamera {
  camera: Camera = { centerLon: 0, centerLat: 0, zoom: 4 };
  read() {
    return { camera: this.camera, viewport: VIEWPORT };
  }
  write() {
    /* unused here */
  }
}

class FakeSelection implements SelectionPort {
  events: string[] = [];
  start(hit: HitResult) {
    this.events.push(`start:${hit.kind}`);
  }
  move() {
    this.events.push('move');
  }
  end(_point: ScreenPoint, wasDrag: boolean) {
    this.events.push(`end:${wasDrag ? 'drag' : 'click'}`);
  }
  cancel() {
    this.events.push('cancel');
  }
}

const FEATURE = createLineFeature(
  asFeatureId('L'),
  createBasicAttributes('t', 0, 100),
  createColorInfo(true, '#1', '#2', '#3'),
  [asVertexId('v0'), asVertexId('v1')],
);

// screen px → world: a trivial 1:1 mapping is enough; we only need a real move.
const screenToWorld = (p: ScreenPoint): WorldCoordinate => ({ lon: p.x, lat: p.y });

/** 確定の手続きの呼び方（`ports` / `runProcess`）以外の deps の上書き。 */
type ExtraDeps = Partial<Omit<EditSessionAdapterDeps<FakeState>, 'ports' | 'runProcess'>>;

function setup(hit: HitResult, extra: ExtraDeps = {}) {
  const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
  const outcomes: ReleaseOutcome<FakeState>[] = [];
  const editSession = createEditSessionPort<FakeState>({
    screenToWorld,
    anchorTime: () => timePointYear(0),
    currentState: () => ({ applied: 0 }),
    ports: recordingPorts(log),
    buildSnapshot: () => buildSnapshot({ feature: FEATURE, vertices: [] }),
    onReleased: (o) => outcomes.push(o),
    ...extra,
  });
  const selection = new FakeSelection();
  const dispatcher = new PointerDispatcher({
    getMode: () => EDIT_MODE.Edit,
    camera: new FakeCamera(),
    hitTester: { hitTest: () => hit },
    selection,
    editSession,
    add: { press: () => {} },
    contextMenu: { request: () => {} },
  });
  return { dispatcher, log, outcomes, selection };
}

function ptr(
  pointerId: number,
  x: number,
  y: number,
  button: PointerButton = POINTER_BUTTON.Left,
  modifiers: PointerModifiers = NO_MODIFIERS,
): NormalizedPointer {
  return { pointerId, x, y, button, modifiers };
}

describe('edit-mode vertex drag drives U24 confirmRelease from the UI (受け入れ基準9 / 教訓5.7)', () => {
  it('press→move→release on a VERTEX hit actually runs the U13 confirm pipeline', () => {
    const { dispatcher, log, outcomes } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')));
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40)); // a real move (crosses threshold)
    dispatcher.pointerUp(ptr(1, 40, 40));

    // THE proof: the completion trigger ran the U13 fixed-order pipeline.
    expect(log.applyProposal).toBe(1);
    expect(log.checkTime).toBe(1);
    expect(log.detectSpatial).toBe(1);
    expect(log.makeCommand).toBe(1);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.kind).toBe('processed');
    if (outcomes[0]!.kind === 'processed') {
      expect(outcomes[0]!.result.status).toBe(PROCESS_STATUS.Committed);
    }
    expect(dispatcher.activeCount).toBe(0); // transient cleared (教訓5.2 / 5.8).
  });

  it('a zero-move CLICK on a vertex is discarded WITHOUT confirming (no ghost edit/undo)', () => {
    const { dispatcher, log, outcomes } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')));
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 10, 10)); // same position → click (wasDrag=false)

    // The wasDrag guard drops the session: no confirm, no onReleased, no ghost undo.
    expect(outcomes).toHaveLength(0);
    expect(log).toEqual({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });
    expect(dispatcher.activeCount).toBe(0);
  });

  // 受け入れ基準9 / 教訓5.24 / 5.30 — the BLOCKER regression: a 1–3px sub-threshold
  // press jitters below DRAG_THRESHOLD_PX (4), so the dispatcher / U22 treat it as a
  // CLICK. After quantization that 1–3px maps to a NON-zero world delta, so the old
  // isNoOp()/confirmRelease() world-equality guard would have committed a ghost edit
  // and pushed an undo. Honouring wasDrag in release makes U24 agree with the single
  // threshold: a sub-threshold press is a click → NO confirm, NO U13, NO undo.
  it.each([1, 2, 3])(
    'a %dpx sub-threshold press on a vertex is a click — no U13 run, no ghost undo',
    (jitter) => {
      const { dispatcher, log, outcomes } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')));
      dispatcher.pointerDown(ptr(1, 10, 10));
      // A real move sample BELOW the 4px threshold (sqrt(jitter^2) < 4): the dispatcher
      // never flips dragged=true, so release carries wasDrag=false.
      dispatcher.pointerMove(ptr(1, 10 + jitter, 10));
      dispatcher.pointerUp(ptr(1, 10 + jitter, 10));

      // No confirm pipeline ran and no outcome was delivered — a click commits nothing,
      // even though the quantized world delta of `jitter`px is non-zero.
      expect(log).toEqual({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });
      expect(outcomes).toHaveLength(0);
      expect(dispatcher.activeCount).toBe(0);
    },
  );

  it('a FEATURE-BODY hit is plain U22 selection — no edit session, no confirm', () => {
    const { dispatcher, log, outcomes } = setup(featureBodyHit(asFeatureId('L')));
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
  });

  it('mode change mid-drag discards the edit-session transient without confirming (教訓5.2)', () => {
    const { dispatcher, log, outcomes } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')));
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.onModeChange(); // abort — no confirm should run.
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
    expect(dispatcher.activeCount).toBe(0);
    // A later release for the now-untracked pointer is a no-op (no double confirm).
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(outcomes).toHaveLength(0);
  });

  // 増分 8A の手直し（設計書 §E.1 V9「ドラッグ中は Escape で元の位置へ」/ 設計適合 2-5）: Escape
  // が呼ぶ処理。取り消したあとに届く解放では何も確定しない。
  it('cancelSelectEdit: ドラッグ中に取り消すと何も確定せず、そのあとの解放も確定しない', () => {
    const previews: (DragSession | null)[] = [];
    const { dispatcher, log, outcomes, selection } = setup(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
      { onPreview: (s) => previews.push(s) },
    );
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    expect(previews.at(-1)).not.toBeNull(); // 動かしている最中は下書きがある
    expect(dispatcher.cancelSelectEdit()).toBe(true);
    expect(previews.at(-1)).toBeNull(); // 下書きは捨てた ＝ 元の位置で描き直す
    expect(selection.events).toContain('cancel');
    expect(dispatcher.activeCount).toBe(0);
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(outcomes).toHaveLength(0);
    expect(log).toEqual({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });
  });

  it('cancelSelectEdit: 取り消すものが無ければ false（Escape を食べない）・パンは触らない', () => {
    const { dispatcher } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')));
    expect(dispatcher.cancelSelectEdit()).toBe(false);
    dispatcher.pointerDown(ptr(2, 10, 10, POINTER_BUTTON.Middle)); // 中ボタンはパン
    expect(dispatcher.isPanning).toBe(true);
    expect(dispatcher.cancelSelectEdit()).toBe(false);
    expect(dispatcher.isPanning).toBe(true);
  });
});

// B98 / 教訓 5.101 — 本番は束ねの `.ports`（検出が空）ではなく、提案に結び直して実行する
// `runProcess` を渡す。解放のたびに組み上がった提案がそこへ渡され、結果が onReleased に返る。
describe('runProcess: 確定は束ねの startProcess へ流れる（教訓 5.101）', () => {
  function setupWithRunProcess(hit: HitResult, extra: { featureMoveAllowed?: () => boolean } = {}) {
    const proposals: { featureId: string; year: number }[] = [];
    const outcomes: ReleaseOutcome<FakeState>[] = [];
    const editSession = createEditSessionPort<FakeState>({
      screenToWorld,
      anchorTime: () => timePointYear(1200),
      currentState: () => ({ applied: 0 }),
      runProcess: (proposal) => {
        proposals.push({ featureId: proposal.featureId, year: proposal.anchorTime.year });
        return {
          status: PROCESS_STATUS.ConflictsPending,
          trialState: { applied: 1 },
          conflicts: [],
          unresolvedConflictIds: [],
        };
      },
      buildSnapshot: () => buildSnapshot({ feature: FEATURE, vertices: [] }),
      onReleased: (o) => outcomes.push(o),
      ...extra,
    });
    const dispatcher = new PointerDispatcher({
      getMode: () => EDIT_MODE.Edit,
      camera: new FakeCamera(),
      hitTester: { hitTest: () => hit },
      selection: new FakeSelection(),
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });
    return { dispatcher, proposals, outcomes };
  }

  it('頂点のドラッグ: 提案（地物・錨の年）が runProcess へ届き、その結果が onReleased に出る', () => {
    const { dispatcher, proposals, outcomes } = setupWithRunProcess(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
    );
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(proposals).toEqual([{ featureId: 'L', year: 1200 }]);
    expect(outcomes).toHaveLength(1);
    const outcome = outcomes[0]!;
    expect(outcome.kind).toBe('processed');
    if (outcome.kind === 'processed') {
      expect(outcome.result.status).toBe(PROCESS_STATUS.ConflictsPending);
      expect(outcome.proposal.featureId).toBe('L');
    }
  });

  it('面の移動も同じ 1 本を通る', () => {
    const { dispatcher, proposals } = setupWithRunProcess(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => true,
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(proposals).toHaveLength(1);
  });

  it('クリックは runProcess を呼ばない（幽霊の編集を作らない）', () => {
    const { dispatcher, proposals, outcomes } = setupWithRunProcess(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
    );
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 10, 10));
    expect(proposals).toEqual([]);
    expect(outcomes).toEqual([]);
  });
});

// 受け入れ基準2 / FR-88 — a whole-feature MOVE from a feature-body hit also reaches
// confirmRelease from the UI (the second tool the hit contract can express).
describe('edit-mode feature-body drag drives a whole-feature move (受け入れ基準2 / FR-88)', () => {
  it('press→move→release on the ACTIVE feature body runs the U13 confirm pipeline', () => {
    const { dispatcher, log, outcomes } = setup(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => true, // host: this body belongs to the active feature.
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40)); // a real move (crosses threshold)
    dispatcher.pointerUp(ptr(1, 40, 40));

    expect(log.applyProposal).toBe(1);
    expect(log.makeCommand).toBe(1);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.kind).toBe('processed');
    expect(dispatcher.activeCount).toBe(0);
  });

  it('a body hit that is NOT feature-move-allowed stays plain U22 selection (no confirm)', () => {
    const { dispatcher, log, outcomes } = setup(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => false,
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
  });

  it('a sub-threshold click on the active feature body commits nothing (wasDrag guard)', () => {
    const { dispatcher, log, outcomes } = setup(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => true,
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 12, 10)); // 2px < threshold → click
    dispatcher.pointerUp(ptr(1, 12, 10));
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
  });
});

// HB3-4 — the live-drag PREVIEW notification. The adapter must hand the host the live
// session on begin + every move (so the geometry follows the cursor) and clear it (null)
// on release / cancel — otherwise the committed feature draws at the press position for
// the whole drag and JUMPS on release (診断 HB3-4 / 教訓 5.7).
describe('edit-session onPreview tracks the live drag and clears on teardown (HB3-4)', () => {
  function previewSetup(
    hit: HitResult,
    extra: Partial<EditSessionAdapterDeps<FakeState>> = {},
  ) {
    const previews: (null | { featureId: string; lon: number; lat: number })[] = [];
    const base = setup(hit, {
      onPreview: (session) =>
        previews.push(
          session === null
            ? null
            : {
                featureId: session.target.featureId as unknown as string,
                lon: session.preview.lon,
                lat: session.preview.lat,
              },
        ),
      ...extra,
    });
    return { ...base, previews };
  }

  it('a vertex drag previews each move at the cursor, then clears to null on release', () => {
    const { dispatcher, previews } = previewSetup(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
    );
    dispatcher.pointerDown(ptr(1, 10, 10)); // begin → preview at the press point
    dispatcher.pointerMove(ptr(1, 25, 30)); // move → preview follows
    dispatcher.pointerMove(ptr(1, 40, 45)); // move → preview follows
    dispatcher.pointerUp(ptr(1, 40, 45)); // release → preview cleared (null)

    // begin + 2 moves + 1 release notification = 4.
    expect(previews).toHaveLength(4);
    expect(previews[0]).toEqual({ featureId: 'L', lon: 10, lat: 10 });
    expect(previews[1]).toEqual({ featureId: 'L', lon: 25, lat: 30 });
    expect(previews[2]).toEqual({ featureId: 'L', lon: 40, lat: 45 });
    expect(previews[3]).toBeNull(); // release clears the transient (no jump).
  });

  it('a zero-move click previews the press then clears (null) — no lingering preview', () => {
    const { dispatcher, previews } = previewSetup(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
    );
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 10, 10)); // click (wasDrag=false)
    expect(previews).toHaveLength(2);
    expect(previews[0]).toEqual({ featureId: 'L', lon: 10, lat: 10 });
    expect(previews[1]).toBeNull();
  });

  it('a mode change mid-drag clears the preview (null) via cancel (教訓5.2)', () => {
    const { dispatcher, previews } = previewSetup(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
    );
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.onModeChange(); // abort → cancel → preview cleared
    expect(previews[previews.length - 1]).toBeNull();
  });

  it('a selection-only body press (move not allowed) never previews', () => {
    const { dispatcher, previews } = previewSetup(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => false,
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(previews).toHaveLength(0); // begin returned false → no session, no preview.
  });
});

// 受け入れ基準6 / 12 — the slide / snap LIGHT PATH is driven from update(), not only
// from the pure unit tests: a live drag constrains the preview against near edges
// (constrainSlide) and carries a screen-proximity snap candidate (decideSnap) into
// the session, so a surviving snap can become a share pair at confirm.
describe('edit-mode drag runs the slide/snap light path through update() (受け入れ基準6 / 12)', () => {
  function neighboursSetup(neighbours: SlideSnapNeighbours) {
    const captured: { snap: ReturnType<typeof Object> | null } = { snap: null };
    const { dispatcher, log, outcomes } = setup(
      vertexHit(asFeatureId('L'), asVertexId('v0')),
      {
        worldToScreen: (w) => ({ x: w.lon, y: w.lat }),
        snapDistancePx: () => 50,
        neighboursAt: () => neighbours,
        // Capture the live session snap at confirm time via buildSnapshot.
        buildSnapshot: (session) => {
          captured.snap = session.snap;
          return buildSnapshot({ feature: FEATURE, vertices: [] });
        },
      },
    );
    return { dispatcher, log, outcomes, captured };
  }

  it('a near vertex within the snap distance becomes the live snap carried to confirm', () => {
    const target = asVertexId('shared');
    const { dispatcher, captured, outcomes } = neighboursSetup({
      edges: [],
      candidates: [],
      // The release point is (41,41) in world (1:1 screenToWorld); place a candidate
      // a few px away so it is within the 50px snap distance.
      snapCandidates: [{ vertexId: target, position: { lon: 43, lat: 43 } }],
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 41, 41)); // real drag, near the candidate
    dispatcher.pointerUp(ptr(1, 41, 41));

    expect(outcomes).toHaveLength(1); // a real drag → confirm ran.
    // The snap candidate computed in update() survived into the confirmed session.
    expect(captured.snap).not.toBeNull();
    expect((captured.snap as { vertexId: unknown }).vertexId).toBe(target);
  });

  it('B102: 吸着している間の下書きは吸着先に乗り、離れれば手元へ戻る（単一の頂点）', () => {
    const target = asVertexId('shared');
    const previews: (DragSession | null)[] = [];
    const { dispatcher } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      worldToScreen: (w) => ({ x: w.lon, y: w.lat }),
      snapDistancePx: () => 5,
      neighboursAt: () => ({
        edges: [],
        candidates: [],
        snapCandidates: [{ vertexId: target, position: { lon: 43, lat: 43 } }],
      }),
      onPreview: (s) => previews.push(s),
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 41, 41)); // 吸着先まで 2.8px
    expect(previews.at(-1)?.preview).toEqual({ lon: 43, lat: 43 });
    expect(previews.at(-1)?.snap?.vertexId).toBe(target);
    dispatcher.pointerMove(ptr(1, 30, 30)); // 半径の外へ出た
    expect(previews.at(-1)?.preview).toEqual({ lon: 30, lat: 30 });
    expect(previews.at(-1)?.snap).toBeNull();
    dispatcher.pointerUp(ptr(1, 30, 30));
  });

  it('B102: 確定する下書きは離す前に見えていた位置と同じ（辺から足す頂点も）', () => {
    const target = asVertexId('shared');
    const previews: (DragSession | null)[] = [];
    const confirmed: DragSession[] = [];
    let minted = 0;
    const { dispatcher } = setup(edgeHit(asFeatureId('L'), asVertexId('v0'), asVertexId('v1')), {
      worldToScreen: (w) => ({ x: w.lon, y: w.lat }),
      snapDistancePx: () => 5,
      nextVertexId: () => asVertexId(`new-${(minted += 1)}`),
      neighboursAt: () => ({
        edges: [],
        candidates: [],
        snapCandidates: [{ vertexId: target, position: { lon: 43, lat: 43 } }],
      }),
      onPreview: (s) => previews.push(s),
      buildSnapshot: (session) => {
        confirmed.push(session);
        return buildSnapshot({ feature: FEATURE, vertices: [] });
      },
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 41, 41));
    const shownBeforeRelease = previews.at(-1)?.preview;
    dispatcher.pointerUp(ptr(1, 41, 41));
    expect(shownBeforeRelease).toEqual({ lon: 43, lat: 43 });
    expect(confirmed[0]?.preview).toEqual(shownBeforeRelease);
    expect(confirmed[0]?.snap?.vertexId).toBe(target);
  });

  it('FR-28: 止められている境界の辺を、触れている間だけ強調表示の線にする', () => {
    const wall = { featureId: 'T', edgeKey: 'r:0', a: { lon: 20, lat: 0 }, b: { lon: 20, lat: 60 } };
    const top = { featureId: 'T', edgeKey: 'r:1', a: { lon: 20, lat: 60 }, b: { lon: 40, lat: 60 } };
    const right = { featureId: 'T', edgeKey: 'r:2', a: { lon: 40, lat: 60 }, b: { lon: 40, lat: 0 } };
    const bottom = { featureId: 'T', edgeKey: 'r:3', a: { lon: 40, lat: 0 }, b: { lon: 20, lat: 0 } };
    const edges = [wall, top, right, bottom];
    let live: DragSession | null = null;
    const { dispatcher } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      worldToScreen: (w) => ({ x: w.lon, y: w.lat }),
      snapDistancePx: () => 0,
      neighboursAt: () => ({
        edges,
        candidates: [{ featureId: 'T', polygon: [edges.map((e) => e.a)] }],
        snapCandidates: [],
      }),
      onPreview: (s) => { live = s; },
    });
    const camera = { centerLon: 0, centerLat: 0, zoom: 1 };
    const drawn = (): readonly unknown[] =>
      withSlideHighlightLayer(() => live, () => [])({ camera, viewport: { widthCss: 100, heightCss: 100, devicePixelRatio: 1 } });

    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 15, 20)); // まだ当たらない
    expect(drawn()).toEqual([]);
    dispatcher.pointerMove(ptr(1, 30, 30)); // 面情報 T の内部へ入ろうとした
    expect(live!.preview.lon).toBeCloseTo(20, 6);
    expect(drawn()).toEqual([expect.objectContaining({ kind: 'line', points: [wall.a, wall.b] })]);
    dispatcher.pointerMove(ptr(1, 12, 30)); // 離れた
    expect(drawn()).toEqual([]);
    dispatcher.pointerMove(ptr(1, 30, 30));
    dispatcher.pointerUp(ptr(1, 30, 30)); // 確定した後に残さない
    expect(drawn()).toEqual([]);
  });

  it('FR-28: 途中で触れて離れた辺は強調せず、一緒に動く頂点が触れている辺は強調する', () => {
    const edge = (key: string, lon: number) =>
      ({ featureId: 'T', edgeKey: key, a: { lon, lat: 0 }, b: { lon, lat: 60 } });
    const passed = edge('passed', 20);
    const touchedByCompanion = edge('companion', 35);
    // 主頂点は (30,30)、一緒に動く頂点は隣の周の (395,10)。同じ辺が 2 回来ても 1 回だけ返す。
    expect(touchedBoundaries(
      [passed, touchedByCompanion, touchedByCompanion],
      [{ lon: 30, lat: 30 }, { lon: 395, lat: 10 }],
    )).toEqual([touchedByCompanion]);
  });

  it('no near candidate leaves the session snap null (no spurious share)', () => {
    const { dispatcher, captured, outcomes } = neighboursSetup({
      edges: [],
      candidates: [],
      snapCandidates: [], // nothing near this frame
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 41, 41));
    dispatcher.pointerUp(ptr(1, 41, 41));
    expect(outcomes).toHaveLength(1);
    expect(captured.snap).toBeNull();
  });
});

// FR-87 — an active-feature EDGE-handle hit begins an EDIT_TOOL.EdgeAdd drag: the adapter
// reserves a new vertex id (injected minter, the SAME series add / knife use) and drives
// the SAME confirmRelease pipeline vertex-move / feature-move reach from the UI.
describe('edit-mode edge-handle drag drives an EdgeAdd session (FR-87)', () => {
  const EDGE = edgeHit(asFeatureId('L'), asVertexId('v0'), asVertexId('v1'));

  function edgeSetup(extra: Partial<EditSessionAdapterDeps<FakeState>> = {}) {
    let minted = 0;
    const sessions: DragSession[] = [];
    const base = setup(EDGE, {
      nextVertexId: () => asVertexId(`new-${(minted += 1)}`),
      // Capture the confirming session so we can inspect the EdgeAdd target.
      buildSnapshot: (session) => {
        sessions.push(session);
        return buildSnapshot({ feature: FEATURE, vertices: [] });
      },
      ...extra,
    });
    return { ...base, sessions, mintedCount: () => minted };
  }

  it('press→move→release on an edge hit runs the U13 confirm with an EdgeAdd target', () => {
    const { dispatcher, log, outcomes, sessions, mintedCount } = edgeSetup();
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40)); // a real move (crosses threshold)
    dispatcher.pointerUp(ptr(1, 40, 40));

    // The completion trigger ran the U13 fixed-order pipeline for the edge-add.
    expect(log.applyProposal).toBe(1);
    expect(log.makeCommand).toBe(1);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.kind).toBe('processed');
    // Exactly one id reserved (at press), carried as the EdgeAdd target's newVertexId,
    // AND as the session's dragged vertex (so it can snap / share like a vertex-move).
    expect(mintedCount()).toBe(1);
    const session = sessions[0]!;
    expect(session.target.tool).toBe(EDIT_TOOL.EdgeAdd);
    if (session.target.tool === EDIT_TOOL.EdgeAdd) {
      expect(session.target.featureId).toBe(asFeatureId('L'));
      expect(session.target.startVertexId).toBe(asVertexId('v0'));
      expect(session.target.endVertexId).toBe(asVertexId('v1'));
      expect(session.target.newVertexId).toBe(asVertexId('new-1'));
    }
    expect(session.draggedVertexId).toBe(asVertexId('new-1'));
    expect(dispatcher.activeCount).toBe(0);
  });

  // B174: 何も変わらなかった（押した位置へ戻して離した）ときは結果に地物が無いので、どの地物の辺を
  // 引いたかは、確定処理に渡した状態から確認する。線の辺なら「隣の地物の中へは引けない」の
  // 処理はしない。
  it('B174: 押した位置へ戻して離すと、確定に渡した局面（辺の持ち主の地物）が結果と一緒に届く', () => {
    const received: { outcome: ReleaseOutcome<FakeState>; session: DragSession }[] = [];
    const { dispatcher, log } = edgeSetup({
      onReleased: (outcome, _tool, session) => received.push({ outcome, session }),
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40)); // しきい値を越えて引く
    dispatcher.pointerUp(ptr(1, 10, 10)); // 押した位置へ戻して離す
    expect(log.applyProposal).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]!.outcome.kind).toBe('no-op');
    expect(received[0]!.session.target.tool).toBe(EDIT_TOOL.EdgeAdd);
    expect(received[0]!.session.target.featureId).toBe(asFeatureId('L'));
  });

  it('an edge hit with NO minter injected stays plain selection (no half edit, no confirm)', () => {
    // Omit nextVertexId: begin must return false and no session / confirm is owed.
    const { dispatcher, log, outcomes } = setup(EDGE);
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerMove(ptr(1, 40, 40));
    dispatcher.pointerUp(ptr(1, 40, 40));
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
    expect(dispatcher.activeCount).toBe(0);
  });

  // 増分 8A（N-06）: 辺の中点の印は **クリック**でも頂点が増える。
  it('増分 8A: 中点の印をクリックすると、辺のちょうど中点に頂点を足して 1 回だけ確定する', () => {
    const MID: WorldCoordinate = { lon: 55, lat: 66 };
    const { dispatcher, log, outcomes, sessions } = edgeSetup({ edgeClickPoint: () => MID });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 11, 10)); // しきい値の内側＝クリック
    expect(log.makeCommand).toBe(1);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.kind).toBe('processed');
    // 足す座標は押した点ではなく、渡された中点。
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.preview).toEqual(MID);
    expect(dispatcher.activeCount).toBe(0);
  });

  it('増分 8A: 中点が引けない（辺がもう無い）クリックは何もしない', () => {
    const { dispatcher, log, outcomes } = edgeSetup({ edgeClickPoint: () => undefined });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 10, 10));
    expect(outcomes).toHaveLength(0);
    expect(log.applyProposal).toBe(0);
  });

  it('増分 8A: 頂点のクリックは中点の口があっても編集にならない（従来どおり）', () => {
    let asked = 0;
    const { dispatcher, outcomes } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      edgeClickPoint: () => {
        asked += 1;
        return { lon: 0, lat: 0 };
      },
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    dispatcher.pointerUp(ptr(1, 10, 10));
    expect(outcomes).toHaveLength(0);
    expect(asked).toBe(0);
  });
});

// B138 — 1 つの編集処理が頂点の移動・面の移動・辺からの頂点の追加を確定する。操作名（確定と取り消しの
// 表示文）はバインディングを作るときに決まるので、本番ではツールごとにバインディングを選ぶ
// （`startProcessFor`）。以前は 1 つのバインディングで操作名を渡しておらず、どれも「素性の変更」と
// 表示していた。
describe('startProcessFor: 確定の束ねを道具ごとに選ぶ（B138）', () => {
  function setupByTool(hit: HitResult, extra: ExtraDeps = {}) {
    const asked: string[] = [];
    const released: string[] = [];
    let minted = 0;
    const editSession = createEditSessionPort<FakeState>({
      screenToWorld,
      anchorTime: () => timePointYear(1200),
      currentState: () => ({ applied: 0 }),
      startProcessFor: (tool) => (proposal, onFinished) => {
        asked.push(`${tool}:${proposal.featureId}`);
        onFinished({ status: PROCESS_STATUS.ConflictsPending, trialState: { applied: 1 }, conflicts: [], unresolvedConflictIds: [] });
      },
      buildSnapshot: () => buildSnapshot({ feature: FEATURE, vertices: [] }),
      onReleased: (_o, tool) => released.push(tool),
      nextVertexId: () => asVertexId(`new-${(minted += 1)}`),
      ...extra,
    });
    const dispatcher = new PointerDispatcher({
      getMode: () => EDIT_MODE.Edit,
      camera: new FakeCamera(),
      hitTester: { hitTest: () => hit },
      selection: new FakeSelection(),
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });
    const drag = (): void => {
      dispatcher.pointerDown(ptr(1, 10, 10));
      dispatcher.pointerMove(ptr(1, 40, 40));
      dispatcher.pointerUp(ptr(1, 40, 40));
    };
    return { dispatcher, asked, released, drag };
  }

  it('頂点を引いたら頂点の移動の束ね', () => {
    const { asked, released, drag } = setupByTool(vertexHit(asFeatureId('L'), asVertexId('v0')));
    drag();
    expect(asked).toEqual([`${EDIT_TOOL.VertexMove}:L`]);
    expect(released).toEqual([EDIT_TOOL.VertexMove]);
  });

  it('面を丸ごと引いたら地物の移動の束ね', () => {
    const { asked, released, drag } = setupByTool(featureBodyHit(asFeatureId('L')), {
      featureMoveAllowed: () => true,
    });
    drag();
    expect(asked).toEqual([`${EDIT_TOOL.FeatureMove}:L`]);
    expect(released).toEqual([EDIT_TOOL.FeatureMove]);
  });

  it('辺を引いても、辺の中点の印を押しても、頂点の追加の束ね', () => {
    const edge = edgeHit(asFeatureId('L'), asVertexId('v0'), asVertexId('v1'));
    const dragged = setupByTool(edge);
    dragged.drag();
    expect(dragged.asked).toEqual([`${EDIT_TOOL.EdgeAdd}:L`]);
    const clicked = setupByTool(edge, { edgeClickPoint: () => ({ lon: 5, lat: 5 }) });
    clicked.dispatcher.pointerDown(ptr(1, 10, 10));
    clicked.dispatcher.pointerUp(ptr(1, 10, 10));
    expect(clicked.asked).toEqual([`${EDIT_TOOL.EdgeAdd}:L`]);
    expect(clicked.released).toEqual([EDIT_TOOL.EdgeAdd]);
  });
});

describe('B421: 共有解除の抑えの引きの始まりと終わり', () => {
  function setupSuppression() {
    const events: string[] = [];
    const { dispatcher } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      snapSuppressionDrag: {
        begin: () => events.push('begin'),
        settle: (committed) => events.push(`settle:${committed}`),
      },
    });
    return { dispatcher, events };
  }

  it('確定した引きでは解けた抑えをそのままにし、取り消しとクリックでは戻す', () => {
    const committed = setupSuppression();
    committed.dispatcher.pointerDown(ptr(1, 10, 10));
    committed.dispatcher.pointerMove(ptr(1, 40, 40));
    committed.dispatcher.pointerUp(ptr(1, 40, 40));
    expect(committed.events).toEqual(['begin', 'settle:true']);

    const cancelled = setupSuppression();
    cancelled.dispatcher.pointerDown(ptr(1, 10, 10));
    cancelled.dispatcher.pointerMove(ptr(1, 40, 40));
    expect(cancelled.dispatcher.cancelSelectEdit()).toBe(true);
    expect(cancelled.events).toEqual(['begin', 'settle:false']);

    const clicked = setupSuppression();
    clicked.dispatcher.pointerDown(ptr(1, 10, 10));
    clicked.dispatcher.pointerUp(ptr(1, 10, 10));
    expect(clicked.events).toEqual(['begin', 'settle:false']);
  });
});

describe('押した時点で新しい番号を予約する（頂点不変化 塊1b）', () => {
  it('頂点の移動: 主頂点ぶんを予約する。採番の口が無ければ予約なし', () => {
    const previews: (DragSession | null)[] = [];
    let minted = 0;
    const { dispatcher } = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      onPreview: (s) => previews.push(s),
      nextVertexId: () => asVertexId(`minted-${String(minted++)}`),
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    const session = previews.at(-1)!;
    expect(session.target.tool).toBe(EDIT_TOOL.VertexMove);
    if (session.target.tool === EDIT_TOOL.VertexMove) {
      expect(session.target.movedVertexRenames).toEqual(
        new Map([[asVertexId('v0'), asVertexId('minted-0')]]),
      );
    }
    dispatcher.pointerUp(ptr(1, 10, 10));

    const bare: (DragSession | null)[] = [];
    const second = setup(vertexHit(asFeatureId('L'), asVertexId('v0')), {
      onPreview: (s) => bare.push(s),
    });
    second.dispatcher.pointerDown(ptr(1, 10, 10));
    const bareSession = bare.at(-1)!;
    if (bareSession.target.tool === EDIT_TOOL.VertexMove) {
      expect(bareSession.target.movedVertexRenames).toBeUndefined();
    }
    second.dispatcher.pointerUp(ptr(1, 10, 10));
  });

  it('地物の移動: 地物の全頂点ぶんを予約する', () => {
    const previews: (DragSession | null)[] = [];
    let minted = 0;
    const { dispatcher } = setup(featureBodyHit(asFeatureId('L')), {
      onPreview: (s) => previews.push(s),
      featureMoveAllowed: () => true,
      featureVertexIds: () => [asVertexId('v0'), asVertexId('v1'), asVertexId('v0')],
      nextVertexId: () => asVertexId(`minted-${String(minted++)}`),
    });
    dispatcher.pointerDown(ptr(1, 10, 10));
    const session = previews.at(-1)!;
    expect(session.target.tool).toBe(EDIT_TOOL.FeatureMove);
    if (session.target.tool === EDIT_TOOL.FeatureMove) {
      // 同じ番号の重なりは予約 1 つにまとまる。
      expect(session.target.movedVertexRenames).toEqual(
        new Map([
          [asVertexId('v0'), asVertexId('minted-0')],
          [asVertexId('v1'), asVertexId('minted-1')],
        ]),
      );
    }
    dispatcher.pointerUp(ptr(1, 10, 10));
  });
});

// B490 — 確定の計算が画面更新に制御を譲っている間、離した位置の下書きを保つ。結果が届いたら、下書きを消すのと
// 結果を渡すのを同じ処理の中で行う（形が一瞬元へ戻って見えないようにする）。
describe('startProcessFor: 計算の結果があとから届く', () => {
  const RESULT = {
    status: PROCESS_STATUS.ConflictsPending, trialState: { applied: 1 }, conflicts: [], unresolvedConflictIds: [],
  } as const;
  function setup() {
    const log: string[] = [];
    let deliver: ((result: ProcessResult<FakeState> | undefined) => void) | undefined;
    const port = createEditSessionPort<FakeState>({
      screenToWorld,
      anchorTime: () => timePointYear(1200),
      currentState: () => ({ applied: 0 }),
      startProcessFor: () => (_proposal, onFinished) => { log.push('計算'); deliver = onFinished; },
      buildSnapshot: () => buildSnapshot({ feature: FEATURE, vertices: [] }),
      onReleased: () => log.push('結果'),
      onPreview: (session) => log.push(session === null ? '下書きなし' : `下書き ${session.preview.lon}`),
      snapSuppressionDrag: { begin: () => {}, settle: (committed) => log.push(`締め:${committed}`) },
    });
    const hit = vertexHit(asFeatureId('L'), asVertexId('v0'));
    port.begin(hit, { x: 10, y: 10 }, NO_MODIFIERS);
    port.release({ x: 40, y: 40 }, true);
    log.splice(0, log.indexOf('計算'));
    return { port, hit, log, deliver: (r: ProcessResult<FakeState> | undefined) => deliver!(r) };
  }
  const HELD = `下書き ${screenToWorld({ x: 40, y: 40 }).lon}`;

  it('届くまでは離した位置の下書きを保ち、届いたら続けて消して渡す', () => {
    const t = setup();
    expect(t.log).toEqual(['計算', HELD]);
    t.deliver(RESULT);
    expect(t.log.slice(2)).toEqual(['締め:false', '下書きなし', '結果']);
  });

  it('計算の間の次の押下・移動・離しは受けず、下書きも変えない', () => {
    const t = setup();
    expect(t.port.begin(t.hit, { x: 5, y: 5 }, NO_MODIFIERS)).toBe(false);
    t.port.update({ x: 90, y: 90 });
    t.port.release({ x: 90, y: 90 }, true);
    expect(t.log).toEqual(['計算', HELD]);
    t.deliver(RESULT);
    expect(t.port.begin(t.hit, { x: 5, y: 5 }, NO_MODIFIERS)).toBe(true);
  });

  it('結果が無ければ（取りやめた・前提が変わった）、何も渡さず引く前へ戻す', () => {
    const t = setup();
    t.deliver(undefined);
    expect(t.log.slice(2)).toEqual(['締め:false', '下書きなし']);
  });

  it('あとから届いた結果が確定なら、解けた吸着の抑えを戻さない。結果が届くまでは引きを締めない', () => {
    const t = setup();
    expect(t.log).not.toContain('締め:true');
    t.deliver({ status: PROCESS_STATUS.Committed, state: { applied: 1 }, command: {} as never });
    expect(t.log.slice(2)).toEqual(['締め:true', '下書きなし', '結果']);
  });

  it('計算の間に引きを取り消したら、あとから届いた結果は受け取らない', () => {
    const t = setup();
    t.port.cancel();
    t.deliver(RESULT);
    expect(t.log.slice(2)).toEqual(['締め:false', '下書きなし']);
  });
});
