// U24 受け入れ基準8 / 10 / 12 — confirm-time edit flow: the no-op guard (no ghost
// undo), the single confirm path through U13 (fixed pipeline), and snap→share-pair
// decision at release (only a surviving candidate shares). 教訓5.7 / 5.24 / 5.26.

import { describe, expect, it } from 'vitest';

import {
  confirmRelease,
  decideSharePairAtRelease,
  isFeatureUnchanged,
  buildSnapshot,
  RELEASE_OUTCOME,
  EDIT_REFUSAL,
  type FeatureSnapshot,
} from './edit-flow';
import { createVertex } from '../vertex';
import { beginDrag, updateDrag, EDIT_TOOL, type DragTarget } from './drag-session';
import { coord, fid, line, vid, rid } from './fixtures';
import { unwrapRingClosed } from '../geo/seam';
import { timePointYear } from '../time/time-point';
import { PROCESS_STATUS, type ConsistencyPorts, type EditProposal } from '../consistency/types';
import { defineCommandKind, type Command } from '../command/command';
import { createCommandResult } from '../command/result';

// --- a fake S (domain state) + recording ports -----------------------------

interface FakeState {
  readonly applied: number;
}

const KIND = defineCommandKind('test/u24');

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

const vertexTarget: DragTarget = {
  tool: EDIT_TOOL.VertexMove,
  featureId: fid('L'),
  vertexId: vid('v0'),
  ringId: rid('r0'),
};

const snapshot: FeatureSnapshot = buildSnapshot({ feature: line('L', ['a', 'b']), vertices: [] });

describe('confirmRelease — no-op guard (受け入れ基準10 / 教訓5.24)', () => {
  it('a zero-move release runs NO consistency process and pushes NO history', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    const session = beginDrag(vertexTarget, coord(1, 1)); // no move → click
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: recordingPorts(log),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.NoOp);
    expect(log).toEqual({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });
  });

  it('forceChanged (attribute-only edit with no gesture move) still confirms', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    const session = beginDrag(vertexTarget, coord(1, 1));
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: recordingPorts(log),
      forceChanged: true,
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    expect(log.applyProposal).toBe(1);
  });
});

describe('confirmRelease — single confirm path through U13 (受け入れ基準8 / 教訓5.26)', () => {
  it('a real move assembles ONE proposal and drives the fixed-order pipeline', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    let session = beginDrag(vertexTarget, coord(1, 1));
    session = updateDrag(session, { preview: coord(3, 3) }); // moved
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: recordingPorts(log),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    expect(outcome.result.status).toBe(PROCESS_STATUS.Committed);
    // The U13 pipeline ran: time check + spatial detect + one command (one undo unit).
    expect(log.checkTime).toBe(1);
    expect(log.detectSpatial).toBe(1);
    expect(log.makeCommand).toBe(1);
    // The proposal targets the touched feature with the complete snapshot (FR-59).
    const proposal: EditProposal<FeatureSnapshot> = outcome.proposal;
    expect(proposal.featureId).toBe(fid('L'));
    expect(proposal.snapshot).toBe(snapshot);
  });

  it('a deletion snapshot still assembles a proposal keyed on the deleted feature', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    let session = beginDrag(vertexTarget, coord(1, 1));
    session = updateDrag(session, { preview: coord(2, 2) });
    const delSnap = buildSnapshot({ deletedFeatureId: fid('L'), vertices: [] });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: delSnap,
      current: { applied: 0 },
      ports: recordingPorts(log),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    expect(outcome.proposal.featureId).toBe(fid('L'));
  });
});

