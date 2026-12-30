import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ADD_TOOL_KIND, parentSelection, PARENT_TOP_LEVEL, PARENT_UNSET } from '../../domain/add/index';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  PROCESS_STATUS,
  type CommittedResult,
  type ConflictsPendingResult,
  type ProcessResult,
  type RejectedResult,
} from '../../domain/consistency/index';
import {
  asFeatureId,
  asRingId,
  asVertexId,
  type FeatureId,
  type RingId,
  type VertexId,
} from '../../domain/ids';
import { timePointYearMonthDay } from '../../domain/time/time-point';

import { finishAtOnce } from './fixtures';
import { ADD_STRINGS } from './strings';
import { ADD_PHASE, useAddTool, type UseAddToolOptions } from './useAddTool';
import type { AddProposal } from '../../domain/add/index';
import type { ProgressRequest } from '../shell/process-progress';

const C = (lon: number, lat: number) => ({ lon, lat });
const attrs = createBasicAttributes('Newland', 1500, 1600);
const color = createColorInfo(true, '#fff', '#0ff', '#000');
const props = { attributes: attrs, color };
const currentTime = timePointYearMonthDay(1500, 6, 20);

type S = { tag: 'state' };
const STATE: S = { tag: 'state' };

const committed: CommittedResult<S> = {
  status: PROCESS_STATUS.Committed,
  state: STATE,
  command: { kind: 'k', execute: () => ({ state: STATE, result: undefined as never }) } as never,
};
const pending: ConflictsPendingResult<S> = {
  status: PROCESS_STATUS.ConflictsPending,
  conflicts: [],
  trialState: STATE,
};
const rejected: RejectedResult = {
  status: PROCESS_STATUS.Rejected,
  kind: 'time-violation',
  message: '時間が不正です。',
};

interface Recorder {
  last: AddProposal | null;
}

function makeOptions(
  resultFor: () => ProcessResult<S>,
  onCommitted = vi.fn(),
  onConflicts = vi.fn(),
  recorder?: Recorder,
): UseAddToolOptions<S> {
  let v = 0;
  let f = 0;
  let r = 0;
  const startProcessWithProgress = finishAtOnce<S>((proposal) => {
    if (recorder) recorder.last = proposal;
    return resultFor();
  });
  return {
    currentTime,
    gridSpacing: 10,
    ids: {
      nextFeatureId: () => asFeatureId(`f${++f}`) as FeatureId,
      nextVertexId: () => asVertexId(`v${++v}`) as VertexId,
    },
    nextRingId: () => asRingId(`r${++r}`) as RingId,
    startProcessWithProgress,
    onCommitted,
    onConflicts,
  };
}

describe('B409: 面の追加で目盛りの上の一直線を断る', () => {
  it.each([
    { label: '小数の負の座標', points: [C(0, .1), C(-.3, -.2), C(-.6, -.5)] },
    { label: '小数の正の座標', points: [C(.1, .1), C(.2, .4), C(.3, .7)] },
    { label: '継ぎ目をまたぐ小数の座標', points: [C(179.7, .1), C(180, .4), C(180.3, .7)] },
  ])('$label では面積がないと案内し、作図中に留まる', ({ points }) => {
    const sp = vi.fn(() => committed);
    const { result } = renderHook(() => useAddTool(makeOptions(sp)));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    for (const point of points) act(() => result.current.placeAt(point));
    act(() => result.current.completeShape());

    expect(result.current.message).toBe('面積がありません（3 点が一直線上にあります）。いずれか 1 点を移動してください。');
    expect(result.current.phase).toBe(ADD_PHASE.Drawing);
    expect(result.current.draft).toBeNull();
    expect(sp).not.toHaveBeenCalled();
  });

  it.each([
    { label: '一点ずらした細い三角形', points: [C(.1, .1), C(.2, .4), C(.3, .7000001)] },
    { label: '外積が格子面積の 1 単位の三角形', points: [C(.1, .1), C(.1000001, .1000001), C(.1000002, .1000003)] },
    { label: '継ぎ目をまたぐ細い三角形', points: [C(179.7, .1), C(180, .4), C(180.3, .7000001)] },
  ])('$label は素性の入力へ進める', ({ points }) => {
    const { result } = renderHook(() => useAddTool(makeOptions(() => committed)));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    for (const point of points) act(() => result.current.placeAt(point));
    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
    expect(result.current.message).toBeNull();
  });
});

