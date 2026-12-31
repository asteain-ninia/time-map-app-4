/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  PROCESS_STATUS,
  type Conflict,
  type ConflictsPendingResult,
} from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { intersection } from '../../domain/geometry/boolean-ops';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';

import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { ConflictResolutionModal, type ConflictMapSettings } from './ConflictResolutionModal';
import type { ConflictShapes } from './preview';
import { PREVIEW_STRINGS, THIN_OVERLAP_STRINGS } from './strings';

const COUNTRY = asFeatureId('country');
const BAY = asFeatureId('bay');

type LonLat = readonly [number, number];
const shape = (points: readonly LonLat[]): GeoMultiPolygon => [[points.map(([lon, lat]) => createCoordinate(lon, lat))]];

const BUMP = 0.00005;
const THIN = {
  overlap: shape([[10, 10], [20, 10], [15, 10 + BUMP]]),
  a: shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, 10 + BUMP], [10, 10], [10, 30], [0, 30]]),
  b: shape([[10, 10], [20, 10], [20, 30], [10, 30]]),
};
const WIDE = {
  overlap: shape([[10, 5], [20, 5], [20, 10], [10, 10]]),
  a: shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]]),
  b: shape([[10, 5], [20, 5], [20, 30], [10, 30]]),
};
type Case = typeof THIN;

function conflictOf(id: string, overlap: GeoMultiPolygon, sameName?: string): Conflict {
  return {
    id,
    kind: 'terminal-overlap',
    time: { kind: 'point', at: timePointYear(1000) },
    a: { featureId: COUNTRY, displayName: sameName ?? '湾のある国' },
    b: { featureId: BAY, displayName: sameName ?? '湾を埋めた面' },
    overlap,
  };
}

function open(
  rows: readonly (readonly [string, Case])[],
  props: {
    mapSettings?: ConflictMapSettings;
    drawnFeatureId?: FeatureId;
    colors?: Record<string, string>;
    repair?: boolean;
    sameName?: string;
  } = {},
): void {
  const byId = new Map(rows);
  const pending: ConflictsPendingResult<unknown> = {
    status: PROCESS_STATUS.ConflictsPending,
    conflicts: rows.map(([id, c]) => conflictOf(id, c.overlap, props.sameName)),
    trialState: {},
  };
  const shapesFor = (c: Conflict): ConflictShapes => ({
    aFeatureId: c.a.featureId,
    aShape: byId.get(c.id)!.a,
    bFeatureId: c.b.featureId,
    bShape: byId.get(c.id)!.b,
  });
  const { colors } = props;
  render(
    <ConflictResolutionModal<unknown>
      pending={pending}
      applyResolutionsWithProgress={() => {}}
      shapesFor={shapesFor}
      showGuide={false}
      repair={props.repair}
      mapSettings={props.mapSettings ?? DEFAULT_PROJECT_SETTINGS}
      drawnFeatureId={props.drawnFeatureId}
      {...(colors === undefined ? {} : { colorFor: (_c: Conflict, fid: FeatureId) => colors[String(fid)] })}
    />,
  );
}

const note = (): HTMLElement | null => screen.queryByRole('group', { name: THIN_OVERLAP_STRINGS.groupLabel });

