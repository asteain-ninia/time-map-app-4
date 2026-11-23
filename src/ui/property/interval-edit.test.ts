// U32 pure-logic tests: 存続期間 rejection messaging (FR-70 / 教訓 5.26 / 5.29).
//
// The comparison messages must be GRANULARITY-NEUTRAL now that start/end can carry
// month/day (a day-level violation like 500年3月15日 vs 500年3月10日 must read correctly,
// not「開始年/終了年」). The `invalidTime` case must delegate to the SAME月日範囲
// メッセージ the input surfaces (ymdErrorMessage) so the range text has one source.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { planEnding } from '../../domain/affiliation/interval-edit';
import { createAnchorSnapshot, createAnchor } from '../../domain/anchor';
import {
  createAnchorEntry,
  resolveAt,
  type AnchorEntry,
  type AnchorSeries,
  type RejectReason,
} from '../../domain/anchor-series';
import { anchorSeriesArb, makeAnchor } from '../../domain/anchor-series.arbitraries';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { asAnchorId, asFeatureId, type FeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  KEEP_REPAIR_OPTIONS,
  REPAIR_OPTION,
  checkConsistency,
  repairOptionsFor,
} from '../../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, pointFeature } from '../../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { featureByIdAt } from '../live-lookup';
import { formatTimePoint } from '../timeline/time-display';
import { ymdErrorMessage } from '../timeline/ymd-draft';

import { runEndHereGuarded } from './end-here-guard';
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

/** 系列 1 本だけの世界（ほかの地物の記録には居ない）で、`year` 年に終わりを打つ錨を引く。 */
function targetOf(series: AnchorSeries, year: number): ReturnType<typeof endHereTargetOf> {
  const history: FeatureHistory = { featureId: fid('own'), series };
  const root: DomainProject = { histories: [history], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
  return endHereTargetOf(root, history, timePointYear(year), greg);
}

const goneAt = (year: number): string =>
  PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(timePointYear(year)));
const notYetFrom = (year: number): string => PROPERTY_STRINGS.notYetState(formatTimePoint(timePointYear(year)));
const inOtherRecordAt = (year: number): string =>
  PROPERTY_STRINGS.endHereInOtherRecord(formatTimePoint(timePointYear(year)));

