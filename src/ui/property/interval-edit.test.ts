// U32 pure-logic tests: 存続期間 rejection messaging (FR-70 / 教訓 5.26 / 5.29).
//
// The comparison messages must be GRANULARITY-NEUTRAL now that start/end can carry
// month/day (a day-level violation like 500年3月15日 vs 500年3月10日 must read correctly,
// not「開始年/終了年」). The `invalidTime` case must delegate to the SAME月日範囲
// メッセージ the input surfaces (ymdErrorMessage) so the range text has one source.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchorSnapshot, createAnchor } from '../../domain/anchor';
import {
  createAnchorEntry,
  resolveAt,
  type AnchorEntry,
  type AnchorSeries,
  type RejectReason,
} from '../../domain/anchor-series';
import { anchorSeriesArb, makeAnchor } from '../../domain/anchor-series.arbitraries';
import { asAnchorId, asFeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  KEEP_REPAIR_OPTIONS,
  REPAIR_OPTION,
  checkConsistency,
  repairOptionsFor,
} from '../../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, pointFeature } from '../../domain/persistence/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { formatTimePoint } from '../timeline/time-display';
import { ymdErrorMessage } from '../timeline/ymd-draft';

import { endHereTargetOf, intervalRejectionMessage } from './interval-edit';
import { PROPERTY_STRINGS } from './messages';

const PREFIX = PROPERTY_STRINGS.intervalEditFailedPrefix;

describe('intervalRejectionMessage (FR-70)', () => {
  const reasons: readonly RejectReason[] = [
    { code: 'wouldBeEmpty' },
    { code: 'anchorNotFound', id: asAnchorId('x') },
    { code: 'endNotAfterStart' },
    { code: 'endBeyondNextEnd' },
    { code: 'startNotBeforeEnd' },
    { code: 'invalidTime', error: 'month-out-of-range' },
  ];

  it('maps every reason to a non-empty prefixed 日本語 message (網羅)', () => {
    for (const r of reasons) {
      const m = intervalRejectionMessage(r);
      expect(m.startsWith(PREFIX)).toBe(true);
      expect(m.length).toBeGreaterThan(PREFIX.length);
    }
  });

  it('comparison messages are granularity-neutral (no 「年」 wording, so月日でも正しい)', () => {
    // Post-FR-70 these must NOT re-introduce a year-only phrasing.
    const end = intervalRejectionMessage({ code: 'endNotAfterStart' });
    expect(end).not.toContain('開始年');
    expect(end).not.toContain('終了年');
    expect(end).toContain('終了は開始より後');

    const start = intervalRejectionMessage({ code: 'startNotBeforeEnd' });
    expect(start).not.toContain('終了年');
    expect(start).toContain('開始はこの錨の終了より前');

    const beyond = intervalRejectionMessage({ code: 'endBeyondNextEnd' });
    expect(beyond).toContain('終了は次の錨の開始より前');
  });

  it('invalidTime delegates to ymdErrorMessage (単一真実源: 月日範囲メッセージ)', () => {
    for (const error of ['month-out-of-range', 'day-out-of-range', 'year-out-of-range'] as const) {
      expect(intervalRejectionMessage({ code: 'invalidTime', error })).toBe(
        `${PREFIX}${ymdErrorMessage(error)}`,
      );
    }
  });
});

// --- 「この年に終わったことにする」が終わりを打つ錨（教訓 §5.44） -----------------------------
//
// 確定（App.tsx の commitEndHere）は、押す前の板と状態行が数える `planEnding` と同じ錨へ終わりを
// 打たなければならない。`planEnding` は `resolveAt` で引く。確定の側が自分で配列を後ろから探して
// いたので、並んでいない系列では別の錨を、終わった後・途切れの中の年では終わった錨を渡していた。

const greg = getCalendar('gregorian');

function entry(seed: number, start: number, end: number | null = null): AnchorEntry {
  return createAnchorEntry(makeAnchor(seed), timePointYear(start), end === null ? null : timePointYear(end));
}