describe('useAddTool flow (FR-76, 教訓 5.7 完了トリガー)', () => {
  it('line: start → place 2 → complete opens the property form', () => {
    const sp = vi.fn(() => committed);
    const { result } = renderHook(() => useAddTool(makeOptions(sp)));

    act(() => result.current.start(ADD_TOOL_KIND.Line));
    expect(result.current.phase).toBe(ADD_PHASE.Drawing);
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.canComplete).toBe(true);

    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
    expect(result.current.draft).not.toBeNull();
  });

  it('line: completing with <2 vertices is rejected with a Japanese message', () => {
    const sp = vi.fn(() => committed);
    const { result } = renderHook(() => useAddTool(makeOptions(sp)));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.Drawing);
    expect(result.current.message).toMatch(/頂点が足りません/);
  });

  it('save runs U13 with anchorTime = current time (教訓 5.15)', () => {
    const sp = vi.fn(() => committed);
    const onCommitted = vi.fn();
    const rec: Recorder = { last: null };
    const { result } = renderHook(() => useAddTool(makeOptions(sp, onCommitted, vi.fn(), rec)));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(1, 1)));
    act(() => result.current.completeShape());
    act(() => result.current.save(props));

    expect(sp).toHaveBeenCalledTimes(1);
    const proposal = rec.last;
    expect(proposal).not.toBeNull();
    expect(proposal?.anchorTime).toEqual(currentTime);
    // committed → onCommitted called with the new feature id (教訓 5.11)。
    // 増分 3 で 3 つ目に「確定したものの素性」（共有した頂点の数と、一周の輪郭に書き直したか）が付いた。
    expect(onCommitted).toHaveBeenCalledWith(committed, proposal?.featureId, {
      sharedVertexCount: 0,
      endsJoined: false,
    });
    // session fully discarded after commit (教訓 5.2)
    expect(result.current.session).toBeNull();
    expect(result.current.phase).toBe(ADD_PHASE.Idle);
  });

  it('U13 conflicts → ConflictPaused + onConflicts (FR-62)', () => {
    const sp = vi.fn(() => pending);
    const onConflicts = vi.fn();
    const { result } = renderHook(() => useAddTool(makeOptions(sp, vi.fn(), onConflicts)));
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.completeShape());
    act(() => result.current.save(props));
    expect(result.current.phase).toBe(ADD_PHASE.ConflictPaused);
    expect(onConflicts).toHaveBeenCalledTimes(1);
  });

  it('U13 rejection → Rejected + Japanese message, nothing recorded (FR-115 / 教訓 5.22)', () => {
    const sp = vi.fn(() => rejected);
    const onCommitted = vi.fn();
    const { result } = renderHook(() => useAddTool(makeOptions(sp, onCommitted)));
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.completeShape());
    act(() => result.current.save(props));
    expect(result.current.phase).toBe(ADD_PHASE.Rejected);
    expect(result.current.message).toBe('時間が不正です。');
    expect(onCommitted).not.toHaveBeenCalled();
  });

  describe('B491: 止まった・断られた保存から、点を打つ局面へ戻る', () => {
    const drawFaceAndSave = (result: { current: ReturnType<typeof useAddTool<S>> }, byUser: boolean): void => {
      act(() => result.current.start(ADD_TOOL_KIND.Face));
      act(() => result.current.placeAt(C(0, 0)));
      act(() => result.current.placeAt(C(10, 0)));
      act(() => result.current.placeAt(C(10, 10)));
      act(() => result.current.completeShape());
      act(() => result.current.chooseParent(parentSelection(asFeatureId('P')), byUser));
      act(() => result.current.save(props));
    };

    it.each([
      ['重なりで止まった', () => pending, ADD_PHASE.ConflictPaused],
      ['断られた', () => rejected, ADD_PHASE.Rejected],
    ] as const)('%s局面から戻ると、頂点はそのままで、渡した名前を持ち越す', (_label, outcome, paused) => {
      const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(outcome))));
      drawFaceAndSave(result, true);
      expect(result.current.phase).toBe(paused);
      act(() => result.current.resumeDrawing());
      expect(result.current.phase).toBe(ADD_PHASE.Drawing);
      expect(result.current.session?.vertices).toHaveLength(3);
      expect(result.current.draft).toBeNull();
      expect(result.current.carriedFields).toEqual({
        name: props.attributes.name,
        kindLabel: '',
        parent: parentSelection(asFeatureId('P')),
      });
      // 断られた理由は直す手がかりなので残し、重なりで止まった側は文を持たない。
      expect(result.current.message).toBe(paused === ADD_PHASE.Rejected ? '時間が不正です。' : null);
    });

    it('既定で入っただけの上位領域は持ち越さず、描きかけからも外す（形を直すと既定は変わりうる）', () => {
      const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => rejected))));
      drawFaceAndSave(result, false);
      act(() => result.current.resumeDrawing());
      expect(result.current.carriedFields?.parent).toEqual(PARENT_UNSET);
      expect(result.current.session?.parent).toEqual(PARENT_UNSET);
    });

    it('利用者が選んだ上位領域も、描きかけからは外して持ち越しの側だけに残す', () => {
      const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => rejected))));
      drawFaceAndSave(result, true);
      act(() => result.current.resumeDrawing());
      expect(result.current.session?.parent).toEqual(PARENT_UNSET);
    });

    it('戻った後にやめる・描き直す・点を全部戻すと、持ち越しは消える', () => {
      const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => rejected))));
      drawFaceAndSave(result, true);
      act(() => result.current.resumeDrawing());
      act(() => result.current.cancel());
      expect(result.current.carriedFields).toBeNull();

      drawFaceAndSave(result, true);
      act(() => result.current.resumeDrawing());
      act(() => result.current.start(ADD_TOOL_KIND.Face));
      expect(result.current.carriedFields).toBeNull();

      drawFaceAndSave(result, true);
      act(() => result.current.resumeDrawing());
      for (let i = 0; i < 3; i += 1) act(() => result.current.undo());
      expect(result.current.session?.vertices).toHaveLength(0);
      expect(result.current.carriedFields).toBeNull();
    });

    it('点を打っている局面・名前を入れる局面では何もしない', () => {
      const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
      act(() => result.current.start(ADD_TOOL_KIND.Point));
      act(() => result.current.placeAt(C(0, 0)));
      act(() => result.current.resumeDrawing());
      expect(result.current.phase).toBe(ADD_PHASE.Drawing);
      act(() => result.current.completeShape());
      act(() => result.current.resumeDrawing());
      expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
    });
  });
});

