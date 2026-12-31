// 増分 8E（N-18）: 重なり解決の呼び名は **内部 ID を決して出さない**。
//
// 名前があれば名前、空なら「名前のない面（1500年に作成）」。作成の年は、自分の歴史の錨のうち
// その地物を載せたいちばん早い錨の開始。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  type Feature,
} from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { createdAtOf, participantDisplayName } from './participant-name';
import { PARTICIPANT_NAME_STRINGS } from './strings';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function leaf(id: string, name: string): Feature {
  const ring = createTerritoryRing(asRingId(`r-${id}`), [
    asVertexId(`${id}-0`),
    asVertexId(`${id}-1`),
    asVertexId(`${id}-2`),
  ]);
  return createLeafFeature(asFeatureId(id), createBasicAttributes(name, 0, 0), color, createShape([ring]));
}

function history(ownerId: string, entries: readonly [number, readonly Feature[]][]): FeatureHistory {
  return {
    featureId: asFeatureId(ownerId),
    series: normalizeSeries(
      entries.map(([year, features], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`a-${ownerId}-${String(i)}`),
            createAnchorSnapshot(features, createVertexStore([])),
          ),
          timePointYear(year),
        ),
      ),
      calendar,
    ),
  };
}

describe('participantDisplayName — 内部 ID を出さない（N-18）', () => {
  it('名前があれば名前をそのまま出す', () => {
    expect(participantDisplayName(leaf('f-5-4', 'アルラーク国'), timePointYear(1200))).toBe(
      'アルラーク国',
    );
  });

  it('名前が空なら「名前のない面（1500年に作成）」で、id は含まない', () => {
    const label = participantDisplayName(leaf('f-5-4', ''), timePointYear(1500));
    expect(label).toBe('名前のない面（1500年に作成）');
    expect(label).not.toContain('f-5-4');
  });

  it('見えない文字だけの名前も「名前なし」と読む', () => {
    expect(participantDisplayName(leaf('f-1', '​ ​'), timePointYear(800))).toBe(
      '名前のない面（800年に作成）',
    );
  });

  it('紀元前の年も同じ書き方で出す', () => {
    expect(participantDisplayName(leaf('f-1', ''), timePointYear(-300))).toBe(
      '名前のない面（紀元前300年に作成）',
    );
  });

  it('作成の年が分からなければ年を添えない（id へは落とさない）', () => {
    expect(participantDisplayName(leaf('f-9', ''), undefined)).toBe(
      PARTICIPANT_NAME_STRINGS.unnamed('面'),
    );
  });

  it('面以外の種類でも、その種類の語で呼ぶ', () => {
    const line = createLineFeature(
      asFeatureId('l-1'),
      createBasicAttributes('', 0, 0),
      pointLineColorOf(color),
      [asVertexId('a'), asVertexId('b')],
    );
    expect(participantDisplayName(line, timePointYear(10))).toBe('名前のない線（10年に作成）');
    const agg = createAggregateFeature(
      asFeatureId('g-1'),
      createBasicAttributes('', 0, 0),
      color,
    );
    // 集約地物も「面」と呼ぶ（取り込みで 8D の修復ダイアログの呼び方とそろえた。B83）。
    expect(participantDisplayName(agg, timePointYear(10))).toBe('名前のない面（10年に作成）');
  });

  it('名前の欄が内部 ID と同じなら名前と見なさない（取り込みで 8D の規則とそろえた）', () => {
    expect(participantDisplayName(leaf('f-7', 'f-7'), timePointYear(1500))).toBe(
      '名前のない面（1500年に作成）',
    );
  });
});

describe('createdAtOf — いちばん早い錨の開始', () => {
  it('自分の系列のいちばん早い錨を返す', () => {
    const f = leaf('f-a', '');
    const h = history('f-a', [
      [1500, [f]],
      [1200, [f]],
    ]);
    expect(createdAtOf([h], asFeatureId('f-a'), calendar)).toEqual(timePointYear(1200));
  });

  it('自分の歴史の錨のうち、その地物を載せていない錨（中身の無い錨）は数えない', () => {
    const f = leaf('f-a', '');
    const h = history('f-a', [
      [1000, []],
      [1300, [f]],
    ]);
    expect(createdAtOf([h], asFeatureId('f-a'), calendar)).toEqual(timePointYear(1300));
  });

  it('自分の歴史の錨が無ければ undefined', () => {
    expect(createdAtOf([], asFeatureId('f-none'), calendar)).toBeUndefined();
  });
});