describe('endHereTargetOf は resolveAt と同じ錨を選ぶ（教訓 §5.44）', () => {
  it('並んでいない系列（始まりが 100・0・200）の 150 年は、始まりが 100 の錨', () => {
    const series: AnchorSeries = { entries: [entry(1, 100), entry(2, 0), entry(3, 200)] };
    const target = endHereTargetOf(series, timePointYear(150), greg);
    const expected = resolveAt(series, timePointYear(150), greg);
    expect(expected.kind).toBe('present');
    expect(target.kind).toBe('present');
    if (target.kind === 'present' && expected.kind === 'present') {
      expect(target.entry).toBe(expected.entry);
      expect(target.entry.start).toEqual(timePointYear(100));
    }
  });

  it('終わった後・途切れの中の年には錨を渡さず、その年にはもう存在しないと言う', () => {
    // 100〜150 年に居て、200 年から再び現れる。170 年は途切れの中、並んだ系列。
    const series: AnchorSeries = { entries: [entry(1, 100, 150), entry(2, 200)] };
    expect(resolveAt(series, timePointYear(170), greg).kind).toBe('absent');
    expect(endHereTargetOf(series, timePointYear(170), greg)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(timePointYear(170))),
    });
    // 終わりの年そのもの（終わりは含まない）も同じ。
    expect(endHereTargetOf(series, timePointYear(150), greg).kind).toBe('refused');
  });

  it('始まる前の年は、いちばん早い始まりの年を言う（並んでいない系列でも）', () => {
    const sorted: AnchorSeries = { entries: [entry(1, 100), entry(2, 200)] };
    const unsorted: AnchorSeries = { entries: [entry(2, 200), entry(1, 100)] };
    const want = {
      kind: 'refused',
      message: PROPERTY_STRINGS.notYetState(formatTimePoint(timePointYear(100))),
    };
    expect(endHereTargetOf(sorted, timePointYear(50), greg)).toEqual(want);
    expect(endHereTargetOf(unsorted, timePointYear(50), greg)).toEqual(want);
  });

  it('どんな系列を並べ替えても、resolveAt が錨を返す年だけ同じ錨を返す', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(greg),
        fc.array(fc.integer({ min: -500, max: 500 }), { minLength: 1, maxLength: 8 }),
        fc.array(fc.nat(), { minLength: 32, maxLength: 32 }),
        (sorted, years, swaps) => {
          const arr = [...sorted.entries];
          for (let i = arr.length - 1; i > 0; i--) {
            const j = swaps[i % swaps.length]! % (i + 1);
            [arr[i], arr[j]] = [arr[j]!, arr[i]!];
          }
          for (const series of [sorted, { entries: arr }]) {
            for (const year of years) {
              const at = timePointYear(year);
              const expected = resolveAt(series, at, greg);
              const target = endHereTargetOf(series, at, greg);
              expect(target.kind).toBe(expected.kind === 'present' ? 'present' : 'refused');
              if (target.kind === 'present' && expected.kind === 'present') {
                expect(target.entry).toBe(expected.entry);
              }
            }
          }
        },
      ),
    );
  });

  it('並んでいない系列は、読み込みの検査が時間の矛盾として止め、直し方は並べ直すことだけ（届く入力は無い）', () => {
    const pt = pointFeature('eh-pt', '都市', 10, 10);
    const snap = createAnchorSnapshot([pt.feature], createVertexStore([pt.vertex]));
    const project = {
      histories: [
        {
          featureId: asFeatureId('eh-pt'),
          series: {
            entries: [
              createAnchorEntry(createAnchor(asAnchorId('eh-a1'), snap), timePointYear(100), null),
              createAnchorEntry(createAnchor(asAnchorId('eh-a2'), snap), timePointYear(0), null),
              createAnchorEntry(createAnchor(asAnchorId('eh-a3'), snap), timePointYear(200), null),
            ],
          },
        },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const conflicts = checkConsistency(project, CAL).inconsistencies.filter(
      (inc) => inc.kind === INCONSISTENCY.TimeConflict,
    );
    expect(conflicts.map((inc) => inc.detail)).toContain('INV-1');
    for (const inc of conflicts) {
      const options = repairOptionsFor(inc).map((o) => o.id);
      expect(options).toEqual([REPAIR_OPTION.NormalizeSeries]);
      expect(options.some((id) => KEEP_REPAIR_OPTIONS.has(id))).toBe(false);
    }
  });
});