describe('transient discard (教訓 5.2 全経路で破棄)', () => {
  it('cancel discards placed vertices; re-start is empty', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(1, 0)));
    act(() => result.current.cancel());
    expect(result.current.session).toBeNull();
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    expect(result.current.session?.vertices).toEqual([]);
  });

  it('tool switch (resetForSwitch) discards the in-progress session', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.resetForSwitch());
    expect(result.current.session).toBeNull();
    expect(result.current.phase).toBe(ADD_PHASE.Idle);
  });

  it('undo at 0 vertices cancels the add (spec §注意点)', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.undo());
    expect(result.current.session).toBeNull();
  });

  it('undo removes the last vertex one at a time', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(1, 0)));
    act(() => result.current.undo());
    expect(result.current.session?.vertices).toHaveLength(1);
  });
});

describe('grid snap + parent selection (FR-77 / FR-78)', () => {
  it('grid snap on rounds the placed coordinate', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(vi.fn(() => committed))));
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.toggleGridSnap(true));
    act(() => result.current.placeAt(C(12, 7)));
    expect(result.current.session?.vertices[0]?.coordinate).toEqual(C(10, 10));
  });

  it('a chosen parent is included in the saved proposal (FR-77 同一操作)', () => {
    const rec: Recorder = { last: null };
    const { result } = renderHook(() => useAddTool(makeOptions(() => committed, vi.fn(), vi.fn(), rec)));
    const pid = asFeatureId('cover') as FeatureId;
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(2, 0)));
    act(() => result.current.placeAt(C(1, 2)));
    act(() => result.current.chooseParent(parentSelection(pid)));
    act(() => result.current.completeShape());
    act(() => result.current.save(props));
    expect(rec.last?.snapshot.feature.parentId).toBe(pid);
  });

  it('親なし selection saves a top-level face (no parentId, FR-39)', () => {
    const rec: Recorder = { last: null };
    const { result } = renderHook(() => useAddTool(makeOptions(() => committed, vi.fn(), vi.fn(), rec)));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    act(() => result.current.placeAt(C(2, 0)));
    act(() => result.current.placeAt(C(1, 2)));
    act(() => result.current.chooseParent(PARENT_TOP_LEVEL));
    act(() => result.current.completeShape());
    act(() => result.current.save(props));
    expect(rec.last?.snapshot.feature.parentId).toBeUndefined();
  });
});

// --- 増分 3: 吸着（FR-31）と FR-29 の断り ------------------------------------

