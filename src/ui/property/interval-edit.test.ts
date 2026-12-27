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
import { FEATURE_KIND } from '../../domain/feature';
import { asAnchorId, asFeatureId, type FeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  KEEP_REPAIR_OPTIONS,
  REPAIR_OPTION,
  autoRepairOnLoad,
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  repairOptionsFor,
} from '../../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, pointFeature } from '../../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { previewAnchorIntervalForRoot } from '../consistency-interval-binding';
import { featureByIdAt } from '../live-lookup';
import { formatTimePoint } from '../timeline/time-display';
import { ymdErrorMessage } from '../timeline/ymd-draft';

import { runEndHereGuarded } from './end-here-guard';
import type { IntervalRejectReason } from './contracts';
import {
  anchorDeleteRefusalMessage,
  buildEndHereIntent,
  endHereTargetOf,
  intervalRejectionMessage,
} from './interval-edit';
import { PROPERTY_STRINGS } from './messages';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';
import { recordedSliceAt } from '../../domain/hierarchy/existence';

const PREFIX = PROPERTY_STRINGS.intervalEditFailedPrefix;

describe('intervalRejectionMessage (FR-70)', () => {
  const reasons: readonly RejectReason[] = [
    { code: 'wouldBeEmpty' },
    { code: 'anchorNotFound', id: asAnchorId('x') },
    { code: 'endNotAfterStart' },
    { code: 'endBeyondNextEnd' },
    { code: 'startCrossesAnchor', side: 'older', anchorStart: timePointYear(1000) },
    { code: 'startCrossesAnchor', side: 'newer', anchorStart: timePointYear(1500) },
    { code: 'startNotBeforeEnd', runEnd: timePointYear(2000) },
    { code: 'invalidTime', error: 'month-out-of-range' },
    { code: 'aggregateWithoutChildren', from: timePointYear(-50) },
    { code: 'parentBelowSelf', at: timePointYear(2500), parentId: asFeatureId('b'), parentName: '乙国' },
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

    const start = intervalRejectionMessage({ code: 'startNotBeforeEnd', runEnd: timePointYearMonthDay(1700, 3, 5) });
    expect(start).not.toContain('終了年');
    expect(start).toContain('開始は1700年3月5日より古くしてください');

    const crosses = intervalRejectionMessage({
      code: 'startCrossesAnchor', side: 'newer', anchorStart: timePointYearMonthDay(1500, 6, 1),
    });
    expect(crosses).not.toContain('開始年');
    expect(crosses).toContain('開始は1500年6月1日より古くしてください');

    const beyond = intervalRejectionMessage({ code: 'endBeyondNextEnd' });
    expect(beyond).toContain('終了は次の歴史の錨の開始より前');
  });

  it('invalidTime delegates to ymdErrorMessage (単一真実源: 月日範囲メッセージ)', () => {
    for (const error of ['month-out-of-range', 'day-out-of-range', 'year-out-of-range'] as const) {
      expect(intervalRejectionMessage({ code: 'invalidTime', error })).toBe(
        `${PREFIX}${ymdErrorMessage(error)}`,
      );
    }
  });

  it('下位領域の無い年へ集約地物の歴史の錨を広げる編集（B74 の直し残し 6-d）は、その最初の年を言う', () => {
    expect(intervalRejectionMessage({ code: 'aggregateWithoutChildren', from: timePointYear(500) })).toBe(
      `${PREFIX}500年からの年にはこの地物の下位領域が存在しないため、集約地物の歴史の錨をその年まで広げられません。下位領域がない年は、末端地物の歴史の錨で表現してください。`,
    );
    expect(
      intervalRejectionMessage({ code: 'aggregateWithoutChildren', from: timePointYearMonthDay(500, 7, 1) }),
    ).toContain('500年7月1日からの年にはこの地物の下位領域が存在しないため、集約地物の歴史の錨を500年7月1日まで広げられません。');
  });

  it('上位領域がこの地物の下に居ることになる編集（B346）は、その最初の年と上位領域の名前を言う', () => {
    const message = intervalRejectionMessage({
      code: 'parentBelowSelf',
      at: timePointYear(2500),
      parentId: asFeatureId('b'),
      parentName: '乙国',
    });
    expect(message).toBe(
      `${PREFIX}${PROPERTY_STRINGS.intervalParentBelowSelf(formatTimePoint(timePointYear(2500)), '乙国')}`,
    );
    expect(message).toContain('2500年');
    expect(message).toContain('「乙国」');
  });
});

