// M7（anchor-write.ts・anchor-series.ts の変異検査）で、既存の検査で落ちなかった境目を固定する。
// 条件を反転する・境の等号を外す変更178件のうち、広い範囲の検査でも落ちなかったものが対象。
import { describe, expect, it } from 'vitest';

import { createAnchorSnapshot } from '../anchor';
import {
  continuousRunOf,
  createAnchorEntry,
  createSeriesResolver,
  hasGapAfter,
  normalizeSeries,
  setEnd,
  validateSeries,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { makeAnchor, makeSnapshot } from '../anchor-series.arbitraries';
import { asFeatureId } from '../ids';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertexStore } from '../vertex';
import { carryIntoLaterAnchors, computeEditedFeatures, STOP_CARRYING } from './anchor-write';

const cal = getCalendar('gregorian');

function entry(idSeed: number, startYear: number, endYear: number | null): AnchorEntry {
  return createAnchorEntry(
    makeAnchor(idSeed, `-${idSeed}`),
    timePointYear(startYear),
    endYear === null ? null : timePointYear(endYear),
  );
}

describe('carryIntoLaterAnchors の境目', () => {
  const series: AnchorSeries = {
    entries: [entry(1, 100, null), entry(2, 200, null), entry(3, 300, null), entry(4, 400, null)],
  };
  const empty = createAnchorSnapshot([], createVertexStore([]));

  it('anchorTime ちょうどに始まる錨は書き換えず、それより後の錨だけを古い順に渡す', () => {
    const seen: number[] = [];
    const out = carryIntoLaterAnchors(series, timePointYear(200), null, cal, (_snap, e) => {
      seen.push(e.start.year);
      return empty;
    });
    expect(seen).toEqual([300, 400]);
    expect(out.entries[1]).toBe(series.entries[1]);
    expect(out.entries[2]!.anchor.snapshot).toBe(empty);
    expect(out.entries[3]!.anchor.snapshot).toBe(empty);
  });

  it('until ちょうどに始まる錨で止め、それ以降は渡さない', () => {
    const seen: number[] = [];
    const out = carryIntoLaterAnchors(series, timePointYear(100), timePointYear(300), cal, (_snap, e) => {
      seen.push(e.start.year);
      return empty;
    });
    expect(seen).toEqual([200]);
    expect(out.entries[2]).toBe(series.entries[2]);
    expect(out.entries[3]).toBe(series.entries[3]);
  });

  it('until が無ければ最後の錨まで渡す', () => {
    const seen: number[] = [];
    carryIntoLaterAnchors(series, timePointYear(100), null, cal, (_snap, e) => {
      seen.push(e.start.year);
      return null;
    });
    expect(seen).toEqual([200, 300, 400]);
  });

  it('STOP_CARRYING を返した錨から先へは渡さず、その錨も変えない', () => {
    const seen: number[] = [];
    const out = carryIntoLaterAnchors(series, timePointYear(100), null, cal, (_snap, e) => {
      seen.push(e.start.year);
      return e.start.year === 300 ? STOP_CARRYING : empty;
    });
    expect(seen).toEqual([200, 300]);
    expect(out.entries[1]!.anchor.snapshot).toBe(empty);
    expect(out.entries[2]).toBe(series.entries[2]);
    expect(out.entries[3]).toBe(series.entries[3]);
  });

  it('null を返した錨は変えずに次へ進む', () => {
    const out = carryIntoLaterAnchors(series, timePointYear(100), null, cal, (_snap, e) =>
      e.start.year === 300 ? null : empty,
    );
    expect(out.entries[1]!.anchor.snapshot).toBe(empty);
    expect(out.entries[2]).toBe(series.entries[2]);
    expect(out.entries[3]!.anchor.snapshot).toBe(empty);
  });

  it('どの錨も変わらなければ同じ系列をそのまま返す', () => {
    const out = carryIntoLaterAnchors(series, timePointYear(100), null, cal, () => null);
    expect(out).toBe(series);
  });
});

describe('computeEditedFeatures の削除', () => {
  it('after が無ければ対象の地物だけを落とし、ほかの地物を残す', () => {
    const features = makeSnapshot(1).features;
    const other = makeSnapshot(2).features;
    const base = [...features, ...other];
    const out = computeEditedFeatures(base, asFeatureId('f-1'), undefined);
    expect(out.map((f) => f.id)).toEqual([asFeatureId('f-2')]);
  });
});

describe('anchor-series の境目', () => {
  it('validateSeries は開始が同じ錨の並びを INV-1 として挙げる', () => {
    const bad: AnchorSeries = { entries: [entry(1, 100, null), entry(2, 100, null)] };
    const res = validateSeries(bad, cal);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.violations.some((v) => v.invariant === 'INV-1')).toBe(true);
  });

  it('normalizeSeries は終わりが開始と同じ錨を落とす', () => {
    const out = normalizeSeries([entry(1, 100, 100), entry(2, 200, null)], cal);
    expect(out.entries.map((e) => e.start.year)).toEqual([200]);
  });

  it('normalizeSeries は全部が退化した入力ではいちばん古い錨を終わり無しで残す', () => {
    const out = normalizeSeries([entry(1, 100, 100)], cal);
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]!.start.year).toBe(100);
    expect(out.entries[0]!.end).toBeNull();
  });

  it('hasGapAfter は最後の錨と範囲の外では途切れなしを返す', () => {
    const entries = [entry(1, 100, 150), entry(2, 200, null)];
    expect(hasGapAfter(entries, 1, cal)).toBe(false);
    expect(hasGapAfter(entries, 2, cal)).toBe(false);
    expect(hasGapAfter(entries, -1, cal)).toBe(false);
  });

  it('continuousRunOf は最後の錨まで続く記録の範囲を返す', () => {
    const entries = [entry(1, 100, null), entry(2, 200, null), entry(3, 300, null)];
    expect(continuousRunOf(entries, 0, cal)).toEqual({ first: 0, last: 2 });
    expect(continuousRunOf(entries, 2, cal)).toEqual({ first: 0, last: 2 });
  });

  it('setEnd は次の錨の開始ちょうどの終わりを許す', () => {
    const s: AnchorSeries = { entries: [entry(1, 100, null), entry(2, 200, null)] };
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(200), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.series.entries).toHaveLength(2);
      expect(r.series.entries[0]!.end?.year).toBe(200);
    }
  });

  it('createSeriesResolver は短い系列の entries を凍結しない', () => {
    const s: AnchorSeries = { entries: [entry(1, 100, null), entry(2, 200, null)] };
    createSeriesResolver(s, cal);
    expect(Object.isFrozen(s.entries)).toBe(false);
  });
});