describe('useAddTool — 吸着と FR-29 の断り（増分 3 / C1）', () => {
  const neighbour = asFeatureId('f-neighbour') as FeatureId;
  const neighbourVertex = asVertexId('v-neighbour') as VertexId;

  function withPorts(extra: Partial<UseAddToolOptions<S>>): UseAddToolOptions<S> {
    return { ...makeOptions(() => committed), ...extra };
  }

  it('吸着すると、置かれる座標が吸着先になり、共有する頂点の id が残る', () => {
    const resolveProximity = vi.fn(() => ({
      coordinate: C(4, 4),
      bodyCoordinate: C(4, 4),
      featureId: neighbour,
      vertexId: neighbourVertex,
    }));
    const { result } = renderHook(() =>
      useAddTool(withPorts({ resolveProximity })),
    );
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    // 押したのは (5, 5) だが、吸着先の (4, 4) に置かれる。
    act(() => result.current.placeAt(C(5, 5)));
    const placed = result.current.session?.vertices[0];
    expect(placed?.coordinate).toEqual(C(4, 4));
    expect(placed?.sharedCandidateId).toBe(neighbour);
    // **どの頂点か**まで持つ（これが無いと共有頂点にならない）。
    expect(placed?.sharedVertexId).toBe(neighbourVertex);
  });

  it('カーソルを動かすと、置かれる場所の予告が入る（琥珀の輪の元）', () => {
    const resolveProximity = vi.fn(() => ({
      coordinate: C(4, 4),
      bodyCoordinate: C(4, 4),
      featureId: neighbour,
      vertexId: neighbourVertex,
    }));
    const { result } = renderHook(() => useAddTool(withPorts({ resolveProximity })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.preview(C(5, 5)));
    expect(result.current.session?.preview).toEqual(C(4, 4));
    expect(result.current.session?.previewSnap).toEqual({
      coordinate: C(4, 4),
      sharedCandidateId: neighbour,
    });
  });

  it('極の頂点に吸着するときは、仮の線を極まで引く', () => {
    const resolveProximity = vi.fn(() => ({ coordinate: C(50, 90), bodyCoordinate: C(50, 90), featureId: neighbour, vertexId: neighbourVertex }));
    const { result } = renderHook(() => useAddTool(withPorts({ resolveProximity })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.preview(C(50, 88)));
    expect(result.current.session?.preview).toEqual(C(50, 90));
  });

  it('仮の線は、グリッドに吸着した後の位置へ引き、そこに点を置く（B665）', () => {
    const { result } = renderHook(() => useAddTool(withPorts({ gridSpacing: 10 })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.toggleGridSnap(true));
    act(() => result.current.preview(C(178, -31)));
    expect(result.current.session?.preview).toEqual(C(180, -30));
    act(() => result.current.placeAt(C(178, -31)));
    expect(result.current.session?.vertices.map((v) => v.coordinate)).toEqual([C(180, -30)]);
  });

  it('o: 点の道具は面・線の頂点に吸着しない（司令塔の決定 3。所有者が覆せる）', () => {
    const resolveProximity = vi.fn(() => ({
      coordinate: C(4, 4),
      sharedCandidateId: asFeatureId('f-neighbour') as FeatureId,
      featureId: asFeatureId('f-neighbour') as FeatureId,
      bodyCoordinate: C(4, 4),
      vertexId: asVertexId('v-neighbour') as VertexId,
    }));
    const { result } = renderHook(() => useAddTool(withPorts({ resolveProximity })));
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.preview(C(5, 5)));
    expect(result.current.session?.previewSnap).toBeNull();
    act(() => result.current.placeAt(C(5, 5)));
    expect(result.current.session?.vertices[0]?.coordinate).toEqual(C(5, 5));
    expect(result.current.session?.vertices[0]?.sharedVertexId).toBeUndefined();
    // 供給元も呼ばない（都市が国境の角と繋がる余地を残さない）。
    expect(resolveProximity).not.toHaveBeenCalled();
    // 面の道具では今までどおり吸着する（道具ごとの規則であることを示す）。
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.preview(C(5, 5)));
    expect(result.current.session?.previewSnap).not.toBeNull();
  });

  it('o: 線は、使用済みの頂点の位置へもう一度置ける。共有するのは 1 回目だけ（FR-32）', () => {
    const v1 = asVertexId('v-1') as VertexId;
    const v2 = asVertexId('v-2') as VertexId;
    let target = v1;
    const resolveProximity = vi.fn(() => ({
      coordinate: C(0, 0),
      sharedCandidateId: asFeatureId('f-n') as FeatureId,
      featureId: asFeatureId('f-n') as FeatureId,
      bodyCoordinate: C(0, 0),
      vertexId: target,
    }));
    const { result } = renderHook(() => useAddTool(withPorts({ resolveProximity })));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.placeAt(C(0, 0))); // 始点（v-1 に吸着）
    target = v2;
    act(() => result.current.placeAt(C(1, 1))); // 2 点目（v-2 に吸着）
    expect(result.current.session?.vertices).toHaveLength(2);
    // **2 点目をもう一度**押しても増えない（長さ 0 の辺になるので断る）。
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.session?.vertices).toHaveLength(2);
    expect(result.current.message).toContain('すでに使用しています');
    // 始点へ戻って閉じ、さらに途中の頂点へ戻る。どちらも同じ位置に、共有しない頂点を置く。
    target = v1;
    act(() => result.current.placeAt(C(0, 0)));
    target = v2;
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.session?.vertices.map((v) => v.sharedVertexId ?? null)).toEqual([v1, v2, null, null]);
    expect(result.current.session?.vertices.map((v) => v.coordinate)).toEqual(Array(4).fill(C(0, 0)));
  });

  it('C6: Ctrl を押している間は吸着を切る（設計書 §I.2）', () => {
    const neighbour = asFeatureId('f-neighbour') as FeatureId;
    const resolveProximity = vi.fn(() => ({
      coordinate: C(4, 4),
      sharedCandidateId: neighbour,
      featureId: neighbour,
      bodyCoordinate: C(4, 4),
      vertexId: asVertexId('v-neighbour') as VertexId,
    }));
    const { result } = renderHook(() => useAddTool(withPorts({ resolveProximity })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    // 押していないときは吸着する。
    act(() => result.current.preview(C(5, 5)));
    expect(result.current.session?.previewSnap).not.toBeNull();
    // 押している間は予告も出ない（供給元も呼ばない）。
    resolveProximity.mockClear();
    act(() => result.current.preview(C(5, 5), true));
    expect(result.current.session?.previewSnap).toBeNull();
    expect(resolveProximity).not.toHaveBeenCalled();
    // 置く点も吸着しない（押した場所そのままに落ちる）。
    act(() => result.current.placeAt(C(5, 5), true));
    expect(result.current.session?.vertices[0]?.coordinate).toEqual(C(5, 5));
    expect(result.current.session?.vertices[0]?.sharedVertexId).toBeUndefined();
  });

  it('吸着しないカーソル移動では予告が入らない', () => {
    const { result } = renderHook(() =>
      useAddTool(withPorts({ resolveProximity: () => null })),
    );
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.preview(C(5, 5)));
    expect(result.current.session?.previewSnap).toBeNull();
  });

  const baaka = asFeatureId('f-baaka') as FeatureId;
  const kornia = asFeatureId('f-kornia') as FeatureId;

  it('FR-29: 外に打ったあとで別の面の内側へ入れると断り、**理由が文字で出る**', () => {
    // 隣を描いていて誤って重ねた事故＝ FR-29 が本当に止めたい形。
    let hit: { featureId: FeatureId; name: string | null } | null = null;
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0))); // 外側
    hit = { featureId: baaka, name: 'バアカ' };
    act(() => result.current.placeAt(C(1, 1))); // バアカの内側
    expect(result.current.session?.vertices).toHaveLength(1);
    expect(result.current.message).toContain('バアカ');
    expect(result.current.message).toContain('内側');
  });

  it('FR-29: 名前が引けなくても、内部 id ではなく一般の文で断る（U-1）', () => {
    let hit: { featureId: FeatureId; name: string | null } | null = null;
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    hit = { featureId: baaka, name: null };
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.message).toContain('既存の面の内側');
  });

  it('**入れ子は通す**: 全部の頂点が同じ面の内側なら断らない（親の中に子を描く）', () => {
    const { result } = renderHook(() =>
      useAddTool(withPorts({ terminalsAt: () => [{ featureId: baaka, name: 'バアカ' }] })),
    );
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(1, 1)));
    act(() => result.current.placeAt(C(2, 1)));
    act(() => result.current.placeAt(C(2, 2)));
    expect(result.current.session?.vertices).toHaveLength(3);
    expect(result.current.message).toBeNull();
  });

  it('入れ子の途中で **別の面**の内側へ入ったら断る', () => {
    let hit = { featureId: baaka, name: 'バアカ' as string | null };
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(1, 1)));
    hit = { featureId: kornia, name: 'コルニア' };
    act(() => result.current.placeAt(C(9, 9)));
    expect(result.current.session?.vertices).toHaveLength(1);
    expect(result.current.message).toContain('コルニア');
  });

  it('B3: 断り文には **上位領域と種別** を添える（同名の州がどこの州か分かるように）', () => {
    let hit: {
      featureId: FeatureId;
      name: string | null;
      where?: string | null;
    } | null = null;
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    hit = {
      featureId: baaka,
      name: 'ガロアミド州',
      where: 'デーレ共和国の州「ガロアミド州」',
    };
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.message).toContain('デーレ共和国の州「ガロアミド州」');
    expect(result.current.message).toContain('内側');
  });

  it('B1: 境界（線）の上に載った頂点は断らず、入れ子の見分けでも「その面の側」に数える', () => {
    // 親の角へ吸着した点は必ず境界の上に乗る。初版はこれを「その面の側」に数えず、次に内側へ打った
    // 瞬間に断っていた（＝吸着して入れ子を作る導線が機能していなかった）。
    let hit: {
      featureId: FeatureId;
      name: string | null;
      onBoundary?: boolean;
    } = { featureId: baaka, name: 'バアカ', onBoundary: true };
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0))); // 親の角へ吸着（境界の上）
    expect(result.current.message).toBeNull();
    hit = { featureId: baaka, name: 'バアカ', onBoundary: false };
    act(() => result.current.placeAt(C(1, 1))); // 親の内側
    act(() => result.current.placeAt(C(2, 1)));
    expect(result.current.session?.vertices).toHaveLength(3);
    expect(result.current.message).toBeNull();
  });

  it('B3: カーソルを乗せている間に、次の一手を予告する（押す前に分かる）', () => {
    let hit: {
      featureId: FeatureId;
      name: string | null;
      where?: string | null;
      onBoundary?: boolean;
    } | null = null;
    const { result } = renderHook(() =>
      useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]), resolveProximity: () => null })),
    );
    act(() => result.current.start(ADD_TOOL_KIND.Face));

    // 1 点目を外に打ってから内側へカーソルを乗せる ＝ 押したら断られる。
    act(() => result.current.placeAt(C(0, 0)));
    hit = { featureId: baaka, name: 'バアカ', where: '「バアカ」' };
    act(() => result.current.preview(C(1, 1)));
    expect(result.current.message).toContain('内側に配置できません');

    // 面の外へ戻ると予告は消える。
    hit = null;
    act(() => result.current.preview(C(50, 50)));
    expect(result.current.message).toBeNull();
  });

  it('B3: 入れ子になる場合は「中の領域になります」と予告する（断りではない）', () => {
    const hit = { featureId: baaka, name: 'バアカ' as string | null };
    const { result } = renderHook(() =>
      useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]), resolveProximity: () => null })),
    );
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.preview(C(1, 1)));
    expect(result.current.message).toContain('内の領域になります');
  });

  it('A6: 面では、緯度 ±90 度の外を押すと極の点になる', () => {
    const { result } = renderHook(() => useAddTool(withPorts({})));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 118))); // 地図セルの上端。状態行の座標は「—」
    act(() => result.current.placeAt(C(1, -90)));
    act(() => result.current.placeAt(C(1, -200)));
    expect(result.current.session?.vertices.map((v) => v.coordinate)).toEqual([C(0, 90), C(1, -90), C(1, -90)]);
    expect(result.current.message).toBeNull();
  });

  it('A6: 点・線は世界の外には置けない', () => {
    const { result } = renderHook(() => useAddTool(withPorts({})));
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.placeAt(C(0, -122)));
    expect(result.current.session?.vertices).toHaveLength(0);
    expect(result.current.message).toContain('世界の外');
  });

  it('FR-29 は面だけ（教訓 5.25: 線・点へ広げない）', () => {
    let hit: { featureId: FeatureId; name: string | null } | null = null;
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.placeAt(C(0, 0)));
    hit = { featureId: baaka, name: 'バアカ' };
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.session?.vertices).toHaveLength(2);
    expect(result.current.message).toBeNull();
  });

  it('断ったあと、置ける場所を押すと理由が消える（教訓 5.12 の裏面: 意味のある契機で消す）', () => {
    let hit: { featureId: FeatureId; name: string | null } | null = null;
    const { result } = renderHook(() => useAddTool(withPorts({ terminalsAt: () => (hit === null ? [] : [hit]) })));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    act(() => result.current.placeAt(C(0, 0)));
    hit = { featureId: baaka, name: 'バアカ' };
    act(() => result.current.placeAt(C(1, 1)));
    expect(result.current.message).not.toBeNull();
    hit = null;
    act(() => result.current.placeAt(C(9, 9)));
    expect(result.current.message).toBeNull();
    expect(result.current.session?.vertices).toHaveLength(2);
  });
});