describe('decideSharePairAtRelease — snap survives to release (受け入れ基準12)', () => {
  it('a standing snap candidate at release becomes a share pair', () => {
    let session = beginDrag(vertexTarget, coord(1, 1));
    session = updateDrag(session, { preview: coord(5, 5), snap: { vertexId: vid('target'), screenDistance: 3 } });
    const pair = decideSharePairAtRelease(session);
    expect(pair).toEqual({ dragged: vid('v0'), target: vid('target') });
  });

  it('a snap candidate that LAPSED before release is dropped → no share (FR-31)', () => {
    let session = beginDrag(vertexTarget, coord(1, 1));
    session = updateDrag(session, { preview: coord(5, 5), snap: { vertexId: vid('target'), screenDistance: 3 } });
    session = updateDrag(session, { preview: coord(9, 9), snap: null }); // moved away
    expect(decideSharePairAtRelease(session)).toBeUndefined();
  });

  it('feature-move (no single dragged vertex) never produces a share pair', () => {
    let session = beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: fid('F') }, coord(0, 0));
    session = updateDrag(session, { preview: coord(1, 1), snap: { vertexId: vid('t'), screenDistance: 1 } });
    expect(decideSharePairAtRelease(session)).toBeUndefined();
  });

  it('edge-add: a vertex GENERATED on an edge becomes a share pair when its snap survives (FR-89 / 受け入れ基準6 最終項)', () => {
    // The reserved id of the to-be-created vertex is the dragged vertex; a snap that
    // survives to release promotes it to a share pair, so an edge-handle-generated
    // vertex can be shared just like a moved one (the previously impossible case).
    let session = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: fid('L'),
        startVertexId: vid('a'),
        endVertexId: vid('b'),
        newVertexId: vid('gen'),
      },
      coord(1, 1),
    );
    session = updateDrag(session, {
      preview: coord(5, 5),
      snap: { vertexId: vid('target'), screenDistance: 2 },
    });
    expect(decideSharePairAtRelease(session)).toEqual({ dragged: vid('gen'), target: vid('target') });
  });

  it('confirmRelease includes the decided share pair in the proposal snapshot', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    let session = beginDrag(vertexTarget, coord(1, 1));
    session = updateDrag(session, { preview: coord(5, 5), snap: { vertexId: vid('target'), screenDistance: 3 } });
    const pair = decideSharePairAtRelease(session);
    const withShare = buildSnapshot({ feature: line('L', ['a', 'b']), vertices: [], sharePair: pair });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: withShare,
      current: { applied: 0 },
      ports: recordingPorts(log),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    expect(outcome.proposal.snapshot.sharePair).toEqual({ dragged: vid('v0'), target: vid('target') });
  });
});

describe('isFeatureUnchanged — attribute baseline (受け入れ基準10)', () => {
  it('identical feature state is unchanged (no ghost commit)', () => {
    expect(isFeatureUnchanged(line('L', ['a', 'b']), line('L', ['a', 'b']))).toBe(true);
  });
  it('a changed feature is detected', () => {
    expect(isFeatureUnchanged(line('L', ['a', 'b']), line('L', ['a', 'c']))).toBe(false);
  });
});

// --- 確定の関門（増分 3 の手直し A5 / A6。反証 #4 / GPT #7 / バグ狩り #3）------
//
// 追加の道具は「1 辺で経度 180 度以上」と「緯度 ±90 度の外」を断るのに、編集は素通り
// だった。断りは `NoOp`（何も変わっていないので黙って終わる）とは別の値で返し、
// 画面が理由を出せるようにする（無反応にしない）。