describe('見えない細さの重なりの説明', () => {
  it('細い重なりでは、幅の知らせと拡大図を、選んでいる行の中に出す', () => {
    open([['c1', THIN]]);
    const group = note()!;
    expect(screen.getByTestId('conflict-row-c1')).toContainElement(group);
    // 幅は、縮尺の表示と同じ出し方（1 km 未満は m）。緯度 0.00005 度は約 5.57 m。
    expect(screen.getByTestId('conflict-thin-notice')).toHaveTextContent(
      THIN_OVERLAP_STRINGS.noticeSubpixel('5.57 m') + THIN_OVERLAP_STRINGS.atMaxZoomSubpixel,
    );
    const figure = within(group).getByRole('img', { name: THIN_OVERLAP_STRINGS.figureLabel });
    expect(figure).toHaveAttribute('width', '200');
    expect(screen.getByTestId('conflict-thin-stretched')).toHaveTextContent(THIN_OVERLAP_STRINGS.figureStretched('60,000'));
    for (const id of ['conflict-thin-a', 'conflict-thin-b', 'conflict-thin-overlap']) {
      expect(within(figure).getByTestId(id).getAttribute('d')).toMatch(/^M/);
    }
    expect(screen.getByTestId('conflict-legend')).toBeInTheDocument();
    expect(screen.getByText(PREVIEW_STRINGS.chooseFirst)).toBeInTheDocument();
  });

  it('図は 2 件を地図の塗り色で塗り、凡例に名前を添える', () => {
    open([['c1', THIN]], { colors: { country: '#f3e9c6', bay: '#27364d' } });
    expect(screen.getByTestId('conflict-thin-a')).toHaveAttribute('fill', '#f3e9c6');
    expect(screen.getByTestId('conflict-thin-b')).toHaveAttribute('fill', '#27364d');
    const legend = screen.getByTestId('conflict-thin-legend');
    expect(legend).toHaveTextContent('湾のある国');
    expect(legend).toHaveTextContent('湾を埋めた面');
    expect(legend).toHaveTextContent(THIN_OVERLAP_STRINGS.legendOverlap);
    expect(screen.queryByTestId('conflict-thin-tag')).toBeNull();
  });

  it('2 件の色が同じなら、図と凡例に、一覧と同じ番号札を付ける', () => {
    open([['c1', THIN]], { colors: { country: '#888888', bay: '#888888' } });
    expect(screen.getAllByTestId('conflict-thin-tag').map((t) => t.textContent)).toEqual(['①', '②']);
    expect(screen.getByTestId('conflict-thin-legend')).toHaveTextContent('①湾のある国');
    expect(screen.getByTestId('conflict-thin-legend')).toHaveTextContent('②湾を埋めた面');
  });

  it('2 件の名前が同じなら、色が違っても、図と凡例に番号札を付ける（B1511）', () => {
    open([['c1', THIN]], { colors: { country: '#f3e9c6', bay: '#27364d' }, sameName: '???州' });
    expect(screen.getAllByTestId('conflict-thin-tag').map((t) => t.textContent)).toEqual(['①', '②']);
    expect(screen.getByTestId('conflict-thin-legend')).toHaveTextContent('①???州');
    expect(screen.getByTestId('conflict-thin-legend')).toHaveTextContent('②???州');
  });

  it('地図の塗り色が渡らないとき（読み込みの修復）は、決まった 2 色で塗り分ける', () => {
    open([['c1', THIN]], { repair: true });
    const fills = ['conflict-thin-a', 'conflict-thin-b'].map((id) => screen.getByTestId(id).getAttribute('fill'));
    expect(new Set(fills).size).toBe(2);
    expect(screen.queryByTestId('conflict-thin-skip-hint')).toBeNull();
  });

  it('小さい地図で 1px 以上あっても輪郭線に隠れる幅なら、1 ピクセルより細いとは言わない', () => {
    const bump = 0.2;
    const underOutline: Case = {
      overlap: shape([[10, 10], [20, 10], [15, 10 + bump]]),
      a: shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, 10 + bump], [10, 10], [10, 30], [0, 30]]),
      b: THIN.b,
    };
    open([['c1', underOutline]]);
    expect(screen.getByTestId('conflict-thin-notice').textContent).toBe(
      THIN_OVERLAP_STRINGS.noticeUnderOutline('22.26 km') + THIN_OVERLAP_STRINGS.atMaxZoomVisible,
    );
  });

  it('地図を拡大すれば見える太さなら、そう言う', () => {
    // 倍率の上限が 1 度あたり 1,000,000px なら、0.00005 度は 50px に見える。
    open([['c1', THIN]], { mapSettings: { ...DEFAULT_PROJECT_SETTINGS, zoomMax: 1_000_000 } });
    expect(screen.getByTestId('conflict-thin-notice').textContent).toBe(
      THIN_OVERLAP_STRINGS.noticeSubpixel('5.57 m') + THIN_OVERLAP_STRINGS.atMaxZoomVisible,
    );
  });

  it('描いている面が頂点を飛ばしたと分かるときだけ、飛ばした頂点の印と直し方を出す', () => {
    open([['c1', THIN]], { drawnFeatureId: BAY });
    expect(screen.getByTestId('conflict-thin-skip-hint')).toHaveTextContent(
      THIN_OVERLAP_STRINGS.skipHint('湾を埋めた面', '湾のある国', 1),
    );
    expect(screen.getAllByTestId('conflict-thin-skipped-vertex')).toHaveLength(1);
    expect(screen.getByTestId('conflict-thin-legend-skipped')).toHaveTextContent(THIN_OVERLAP_STRINGS.legendSkipped);
    expect(screen.getAllByTestId('conflict-thin-vertex')).toHaveLength(2);
  });

  it.each([
    ['描いている面が渡らない', undefined],
    ['描いている面が、頂点を飛ばされた側', COUNTRY],
  ])('%s ときは、直し方を出さない', (_name, drawnFeatureId) => {
    open([['c1', THIN]], drawnFeatureId === undefined ? {} : { drawnFeatureId });
    expect(note()).toBeInTheDocument();
    expect(screen.queryByTestId('conflict-thin-skip-hint')).toBeNull();
    expect(screen.queryByTestId('conflict-thin-skipped-vertex')).toBeNull();
    expect(screen.queryByTestId('conflict-thin-legend-skipped')).toBeNull();
    expect(screen.getAllByTestId('conflict-thin-vertex')).toHaveLength(3);
  });

  it('普通の太さの重なりでは、説明を出さない', () => {
    open([['c1', WIDE]], { drawnFeatureId: BAY });
    expect(note()).toBeNull();
    expect(document.querySelector('[data-testid^="conflict-thin"]')).toBeNull();
    expect(screen.getByTestId('conflict-legend')).toBeInTheDocument();
  });

  it('外周の幅が細くても穴のある重なりは、説明を出さずに今までどおり残す側を選べる', () => {
    const aOuter = shape([[0, 0], [30, 0], [30, 0.01], [0, 0.01]]);
    const aHole = shape([[10, 0.004], [10, 0.006], [20, 0.006], [20, 0.004]]);
    const a: GeoMultiPolygon = [[aOuter[0]![0]!, aHole[0]![0]!]];
    const b = shape([[9.9999, 0.0039], [20.0001, 0.0039], [20.0001, 0.0061], [9.9999, 0.0061]]);
    const result = intersection(a, b);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('重なりの計算が成立しない');
    expect(result.result).toHaveLength(1);
    expect(result.result[0]).toHaveLength(2);
    open([['c1', { a, b, overlap: result.result }]]);
    expect(note()).toBeNull();
    expect(screen.getByTestId('conflict-legend')).toBeInTheDocument();
    expect(screen.getByText(PREVIEW_STRINGS.chooseFirst)).toBeInTheDocument();
    for (const id of ['policy-c1-country', 'policy-c1-bay']) {
      fireEvent.click(screen.getByTestId(id));
      expect(note()).toBeNull();
      expect(screen.getByTestId('conflict-apply')).toBeEnabled();
    }
  });

  it('一覧で選んでいる重なりに合わせて、説明を出したり消したりする', () => {
    open([['wide', WIDE], ['thin', THIN]]);
    expect(note()).toBeNull();
    fireEvent.click(screen.getByTestId('conflict-row-select-thin'));
    expect(screen.getByTestId('conflict-row-thin')).toContainElement(screen.getByTestId('conflict-thin-thin'));
    fireEvent.click(screen.getByTestId('conflict-row-select-wide'));
    expect(note()).toBeNull();
  });

  it('残す側を選んでも、説明は残る', () => {
    open([['c1', THIN]]);
    fireEvent.click(screen.getByTestId('policy-c1-country'));
    expect(note()).toBeInTheDocument();
    expect(screen.getByTestId('conflict-apply')).toBeEnabled();
  });
});
