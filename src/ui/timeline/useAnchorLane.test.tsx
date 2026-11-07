// 錨レーンの素材（`useAnchorLane`）が、選んだまま年を動かしたときに **いまの年の年表** を見ること
// （B26 の手直し。GPT の審査）。
//
// B26 で年を動かしても選択を保つようになったので、自分の年表を持たない下位領域 C を選んだまま、
// C が存在しない期間をまたいで **別の上位領域の年表に載る年** へ動くことがある。旧版は選んだ瞬間の
// 年で年表を引いたまま（依存に現在時刻が無い）だったので、1200 年に Q の年表に載っている C を、
// レーンは P の年表のまま「終わったもの」と描き、Q の錨へ跳べなかった。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, leafTile } from '../../domain/deletion/fixtures';
import { asFeatureId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { viewFromTimePoints } from '../time/timebar';

import { useAnchorLane } from './useAnchorLane';

const calendar = getCalendar('gregorian');

/** C は 1000〜1100 年は P の年表、1200 年からは Q の年表に載る（どちらも自分の年表は持たない）。 */
function project(): DomainProject {
  const cInP = leafTile('c', 0, 0, 10, 10, 'P');
  const dInP = leafTile('d', 10, 0, 10, 10, 'P');
  const cInQ = leafTile('c', 0, 0, 10, 10, 'Q');
  const eInQ = leafTile('e', 0, 10, 10, 10, 'Q');
  const histories: readonly FeatureHistory[] = [
    {
      featureId: asFeatureId('P'),
      series: {
        entries: [
          {
            anchor: anchorOf(
              'anchor-P-1000',
              [aggregate('P', ['c', 'd']), cInP.feature, dInP.feature],
              [...cInP.vertices, ...dInP.vertices],
            ),
            start: timePointYear(1000),
            end: timePointYear(1100),
          },
        ],
      },
    },
    {
      featureId: asFeatureId('Q'),
      series: {
        entries: [
          {
            anchor: anchorOf(
              'anchor-Q-1200',
              [aggregate('Q', ['c', 'e']), cInQ.feature, eInQ.feature],
              [...cInQ.vertices, ...eInQ.vertices],
            ),
            start: timePointYear(1200),
            end: null,
          },
        ],
      },
    },
  ];
  const root: DomainProject = { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
  return root;
}

describe('useAnchorLane — 選んだまま年を動かしたときの年表', () => {
  it('存在しない期間をまたいで別の上位領域の年表に載る年へ動くと、その年表へ引き直す', () => {
    const root = project();
    const store = createSessionStore<DomainProject>({
      initialDomain: root,
      initial: { activeFeature: asFeatureId('c'), currentTime: timePointYear(1000) },
    });
    const view = viewFromTimePoints(timePointYear(0), timePointYear(2000), 1000, calendar);
    // 合成ルートと同じく、根を引く口は描き直しのあいだ同じ参照（`useCallback`）。
    const getRoot = (): DomainProject => store.getState().domain;
    const { result } = renderHook(() =>
      useAnchorLane(store, view, calendar, timePointYear(0), getRoot),
    );
    const pSeries = root.histories[0]!.series;
    const qSeries = root.histories[1]!.series;
    expect(result.current.governingSeries).toBe(pSeries);
    expect(result.current.ownerName).toBe('agg-P');

    // 存在しない期間では、直前の年表のまま（引き直す相手が無い）。
    act(() => store.getState().setCurrentTime(timePointYear(1150), TIME_CHANGE_SOURCE.NumericJump));
    expect(result.current.governingSeries).toBe(pSeries);

    // Q の年表に載る年へ動くと、Q の年表へ引き直す。
    act(() => store.getState().setCurrentTime(timePointYear(1200), TIME_CHANGE_SOURCE.NumericJump));
    expect(result.current.governingSeries).toBe(qSeries);
    expect(result.current.ownerName).toBe('agg-Q');
    expect(result.current.entries.map((e) => e.start.year)).toEqual([1200]);
  });

  it('同じ年表に載ったまま年を動かしても、素材を作り直さない（再生の 1 コマごとに選り分けない）', () => {
    const root = project();
    const store = createSessionStore<DomainProject>({
      initialDomain: root,
      initial: { activeFeature: asFeatureId('c'), currentTime: timePointYear(1000) },
    });
    const view = viewFromTimePoints(timePointYear(0), timePointYear(2000), 1000, calendar);
    // 合成ルートと同じく、根を引く口は描き直しのあいだ同じ参照（`useCallback`）。
    const getRoot = (): DomainProject => store.getState().domain;
    const { result } = renderHook(() =>
      useAnchorLane(store, view, calendar, timePointYear(0), getRoot),
    );
    const before = result.current.stats().sourceCount;
    act(() => store.getState().setCurrentTime(timePointYear(1050), TIME_CHANGE_SOURCE.Playback));
    act(() => store.getState().setCurrentTime(timePointYear(1150), TIME_CHANGE_SOURCE.Playback));
    expect(result.current.stats().sourceCount).toBe(before);
  });
});