// B143: 線と点は、緯度 ±90° の外（北極の上・南極の下）を切り詰めずに断る（`domain/geo/latitude.ts`）。グリッドで
// 寄せたあとの座標で判定する。面は、地図の外を極として扱う（`domain/world-ring/pole-press.ts`）。
describe('世界の外には置かない（B143）', () => {
  it.each([ADD_TOOL_KIND.Line, ADD_TOOL_KIND.Point])(
    '%s: 北緯 120 度・南緯 95 度は断って理由を言い、北緯 90 度ちょうどは置ける',
    (tool) => {
      const { result } = renderHook(() => useAddTool(makeOptions(() => committed)));
      act(() => result.current.start(tool));
      act(() => result.current.placeAt(C(10, 120)));
      expect(result.current.session?.vertices ?? []).toEqual([]);
      expect(result.current.message).toMatch(/世界の外には配置できません/);
      act(() => result.current.placeAt(C(10, -95)));
      expect(result.current.session?.vertices ?? []).toEqual([]);
      act(() => result.current.placeAt(C(10, 90)));
      expect(result.current.session?.vertices.map((v) => v.coordinate.lat)).toEqual([90]);
    },
  );

  it('グリッドで寄せたあとの座標で見る（寄せて外へ出れば断り、寄せて中へ入れば置く）', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(() => committed)));
    act(() => result.current.start(ADD_TOOL_KIND.Line));
    act(() => result.current.toggleGridSnap(true));
    act(() => result.current.placeAt(C(0, 96)));
    expect(result.current.session?.vertices ?? []).toEqual([]);
    // 北緯 94 度は外だが、10 度の格子で 90 度へ寄せると中なので置ける（寄せる前の値で断らない）。
    act(() => result.current.placeAt(C(0, 94)));
    expect(result.current.session?.vertices.map((v) => v.coordinate.lat)).toEqual([90]);
  });
});

