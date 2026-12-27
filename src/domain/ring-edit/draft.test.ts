// U25 — the hole/enclave add-draft state machine (FR-22 / FR-78, 受け入れ基準
// 1 / 7).

import { describe, expect, it } from 'vitest';
import { RING_ADD_MODE } from './auto-mode';
import {
  MIN_RING_VERTICES,
  UNDO_RESULT,
  canConfirm,
  clearPreview,
  placeFirstVertex,
  placeVertex,
  resetDraft,
  setGridSnap,
  startDraft,
  undoVertex,
  updatePreview,
} from './draft';
import { coord, fid, vid } from './fixtures';

const TARGET = fid('F');

describe('ring-add draft (FR-22 / FR-78)', () => {
  it('starts with no mode, no vertices (mode decided on first click)', () => {
    const d = startDraft(TARGET);
    expect(d.mode).toBeNull();
    expect(d.vertices).toHaveLength(0);
    expect(canConfirm(d)).toBe(false);
  });

  it('first click freezes the mode; ≥3 vertices makes it confirmable', () => {
    let d = startDraft(TARGET);
    d = placeFirstVertex(d, coord(10, 10), { mode: RING_ADD_MODE.Hole, containerSide: null });
    expect(d.mode).toBe(RING_ADD_MODE.Hole);
    d = placeVertex(d, coord(20, 10));
    expect(canConfirm(d)).toBe(false); // 2 < MIN_RING_VERTICES
    d = placeVertex(d, coord(20, 20));
    expect(d.vertices).toHaveLength(MIN_RING_VERTICES);
    expect(canConfirm(d)).toBe(true);
  });

  it('undo removes the last vertex; undoing the last one clears the mode', () => {
    let d = startDraft(TARGET);
    d = placeFirstVertex(d, coord(10, 10), { mode: RING_ADD_MODE.Enclave, containerSide: null });
    d = placeVertex(d, coord(20, 10));
    const r1 = undoVertex(d);
    expect(r1.kind).toBe(UNDO_RESULT.Removed);
    if (r1.kind !== UNDO_RESULT.Removed) throw new Error('unreachable');
    expect(r1.draft.vertices).toHaveLength(1);
    expect(r1.draft.mode).toBe(RING_ADD_MODE.Enclave);

    const r2 = undoVertex(r1.draft);
    expect(r2.kind).toBe(UNDO_RESULT.Removed);
    if (r2.kind !== UNDO_RESULT.Removed) throw new Error('unreachable');
    expect(r2.draft.vertices).toHaveLength(0);
    expect(r2.draft.mode).toBeNull(); // mode never lingers past an empty list (教訓 5.2)
  });

  it('最初の点を押した後の 1 回の配置は、足した角も一緒に、1 回の取り消しで戻る（B665）', () => {
    const line = [[-90, 55], [0, 50], [90, 55]] as const;
    const first = placeFirstVertex(startDraft(TARGET), coord(-180, 50), { mode: RING_ADD_MODE.Hole, containerSide: null });
    const before = { ...line.reduce((d, [lon, lat]) => placeVertex(d, coord(lon, lat)), first), returnedToFirst: true };
    const share = { vertexId: vid('n'), bodyCoordinate: coord(-180, 70) };
    const placed = placeVertex(before, coord(180, 70), share);
    expect(placed.vertices).toHaveLength(6);
    expect(placed.shares).toEqual([null, null, null, null, null, share]);
    const undone = undoVertex(placed);
    expect(undone.kind === UNDO_RESULT.Removed && undone.draft).toEqual(before);
  });

  it('undo at zero vertices cancels the add (caller runs resetDraft)', () => {
    const d = startDraft(TARGET);
    expect(undoVertex(d).kind).toBe(UNDO_RESULT.Cancelled);
  });

  it('resetDraft discards everything (all transient state — 教訓 5.2)', () => {
    expect(resetDraft()).toBeNull();
  });

  it('grid-snap toggle + preview are independent transient fields', () => {
    let d = startDraft(TARGET, false);
    d = setGridSnap(d, true);
    expect(d.gridSnap).toBe(true);
    d = updatePreview(d, coord(5, 5));
    expect(d.preview).toEqual(coord(5, 5));
    // toggling preview / grid never adds a vertex.
    expect(d.vertices).toHaveLength(0);
  });

  it('placeVertex on an empty draft defaults the first click to enclave (教訓 5.7)', () => {
    let d = startDraft(TARGET);
    d = placeVertex(d, coord(1, 1));
    expect(d.mode).toBe(RING_ADD_MODE.Enclave);
    expect(d.vertices).toHaveLength(1);
  });

  it('吸着先の頂点の控えは、配置した頂点と同じ順で持ち、戻すと一緒に戻る（B671）', () => {
    const share = { vertexId: vid('x'), bodyCoordinate: coord(20, 10) };
    let d = placeFirstVertex(startDraft(TARGET), coord(10, 10), { mode: RING_ADD_MODE.Enclave, containerSide: null });
    d = placeVertex(d, coord(20, 10), share);
    d = placeVertex(d, coord(20, 20));
    expect(d.shares).toEqual([null, share, null]);
    const undone = undoVertex(undoVertex(d).kind === UNDO_RESULT.Removed ? (undoVertex(d) as { draft: typeof d }).draft : d);
    expect(undone.kind === UNDO_RESULT.Removed ? undone.draft.shares : undefined).toEqual([null]);
    // 1 点目が吸着した点でも持つ。
    expect(placeVertex(startDraft(TARGET), coord(20, 10), share).shares).toEqual([share]);
  });

  it('吸着の予告は、カーソルの位置と一緒に入れ替わり、まとめて捨てられる（B671）', () => {
    const snap = { coordinate: coord(20, 10), featureId: fid('N'), vertexId: vid('x') };
    let d = placeFirstVertex(startDraft(TARGET), coord(10, 10), { mode: RING_ADD_MODE.Enclave, containerSide: null });
    d = updatePreview(d, coord(19, 9), snap);
    expect(d.previewSnap).toEqual(snap);
    expect(updatePreview(d, coord(30, 30)).previewSnap).toBeNull();
    const cleared = clearPreview(d);
    expect([cleared.preview, cleared.previewSnap]).toEqual([null, null]);
    expect(cleared.vertices).toEqual(d.vertices);
    expect(clearPreview(cleared)).toBe(cleared);
    // 吸着の予告が無いときも、カーソルの位置だけを捨てる。
    const previewOnly = clearPreview(updatePreview(d, coord(19, 9)));
    expect([previewOnly.preview, previewOnly.previewSnap]).toEqual([null, null]);
  });

  it('grid-snap は、指定しなければ切れている', () => {
    expect(startDraft(TARGET).gridSnap).toBe(false);
  });
});