describe('anchorDeleteRefusalMessage（歴史の錨を消す前の板を開かずに言う断り）', () => {
  it('確定が必ず断る 3 つの理由は、確定と同じ文を、削除の断りの頭で返す（B914）', () => {
    const reasons: readonly IntervalRejectReason[] = [
      { code: 'deleteChangesNothing', at: timePointYear(500) },
      { code: 'aggregateWithoutChildren', from: timePointYear(500) },
      { code: 'parentBelowSelf', at: timePointYear(2500), parentId: asFeatureId('b'), parentName: '乙国' },
    ];
    for (const r of reasons) {
      expect(anchorDeleteRefusalMessage(r)).toBe(intervalRejectionMessage(r, PROPERTY_STRINGS.anchorDeleteFailedPrefix));
    }
    expect(anchorDeleteRefusalMessage(reasons[1]!)).toMatch(/^歴史の錨を削除できません: 500年からの年には/);
  });

  it('ほかの理由は返さない（板を開き、確定が言う）', () => {
    const reasons: readonly IntervalRejectReason[] = [
      { code: 'wouldBeEmpty' },
      { code: 'anchorNotFound', id: asAnchorId('x') },
      { code: 'noChange' },
      { code: 'leafPeriodShapeUnresolved' },
    ];
    for (const r of reasons) expect(anchorDeleteRefusalMessage(r)).toBeUndefined();
  });
});

// --- 「この年で終了する」が終わりを打つ錨（教訓 §5.44） -----------------------------
//
// 確定（useEndHere.ts の commitEndHere）は、押す前の板と状態行が数える `planEnding` と同じ錨へ終わりを
// 打たなければならない。`planEnding` は `resolveAt` で引く。確定の側が自分で配列を後ろから探して
// いたので、並んでいない系列では別の錨を、終わった後・途切れの中の年では終わった錨を渡していた。

const greg = getCalendar('gregorian');

const OWN = pointFeature('own', 'own', 0, 0);

/** 錨に地物 own を載せる（押せるかは、その年に地物が存在するかで決まる。地物の載っていない錨の年は存在しない）。 */
function carryingOwn(e: AnchorEntry): AnchorEntry {
  return createAnchorEntry(
    createAnchor(e.anchor.id, createAnchorSnapshot([OWN.feature], createVertexStore([OWN.vertex]))),
    e.start,
    e.end,
  );
}

function entry(seed: number, start: number, end: number | null = null): AnchorEntry {
  return carryingOwn(
    createAnchorEntry(makeAnchor(seed), timePointYear(start), end === null ? null : timePointYear(end)),
  );
}

/** 系列 1 本だけの世界で、`year` 年に終わりを打つ錨を引く。 */
function targetOf(series: AnchorSeries, year: number): ReturnType<typeof endHereTargetOf> {
  const history: FeatureHistory = { featureId: fid('own'), series };
  const root: DomainProject = { histories: [history], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
  return endHereTargetOf(root, fid('own'), timePointYear(year), greg);
}

const goneAt = (year: number): string =>
  PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(timePointYear(year)));