describe('B4 progressive save lifetime', () => {
  function point(result: { current: ReturnType<typeof useAddTool<S>> }, lon: number) {
    act(() => result.current.start(ADD_TOOL_KIND.Point));
    act(() => result.current.placeAt(C(lon, 10)));
    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
  }

  it('同じ粒度と年月日の別 TimePoint に入れ替わっても保存結果を受け取る', () => {
    const commit = vi.fn();
    let finish: (() => void) | undefined;
    const options: UseAddToolOptions<S> = {
      ...makeOptions(() => committed, commit),
      startProcessWithProgress: (_proposal, request) => {
        request.onProgress({ stage: 'detect' });
        finish = () => request.onFinished(committed);
      },
    };
    const { result, rerender } = renderHook(({ year }) => useAddTool({ ...options, currentTime: year }),
      { initialProps: { year: currentTime } });
    point(result, 10);
    act(() => result.current.save(props));
    expect(result.current.saving).toBe(true);
    rerender({ year: { ...currentTime } });
    act(() => finish!());
    expect(commit).toHaveBeenCalledTimes(1);
    expect(result.current.saving).toBe(false);
  });

  it('does not apply a late result after the year changes, retaining the draft', () => {
    const commit = vi.fn();
    let finish: (() => void) | undefined;
    const options: UseAddToolOptions<S> = {
      ...makeOptions(() => committed, commit),
      startProcessWithProgress: (_proposal, request) => {
        request.onProgress({ stage: 'detect' });
        finish = () => request.onFinished(committed);
      },
    };
    const { result, rerender } = renderHook(({ year }) => useAddTool({ ...options, currentTime: year }),
      { initialProps: { year: currentTime } });
    point(result, 10);
    act(() => result.current.save(props));
    expect(result.current.saving).toBe(true);
    const draft = result.current.draft;
    rerender({ year: timePointYearMonthDay(1600, 6, 20) });
    act(() => finish!());
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.draft).toBe(draft);
    expect(result.current.saving).toBe(false);
    expect(result.current.progress).toBeNull();
  });

  it.each([
    ['取りやめ', (tool: ReturnType<typeof useAddTool<S>>) => tool.cancel()],
    ['描き直し', (tool: ReturnType<typeof useAddTool<S>>) => tool.start(ADD_TOOL_KIND.Point)],
  ])('%sで前の保存の計算をその場でやめ、次の図形をすぐ保存できる', (_label, leave) => {
    const commit = vi.fn();
    const requests: ProgressRequest<S>[] = [];
    const { result } = renderHook(() => useAddTool({
      ...makeOptions(() => committed, commit),
      startProcessWithProgress: (_proposal, request) => {
        requests.push(request);
        request.onProgress({ stage: 'detect' });
      },
    }));
    point(result, 10);
    act(() => result.current.save(props));
    act(() => leave(result.current));
    expect(result.current.saving).toBe(false);
    point(result, 40);
    act(() => result.current.save(props));
    expect(requests).toHaveLength(2);
    act(() => requests[0]!.onFinished(committed));
    expect(commit).not.toHaveBeenCalled();
    act(() => requests[1]!.onFinished(committed));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('discarding an old session and drawing a new one invalidates the old callback', () => {
    const commit = vi.fn();
    let finish: (() => void) | undefined;
    const options: UseAddToolOptions<S> = {
      ...makeOptions(() => committed, commit),
      startProcessWithProgress: (_proposal, request) => {
        request.onProgress({ stage: 'detect' });
        finish = () => request.onFinished(committed);
      },
    };
    const { result } = renderHook(() => useAddTool(options));
    point(result, 10);
    act(() => result.current.save(props));
    act(() => result.current.cancel());
    point(result, 40);
    const newDraft = result.current.draft;
    act(() => finish!());
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.draft).toBe(newDraft);
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
    expect(result.current.progress).toBeNull();
  });
});