describe('confirmRelease — 確定の関門（A5 / A6）', () => {
  const ports = () => recordingPorts({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });

  it('1 回の移動で経度を 180 度以上動かしたら断る（N-51 / 技術方針 §6.8）', () => {
    const log: PortLog = { applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 };
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(191, 0) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: recordingPorts(log),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
    if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
    expect(outcome.reason).toBe(EDIT_REFUSAL.LongDrag);
    // **何も記録しない**（教訓 5.22 確定までの非破壊）。
    expect(log).toEqual({ applyProposal: 0, checkTime: 0, detectSpatial: 0, makeCommand: 0 });
  });

  it('180 度ちょうども断る（どちら回りか決まらないので安全側へ倒す）', () => {
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(180, 0) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: ports(),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
  });

  it('A5 2 回目: 移動量が 180 度未満でも、**移動後の辺**が半周以上になれば断る', () => {
    // 実測（再検証 r6）: 160 度の移動で v0→v1 の経度差が 211.8 度の辺ができ、そのまま
    // 保存された。移動量だけを見る関門では捕まらない ―― **結果の辺**を見る必要がある。
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(160, 0) }); // 移動量 160 度（180 未満）
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: ports(),
      movingRings: [
        {
          // 動かす前の三角形（連続経度）。動くのは添字 0 の頂点だけ。
          coordinates: [coord(-51.8, 0), coord(-103.6, 20), coord(-60, -20)],
          closed: true,
          movingIndexes: [0],
        },
      ],
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
    if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
    expect(outcome.reason).toBe(EDIT_REFUSAL.LongDrag);
  });

  it('A5 2 回目: 同じ移動量でも、結果の辺が短ければ通す（誤爆させない）', () => {
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(160, 0) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: ports(),
      movingRings: [
        {
          // 隣の頂点も遠くにあるので、160 度動かしても辺は 180 度に届かない。
          coordinates: [coord(0, 0), coord(150, 20), coord(150, -20)],
          closed: true,
          movingIndexes: [0],
        },
      ],
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
  });

  it('もとから長い辺を持つ輪でも、その辺の長さが変わらない移動は通す。端を動かして長いままなら断る（B626）', () => {
    // 添字 1→2 の辺がちょうど 180 度。添字 0 を 2 度動かす移動は、その辺に関係ない。
    const ring = [coord(0, 10), coord(-10, -30), coord(170, -30), coord(100, 10)];
    const release = (movingIndexes: readonly number[], from: ReturnType<typeof coord>, to: ReturnType<typeof coord>) => {
      let session = beginDrag(vertexTarget, from);
      session = updateDrag(session, { preview: to });
      return confirmRelease({
        session,
        anchorTime: timePointYear(0),
        snapshot,
        current: { applied: 0 },
        ports: ports(),
        movingRings: [{ coordinates: ring, closed: true, movingIndexes }],
      });
    };
    expect(release([0], coord(0, 10), coord(2, 12)).kind).toBe(RELEASE_OUTCOME.Processed);
    expect(release([1], coord(-10, -30), coord(-12, -32)).kind).toBe(RELEASE_OUTCOME.Refused);
    expect(release([1], coord(-10, -30), coord(-8, -32)).kind).toBe(RELEASE_OUTCOME.Processed);
    // 長い辺の両端を一緒に動かすと、その辺の長さは変わらない。
    expect(release([1, 2], coord(-10, -30), coord(-12, -33)).kind).toBe(RELEASE_OUTCOME.Processed);
  });

  describe('極を囲んで世界を一周する輪', () => {
    /** 経度 `lons`（緯度 70 度）の輪の、添字 `index` の頂点を経度 `dLon` 度・緯度 2 度動かして離す。 */
    const release = (lons: readonly number[], index: number, dLon: number) => {
      // 画面が渡すのと同じ、閉じた輪の連続の経度（`buildMovingRings`）。
      const ring = unwrapRingClosed(lons.map((lon) => coord(lon, 70)));
      const from = ring[index]!;
      let session = beginDrag(vertexTarget, from);
      session = updateDrag(session, { preview: coord(from.lon + dLon, 72) });
      return confirmRelease({
        session,
        anchorTime: timePointYear(0),
        snapshot,
        current: { applied: 0 },
        ports: ports(),
        movingRings: [{ coordinates: ring, closed: true, movingIndexes: [index] }],
      });
    };

    it.each([0, 1, 2])('3 頂点の輪（-120・0・120 度）の添字 %i の頂点を 5 度動かせる', (index) => {
      expect(release([-120, 0, 120], index, 5).kind).toBe(RELEASE_OUTCOME.Processed);
    });

    it.each([0, 1, 2, 3, 4])('5 頂点の輪（-150・-60・0・60・150 度）の添字 %i の頂点を 5 度動かせる', (index) => {
      expect(release([-150, -60, 0, 60, 150], index, 5).kind).toBe(RELEASE_OUTCOME.Processed);
    });

    it('動かした頂点から隣までが 180 度以上になる移動は断る', () => {
      // 0 度の頂点を東へ 70 度動かすと、-120 度の頂点から 190 度になる。
      const outcome = release([-120, 0, 120], 1, 70);
      expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
      if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
      expect(outcome.reason).toBe(EDIT_REFUSAL.LongDrag);
    });

    it('輪を閉じる辺が 180 度以上になる移動も断る', () => {
      // -120 度の頂点を東へ 65 度動かすと、120 度の頂点から東回りに 185 度になる。
      const outcome = release([-120, 0, 120], 0, 65);
      expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
      if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
      expect(outcome.reason).toBe(EDIT_REFUSAL.LongDrag);
    });
  });

  it('1 つの頂点を経度ちょうど 1 周と緯度 2 度動かす移動は断る（畳んだ経度は動かす前と同じ）', () => {
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(360, 2) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: buildSnapshot({
        feature: line('L', ['v0', 'b']),
        vertices: [createVertex(vid('v0-moved'), coord(0, 2))],
        movedVertexRenames: new Map([[vid('v0'), vid('v0-moved')]]),
      }),
      current: { applied: 0 },
      ports: ports(),
      movingRings: [
        {
          coordinates: [coord(0, 0), coord(20, 0), coord(10, 20)],
          vertexIds: [vid('v0'), vid('b'), vid('c')],
          closed: true,
          movingIndexes: [0],
        },
      ],
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
    if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
    expect(outcome.reason).toBe(EDIT_REFUSAL.LongDrag);
  });

  it('A5 2 回目: 地物ごと動かすときは辺の長さが変わらない（リング無し＝移動量で見る）', () => {
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(100, 0) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: ports(),
      movingRings: [],
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
  });

  it('日付変更線をまたぐ**小さな**移動は断らない（誤爆させない）', () => {
    // 継ぎ目の地物を掴んで 0.4 度動かしただけ。ここを断ると継ぎ目の地物が編集できなくなる。
    let session = beginDrag(vertexTarget, coord(179.8, 10));
    session = updateDrag(session, { preview: coord(180.2, 10) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot,
      current: { applied: 0 },
      ports: ports(),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
  });

  it('緯度 ±90 度の外へ動かしたら断る', () => {
    let session = beginDrag(vertexTarget, coord(0, 80));
    session = updateDrag(session, { preview: coord(0, 118) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: buildSnapshot({
        feature: line('L', ['a', 'b']),
        vertices: [createVertex(vid('v0'), coord(0, 118))],
      }),
      current: { applied: 0 },
      ports: ports(),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
    if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
    expect(outcome.reason).toBe(EDIT_REFUSAL.OutsideWorld);
  });

  // B143: 面・集約地物を丸ごと動かしても、辺の中点から頂点を足しても、同じ 1 本で断る。
  it.each([
    ['面の移動', { tool: EDIT_TOOL.FeatureMove, featureId: fid('L') }],
    ['辺からの頂点の追加', { tool: EDIT_TOOL.EdgeAdd, featureId: fid('L'), startVertexId: vid('a'), endVertexId: vid('b'), newVertexId: vid('gen') }],
  ] as const)('%s でも、緯度 ±90 度の外へ出る頂点があれば断る（B143）', (_name, target) => {
    let session = beginDrag(target as DragTarget, coord(0, 80));
    session = updateDrag(session, { preview: coord(0, 95) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: buildSnapshot({
        feature: line('L', ['a', 'b']),
        vertices: [createVertex(vid('a'), coord(0, 95))],
      }),
      current: { applied: 0 },
      ports: ports(),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Refused);
    if (outcome.kind !== RELEASE_OUTCOME.Refused) return;
    expect(outcome.reason).toBe(EDIT_REFUSAL.OutsideWorld);
  });

  it('付け替えた頂点は新しい番号の体で辺を測る（頂点不変化）', () => {
    // 移動量を足した値では辺がちょうど 180 度になるが、記録に入る体
    // （新しい番号で運ばれる）は 159 度で、辺は 179 度に収まる。
    let session = beginDrag(vertexTarget, coord(0, 0));
    session = updateDrag(session, { preview: coord(160, 0) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: buildSnapshot({
        feature: line('L', ['v0', 'b']),
        vertices: [createVertex(vid('v0-moved'), coord(159, 0))],
        movedVertexRenames: new Map([[vid('v0'), vid('v0-moved')]]),
      }),
      current: { applied: 0 },
      ports: ports(),
      movingRings: [
        {
          coordinates: [coord(0, 0), coord(-20, 20), coord(-20, -20)],
          vertexIds: [vid('v0'), vid('b'), vid('c')],
          closed: true,
          movingIndexes: [0],
        },
      ],
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
  });

  it('±90 度ちょうどは通す（極そのものは場所である）', () => {
    let session = beginDrag(vertexTarget, coord(0, 80));
    session = updateDrag(session, { preview: coord(0, 90) });
    const outcome = confirmRelease({
      session,
      anchorTime: timePointYear(0),
      snapshot: buildSnapshot({
        feature: line('L', ['a', 'b']),
        vertices: [createVertex(vid('v0'), coord(0, 90))],
      }),
      current: { applied: 0 },
      ports: ports(),
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
  });
});