describe('endHereTargetOf は resolveAt と同じ錨を選ぶ（教訓 §5.44）', () => {
  it('並んでいない系列（始まりが 100・0・200）の 150 年は、始まりが 100 の錨', () => {
    const series: AnchorSeries = { entries: [entry(1, 100), entry(2, 0), entry(3, 200)] };
    const target = targetOf(series, 150);
    const expected = resolveAt(series, timePointYear(150), greg);
    expect(expected.kind).toBe('present');
    expect(target.kind).toBe('present');
    if (target.kind === 'present' && expected.kind === 'present') {
      expect(target.entry).toBe(expected.entry);
      expect(target.entry.start).toEqual(timePointYear(100));
    }
  });

  it('途切れの中の年には錨を渡さず、その年にはもう存在しないと言う', () => {
    // 100〜150 年に居て、200 年から再び現れる。170 年は途切れの中、並んだ系列。
    const series: AnchorSeries = { entries: [entry(1, 100, 150), entry(2, 200)] };
    expect(resolveAt(series, timePointYear(170), greg).kind).toBe('absent');
    expect(targetOf(series, 170)).toEqual({ kind: 'refused', message: goneAt(170) });
    // 終わりの年そのもの（終わりは含まない）も同じ。
    expect(targetOf(series, 150)).toEqual({ kind: 'refused', message: goneAt(150) });
  });

  it('終わった後の年（最後の錨が 150 年で終わり、後の錨が無い）は、その年にはもう存在しないと言う', () => {
    const series: AnchorSeries = { entries: [entry(1, 100, 150)] };
    expect(targetOf(series, 170)).toEqual({ kind: 'refused', message: goneAt(170) });
  });

  it('始まる前の年は、いちばん早い始まりの年を言う（並んでいない系列でも）', () => {
    const sorted: AnchorSeries = { entries: [entry(1, 100), entry(2, 200)] };
    const unsorted: AnchorSeries = { entries: [entry(2, 200), entry(1, 100)] };
    const want = { kind: 'refused', message: notYetFrom(100) };
    expect(targetOf(sorted, 50)).toEqual(want);
    expect(targetOf(unsorted, 50)).toEqual(want);
  });

  it('空の系列は、自分の歴史を持たない地物と同じ文（読み込みの検査が空の系列を止める）', () => {
    const empty: AnchorSeries = { entries: [] };
    expect(targetOf(empty, 170)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereNoOwnSeriesUnnamed,
    });
    const project: DomainProject = {
      histories: [{ featureId: fid('own'), series: empty }],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    expect(checkConsistency(project, CAL).inconsistencies.map((inc) => inc.detail)).toContain('INV-5');
  });

  it('どんな系列を並べ替えても、resolveAt が錨を返す年だけ同じ錨を返し、断るときの文も決まる', () => {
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
          // 生成される系列は並んでいるので、いちばん早い始まりは先頭の錨の年（本体と同じ最小値探しを
          // テストに書かない。書くと同じ誤りを一緒に通す）。
          const firstYear = sorted.entries[0]!.start.year;
          for (const series of [sorted, { entries: arr }]) {
            for (const year of years) {
              const expected = resolveAt(series, timePointYear(year), greg);
              const target = targetOf(series, year);
              if (expected.kind === 'present') {
                expect(target.kind).toBe('present');
                if (target.kind === 'present') expect(target.entry).toBe(expected.entry);
              } else {
                expect(target).toEqual({
                  kind: 'refused',
                  message: year < firstYear ? notYetFrom(firstYear) : goneAt(year),
                });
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

// --- 自分の系列が途切れている年に、ほかの地物の記録の中に居る地物 -----------------------------
//
// 地物 a の自分の系列に効いている錨が無い年でも、上位領域 P の錨が a を載せていれば、その年の地図と
// 素性欄には a が出る。そこで押された「この年に終わったことにする」を、確定が自分の系列だけを見て
// 「もう存在しない」「200年から始まります」と断っていた（事実と違う）。

/** a の自分の系列は `ownSpans`。P の錨が [150, 200) に a を下位領域として載せる。 */
function lodgedProject(ownSpans: ReadonlyArray<readonly [number, number | null]>): DomainProject {
  const top = leafTile('a', 0, 0, 10, 10);
  const child = leafTile('a', 0, 0, 10, 10, 'P');
  return {
    histories: [
      {
        featureId: fid('a'),
        series: {
          entries: ownSpans.map(([start, end]) => ({
            anchor: anchorOf(`anchor-a-${String(start)}`, [top.feature], top.vertices),
            start: timePointYear(start),
            end: end === null ? null : timePointYear(end),
          })),
        },
      },
      {
        featureId: fid('P'),
        series: {
          entries: [
            {
              anchor: anchorOf('anchor-P-150', [aggregate('P', ['a']), child.feature], child.vertices),
              start: timePointYear(150),
              end: timePointYear(200),
            },
          ],
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

/** 素性欄に打ちかけがあるか（あれば打ちかけの板で聞き、答えた後に押した年の地物の有無を見直す）。 */
type DraftState = 'no-draft' | 'draft-answered';

/**
 * 素性欄のボタンから状態行までを、App（`endFeatureHere` → `runEndHereGuarded` → `endFeatureHereCore` →
 * `commitEndHere`）と同じ部品でつなぐ（App を描かずに確かめる。教訓 §5.41）。状態行へ出た文を返す。
 * `existsAt` は入口が使う関数を差し替えて、番人を本当に通っているかを確かめるときだけ渡す。
 */
function pressEndHere(
  root: DomainProject,
  featureId: FeatureId,
  year: number,
  draft: DraftState,
  existsAt: (id: FeatureId, t: TimePoint) => boolean = (id, t) => featureByIdAt(root, t, id) !== undefined,
): string[] {
  const status: string[] = [];
  const at = timePointYear(year);
  // endFeatureHereCore: 押す前の板は planEnding が数える。数えるものが無ければ確定（commitEndHere）へ進む。
  const core = (id: FeatureId, t: TimePoint): void => {
    expect(planEnding(root.histories, id, t, greg)).toBeNull();
    const history = root.histories.find((h) => h.featureId === id)!;
    const target = endHereTargetOf(root, history, t, greg);
    if (target.kind === 'refused') status.push(target.message);
  };
  runEndHereGuarded(
    {
      askBeforeChange: (_id, proceed) => {
        if (draft === 'no-draft') return false;
        proceed();
        return true;
      },
      existsAt,
      run: core,
      refuse: (t) => status.push(PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(t))),
    },
    featureId,
    at,
    () => core(featureId, at),
  );
  return status;
}

const DRAFT_STATES: readonly DraftState[] = ['no-draft', 'draft-answered'];

describe('自分の系列が途切れている年に、ほかの地物の記録の中に居る地物を終わらせようとしたとき', () => {
  it('整合検査はどちらの形も止めない（画面から届く）', () => {
    expect(checkConsistency(lodgedProject([[100, 150], [200, null]]), CAL).inconsistencies).toEqual([]);
    expect(checkConsistency(lodgedProject([[200, null]]), CAL).inconsistencies).toEqual([]);
  });

  it('自分の系列の途切れの中（100〜150 年と 200 年から）の 170 年: 「もう存在しない」と言わない', () => {
    const root = lodgedProject([[100, 150], [200, null]]);
    // その年の地図と素性欄に a は出ている（P の錨の中）。
    expect(featureByIdAt(root, timePointYear(170), fid('a'))?.parentId).toBe(fid('P'));
    for (const draft of DRAFT_STATES) {
      expect(pressEndHere(root, fid('a'), 170, draft)).toEqual([inOtherRecordAt(170)]);
    }
  });

  it('自分の系列の始まる前（200 年から）の 170 年: 「200年から始まります」と言わない', () => {
    const root = lodgedProject([[200, null]]);
    expect(featureByIdAt(root, timePointYear(170), fid('a'))?.parentId).toBe(fid('P'));
    for (const draft of DRAFT_STATES) {
      expect(pressEndHere(root, fid('a'), 170, draft)).toEqual([inOtherRecordAt(170)]);
    }
  });

  it('打ちかけの板に答えた後は、入口の番人（existsAt）を通ってから確定へ進む', () => {
    // 番人が「居ない」と答えれば確定へ進まず、番人の文が出る（番人を通らないテストなら、ここが通らない）。
    const root = lodgedProject([[100, 150], [200, null]]);
    expect(pressEndHere(root, fid('a'), 170, 'draft-answered', () => false)).toEqual([goneAt(170)]);
  });

  it('自分の系列が空でも、ほかの地物の記録の中に居る年は、記録がほかの地物の記録の中にあると言う', () => {
    // 断りの文の順（ほかの地物の記録の中に居るかを、空の系列の文より先に見る）を固定する。
    const root = lodgedProject([]);
    const history = root.histories[0]!;
    expect(endHereTargetOf(root, history, timePointYear(170), greg)).toEqual({
      kind: 'refused',
      message: inOtherRecordAt(170),
    });
  });

  it('どの記録にも居ない年は、今までどおり始まる前・もう存在しないと言う', () => {
    const root = lodgedProject([[100, 150], [300, null]]);
    const history = root.histories[0]!;
    expect(featureByIdAt(root, timePointYear(250), fid('a'))).toBeUndefined();
    expect(endHereTargetOf(root, history, timePointYear(250), greg)).toEqual({
      kind: 'refused',
      message: goneAt(250),
    });
    expect(endHereTargetOf(root, history, timePointYear(50), greg)).toEqual({
      kind: 'refused',
      message: notYetFrom(100),
    });
  });
});