// B660 / FR-07: 世界を一周する輪郭。
describe('世界を一周する輪郭（B660）', () => {
  const COAST = [C(-150, 62), C(-90, 55), C(-30, 66), C(30, 50), C(90, 64), C(150, 58)];
  const drawing = (points: readonly ReturnType<typeof C>[]) => {
    const rendered = renderHook(() => useAddTool(makeOptions(() => committed)));
    act(() => rendered.result.current.start(ADD_TOOL_KIND.Face));
    for (const point of points) act(() => rendered.result.current.placeAt(point));
    return rendered.result;
  };

  it.each([
    ['緯度がそろった輪', [C(-150, -70), C(-90, -70), C(-30, -70), C(30, -70), C(90, -70), C(150, -70)], 'south'],
    ['緯度が上下する輪', COAST, 'north'],
  ])('%s: 一周の輪郭として素性の入力へ進む', (_name, points, circlingSide) => {
    const result = drawing(points);
    act(() => result.current.completeShape());
    expect(result.current.message).toBeNull();
    expect(result.current.draft).toMatchObject({ circlingSide });
  });

  it('1 点を一周と決め、反対側にして確定できる', () => {
    const result = drawing([C(20, -60)]);
    expect(result.current.canComplete).toBe(false);
    act(() => result.current.circleWorld());
    expect(result.current.canComplete).toBe(true);
    act(() => result.current.flipLandSide());
    act(() => result.current.completeShape());
    expect(result.current.draft).toMatchObject({ circlingSide: 'north', vertices: [{ coordinate: C(20, -60) }] });
  });

  it('経度が同じ 2 点は、一周と決めずに理由を出す。点を動かすまで消さない', () => {
    const result = drawing([C(20, 40), C(20, 60)]);
    act(() => result.current.circleWorld());
    expect(result.current.message).toBe(ADD_STRINGS.sameLongitudeRefused);
    expect(result.current.canComplete).toBe(false);
    act(() => result.current.preview(C(30, 30)));
    expect(result.current.message).toBe(ADD_STRINGS.sameLongitudeRefused);
  });

  it('極に置いた 1 点は一周の輪郭にできず、理由を出して作図に留まる', () => {
    const result = drawing([C(-30, 90)]);
    act(() => result.current.circleWorld());
    expect(result.current.message).toBe(ADD_STRINGS.polePointRefused);
    expect(result.current.phase).toBe(ADD_PHASE.Drawing);
  });

  it('一周した輪の最初の点へ戻って押しても、点は増えない。吸着を切って押せば増える', () => {
    const result = drawing(COAST);
    act(() => result.current.preview(C(-149, 61), false, 2));
    expect(result.current.session?.preview).toEqual(C(210, 62));
    act(() => result.current.placeAt(C(-149, 61), false, 2));
    expect(result.current.session?.vertices).toHaveLength(COAST.length);
    act(() => result.current.placeAt(C(-149, 61), true, 2));
    expect(result.current.session?.vertices).toHaveLength(COAST.length + 1);
  });

  it('地図の下端まで下ろして、下端の行を途中の点で戻る面は、素性の入力へ進む', () => {
    const { result } = renderHook(() => useAddTool(makeOptions(() => committed)));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    for (const point of [
      C(-180, -70), C(-90, -70), C(0, -70), C(90, -70), C(179.9, -70),
      C(179.9, -90), C(90, -90), C(0, -90), C(-90, -90), C(-180, -90),
    ]) act(() => result.current.placeAt(point));
    act(() => result.current.completeShape());
    expect(result.current.message).toBeNull();
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
  });
});