const notYetFrom = (year: number): string => PROPERTY_STRINGS.notYetState(formatTimePoint(timePointYear(year)));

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

  it('空の系列と、自分の系列が無い地物は、打つ錨が無いと断る（読み込みの検査が空の系列を止める）', () => {
    const empty: AnchorSeries = { entries: [] };
    expect(targetOf(empty, 170)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereNoOwnSeries,
    });
    const none: DomainProject = { histories: [], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
    expect(endHereTargetOf(none, fid('own'), timePointYear(170), greg)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereNoOwnSeries,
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
        (generated, years, swaps) => {
          const sorted: AnchorSeries = { entries: generated.entries.map(carryingOwn) };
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

// --- 下位領域の「この年で終了する」（B58） ----------------------------------------------
//
// 上位領域 P の歴史の錨の中に下位領域が書かれた形（取り込みの道具が作る形）も、自分の歴史の錨とほかの地物の
// 歴史の錨に分かれた形（B232）も、開く流れ（`autoRepairOnLoad`）が地物ごとの歴史の錨へ揃える。揃えた後は、
// 下位領域で押しても断らず、その下位領域の錨にだけ終わりを打つ（上位領域ごと終わらせない）。

/** P の歴史の錨（1000 年から）に、下位領域 a・b が書かれた形（開く前のファイルの中身）。 */
function nestedFile(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
  return {
    histories: [
      {
        featureId: fid('P'),
        series: {
          entries: [
            {
              anchor: anchorOf('anchor-P-1000', [aggregate('P'), a.feature, b.feature], [
                ...a.vertices,
                ...b.vertices,
              ]),
              start: timePointYear(1000),
              end: null,
            },
          ],
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

/** a の自分の系列は `ownSpans`。P の錨が [150, 200) に a を下位領域として載せる（開く前のファイルの中身）。 */
function lodgedFile(ownSpans: ReadonlyArray<readonly [number, number | null]>): DomainProject {
  const top = leafTile('a', 0, 0, 10, 10);
  const child = leafTile('a', 0, 0, 10, 10, 'P', [top]);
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
              anchor: anchorOf('anchor-P-150', [aggregate('P'), child.feature], child.vertices),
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

/** 開く流れと同じく、地物ごとの歴史の錨へ揃える。 */
function opened(file: DomainProject): DomainProject {
  const root = autoRepairOnLoad(file, greg).project;
  expect(detectRecordsOutsideOwnSeries(root.histories)).toEqual([]);
  return root;
}

/** 素性欄に打ちかけがあるか（あれば打ちかけの板で聞き、答えた後に押した年の地物の有無を見直す）。 */
type DraftState = 'no-draft' | 'draft-answered';

/**
 * 素性欄のボタンから確定までを、App（`endFeatureHere` → `runEndHereGuarded` → `endFeatureHereCore` →
 * `commitEndHere`）と同じ部品でつなぐ（App を描かずに確かめる。教訓 §5.41）。押す前の影響の板は飛ばす
 * （板が出るかは `planEnding` で別に見る）。状態行へ出た断りの文と、確定した後の根（確定しなければ null）を返す。
 * `existsAt` は入口が使う関数を差し替えて、番人を本当に通っているかを確かめるときだけ渡す。
 */
function pressEndHere(
  root: DomainProject,
  featureId: FeatureId,
  year: number,
  draft: DraftState,
  existsAt: (id: FeatureId, t: TimePoint) => boolean = (id, t) => featureByIdAt(root, t, id) !== undefined,
): { readonly status: readonly string[]; readonly ended: DomainProject | null } {
  const status: string[] = [];
  const done: DomainProject[] = [];
  const at = timePointYear(year);
  // commitEndHere: 自分の錨を引き、確定と同じ存続期間のコマンドで終わりを打つ。
  const commit = (id: FeatureId, t: TimePoint): boolean => {
    const target = endHereTargetOf(root, id, t, greg);
    if (target.kind === 'refused') {
      status.push(target.message);
      return false;
    }
    const built = previewAnchorIntervalForRoot(root, buildEndHereIntent(id, target.entry.anchor.id, t));
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    done.push(built.finalState);
    return true;
  };
  runEndHereGuarded(
    {
      askBeforeChange: (_id, proceed) => {
        if (draft === 'no-draft') return false;
        proceed(() => {});
        return true;
      },
      existsAt,
      run: commit,
      refuse: (t) => status.push(PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(t))),
    },
    featureId,
    at,
    () => commit(featureId, at),
  );
  return { status, ended: done[0] ?? null };
}

const DRAFT_STATES: readonly DraftState[] = ['no-draft', 'draft-answered'];

/** その年の集約地物 `id` の下位領域（集約地物でなければ undefined）。 */
function childIdsAt(root: DomainProject, year: number, id: string): readonly FeatureId[] | undefined {
  if (featureByIdAt(root, timePointYear(year), fid(id))?.kind !== FEATURE_KIND.Aggregate) return undefined;
  return childIdsIn(recordedSliceAt(root.histories, timePointYear(year), CAL).features, fid(id));
}

describe('下位領域の「この年で終了する」（B58: 開くときに地物ごとの歴史の錨へ揃える）', () => {
  it('揃えた後は下位領域で押せて、下位領域だけが終わる。上位領域と兄弟は続く', () => {
    const root = opened(nestedFile());
    // 兄弟が残るので、押す前の影響の板は出ない（App は板を出さずに確定へ進む）。
    const plan = planEnding(root.histories, fid('a'), timePointYear(1500), greg);
    expect(plan?.promoted ?? []).toEqual([]);
    expect(plan?.cascaded ?? []).toEqual([]);
    for (const draft of DRAFT_STATES) {
      const { status, ended } = pressEndHere(root, fid('a'), 1500, draft);
      expect(status).toEqual([]);
      if (ended === null) throw new Error('確定していない');
      expect(featureByIdAt(ended, timePointYear(1499), fid('a'))?.parentId).toBe(fid('P'));
      expect(featureByIdAt(ended, timePointYear(1500), fid('a'))).toBeUndefined();
      expect(featureByIdAt(ended, timePointYear(3000), fid('a'))).toBeUndefined();
      for (const year of [1500, 3000]) {
        expect(childIdsAt(ended, year, 'P')).toEqual([fid('b')]);
        expect(featureByIdAt(ended, timePointYear(year), fid('b'))?.parentId).toBe(fid('P'));
      }
      expect(childIdsAt(ended, 1499, 'P')).toEqual([fid('a'), fid('b')]);
      expect(detectRecordsOutsideOwnSeries(ended.histories)).toEqual([]);
      expect(checkConsistency(ended, CAL).inconsistencies).toEqual([]);
    }
  });

  it('揃えずに開いた形（自分の系列を持たない下位領域）では、押しても上位領域を終わらせず、打つ錨が無いと断る', () => {
    // 開く流れは、この形を確かめずに揃えるか、揃えられない形なら修復のダイアログで揃えるので、ファイルを開いて
    // この形に届くことは無い（B58 の段階 2 の後半）。守りとして残し、計画の B58-5 で見直す。終わりを上位領域の錨に
    // 打たない。
    const file = nestedFile();
    expect(pressEndHere(file, fid('a'), 1500, 'no-draft')).toEqual({
      status: [PROPERTY_STRINGS.endHereNoOwnSeries],
      ended: null,
    });
  });

  it('自分の歴史の錨とほかの地物の歴史の錨に分かれた形（B232）も、開くと揃い、その年で押せば終わる', () => {
    // 100〜150 年と 200 年からの自分の系列と、P の錨の 150〜200 年。200 年からだけの自分の系列と、P の錨の 150〜200 年。
    for (const spans of [[[100, 150], [200, null]], [[200, null]]] as const) {
      const root = opened(lodgedFile(spans));
      for (const draft of DRAFT_STATES) {
        const { status, ended } = pressEndHere(root, fid('a'), 170, draft);
        expect(status).toEqual([]);
        if (ended === null) throw new Error('確定していない');
        expect(featureByIdAt(ended, timePointYear(160), fid('a'))?.parentId).toBe(fid('P'));
        expect(featureByIdAt(ended, timePointYear(170), fid('a'))).toBeUndefined();
        expect(featureByIdAt(ended, timePointYear(250), fid('a'))).toBeUndefined();
        expect(detectRecordsOutsideOwnSeries(ended.histories)).toEqual([]);
      }
    }
  });

  it('打ちかけの板に答えた後は、入口の番人（existsAt）を通ってから確定へ進む', () => {
    // 番人が「居ない」と答えれば確定へ進まず、番人の文が出る（番人を通らないテストなら、ここが通らない）。
    const root = opened(nestedFile());
    expect(pressEndHere(root, fid('a'), 1500, 'draft-answered', () => false)).toEqual({
      status: [goneAt(1500)],
      ended: null,
    });
  });

  it('どの記録にも居ない年は、今までどおり始まる前・もう存在しないと言う', () => {
    const root = opened(lodgedFile([[100, 150], [300, null]]));
    expect(featureByIdAt(root, timePointYear(250), fid('a'))).toBeUndefined();
    expect(endHereTargetOf(root, fid('a'), timePointYear(250), greg)).toEqual({
      kind: 'refused',
      message: goneAt(250),
    });
    expect(endHereTargetOf(root, fid('a'), timePointYear(50), greg)).toEqual({
      kind: 'refused',
      message: notYetFrom(100),
    });
  });
});
