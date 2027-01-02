// 決定 (2)「集約地物を終わらせる前に、下位領域が最上位になることを見せる」の文を固定する。

import { describe, expect, it } from 'vitest';

import { LEAF_PERIOD_SOURCE, type LeafPeriod } from '../../domain/affiliation/aggregate-leaf-period';
import { asFeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import { anchorDeleteImpactView } from './AnchorList';
import {
  buildEndHereImpactView,
  cascadedDoneStatus,
  cascadedImpactLines,
  intervalDoneStatus,
  intervalLeafPeriodsStatus,
} from './end-here-impact';

const y = timePointYear;
const calendar = getCalendar('gregorian');

describe('一緒に終わる集約地物の文（B78: 終わらせる板と錨を消す板が同じ 1 本を使う）', () => {
  it('記録も落ちるものと、その年から終わるものを言い分け、同じ行を繰り返さない', () => {
    expect(
      cascadedImpactLines([
        { name: '連邦 G', yearLabel: '1200年', whole: true },
        { name: '連邦 G', yearLabel: '1400年', whole: true },
        { name: '王国 H', yearLabel: '1500年', whole: false },
      ]),
    ).toEqual([
      '集約地物「連邦 G」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます',
      '集約地物「王国 H」は下位領域がなくなるため、1500年で終了します',
    ]);
  });

  it('直轄領の記録も消えるものは、その年を言う。編集した地物自身は、理由を言わない', () => {
    const years = [{ start: y(1000), end: y(1250) }];
    expect(
      cascadedImpactLines([
        { name: '連邦 G', yearLabel: '1200年', whole: true, droppedDirectDomainYears: years },
        { name: '甲国', yearLabel: '1000年', whole: true, droppedDirectDomainYears: years, self: true },
        { name: '乙国', yearLabel: '1000年', whole: true, self: true },
      ]),
    ).toEqual([
      '集約地物「連邦 G」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録と直轄領の記録（1000年から1250年まで）も同時に削除されます',
      '集約地物「甲国」はどの年にも存在しなくなるため、記録と直轄領の記録（1000年から1250年まで）も削除されます',
      '集約地物「乙国」はどの年にも存在しなくなるため、記録も削除されます',
    ]);
    expect(
      cascadedDoneStatus([
        { name: '連邦 G', yearLabel: '1200年', whole: true, droppedDirectDomainYears: years },
        { name: '甲国', yearLabel: '1000年', whole: true, droppedDirectDomainYears: years, self: true },
        { name: '甲国', yearLabel: '1400年', whole: true, droppedDirectDomainYears: years, self: true },
        { name: '乙国', yearLabel: '1000年', whole: true, self: true },
      ], calendar),
    ).toBe(
      '「甲国」はどの年にも存在しなくなったため、記録と直轄領の記録も削除しました。' +
      '「乙国」はどの年にも存在しなくなったため、記録も削除しました。' +
      '下位領域がすべてなくなった「連邦 G」は、どの年にも存在しなくなったため、記録と直轄領の記録も同時に削除しました。',
    );
  });

  it('後の年に下位領域が戻るので再び現れるものは、終わる行のすぐ後にその年を言う（バグ狩り hunt6 の F4）', () => {
    expect(
      cascadedImpactLines([
        { name: '国 N', yearLabel: '1500年', whole: false, returnsAt: y(2000) },
        { name: '王国 H', yearLabel: '1500年', whole: false },
      ]),
    ).toEqual([
      '集約地物「国 N」は下位領域がなくなるため、1500年で終了します',
      '同時に終了する集約地物「国 N」は、2000年から再び存在します',
      '集約地物「王国 H」は下位領域がなくなるため、1500年で終了します',
    ]);
  });

  it('末端地物として再び現れるものは、そう言う（F4 の審査 3）', () => {
    expect(
      cascadedImpactLines([{ name: 'B', yearLabel: '1700年', whole: false, returnsAt: y(2000), returnsAsLeaf: true }]),
    ).toEqual([
      '集約地物「B」は下位領域がなくなるため、1700年で終了します',
      '同時に終了する集約地物「B」は、2000年から末端地物として再び存在します',
    ]);
  });

  it('画面の一番下の行: 終わる年ごと・記録も落ちるもの・再び現れる年ごとに 1 文。名前の引けないものは言わない（F4 の審査 2）', () => {
    expect(
      cascadedDoneStatus([
        { name: '国 N', yearLabel: '1700年', whole: false, returnsAt: y(1800) },
        { name: '連合 U', yearLabel: '1700年', whole: false, returnsAt: y(2000), returnsAsLeaf: true },
        { name: '国 M', yearLabel: '1500年', whole: false },
        { name: '連邦 G', yearLabel: '1500年', whole: true },
        { name: '', yearLabel: '1600年', whole: false, returnsAt: y(1900) },
      ], calendar),
    ).toBe(
      '下位領域がなくなった「国 N・連合 U」も、1700年で終了しました。下位領域がなくなった「国 M」も、1500年で終了しました。' +
        '下位領域がすべてなくなった「連邦 G」は、どの年にも存在しなくなったため、記録も同時に削除しました。' +
        '同時に終了した「国 N」は、1800年から再び存在します。同時に終了した「連合 U」は、2000年から末端地物として再び存在します。',
    );
    expect(cascadedDoneStatus([], calendar)).toBe('');
  });

  it('どの年にも存在しなくなるが記録は残るものは、記録が残ると言い、終わる年を言わない（B374）', () => {
    const kept = { name: '国 N', yearLabel: '1700年', whole: false, existsNowhere: true };
    expect(cascadedImpactLines([kept])).toEqual([
      '集約地物「国 N」は下位領域がすべてなくなるため、どの年にも存在しなくなります（削除するとほかの地物に影響するため、記録は残ります）',
    ]);
    expect(cascadedDoneStatus([kept], calendar)).toBe(
      '下位領域がすべてなくなった「国 N」は、どの年にも存在しなくなりました（削除するとほかの地物に影響するため、記録は残しました）。',
    );
  });

  it('画面の一番下の行: 再び現れる文は、入力の順と戻り方によらず戻る年の古い順（F4 の再審査）', () => {
    expect(
      cascadedDoneStatus([
        { name: '国 N', yearLabel: '1500年', whole: false, returnsAt: y(2000) },
        { name: '国 M', yearLabel: '1500年', whole: false, returnsAt: y(1900) },
        { name: '連合 U', yearLabel: '1500年', whole: false, returnsAt: y(1800), returnsAsLeaf: true },
      ], calendar),
    ).toBe(
      '下位領域がなくなった「国 N・国 M・連合 U」も、1500年で終了しました。' +
        '同時に終了した「連合 U」は、1800年から末端地物として再び存在します。' +
        '同時に終了した「国 M」は、1900年から再び存在します。' +
        '同時に終了した「国 N」は、2000年から再び存在します。',
    );
  });

  it('錨を消す板: 一緒に無くなるものを「一緒に終わるもの」の群で言う。無ければ群は空', () => {
    const start = timePointYear(1200);
    const gone = anchorDeleteImpactView(start, [{ name: '連邦 G', yearLabel: '1200年', whole: true }]);
    const group = gone.groups.find((g) => g.testId === 'cascaded');
    expect(group?.heading).toBe('同時に終了するもの');
    expect(group?.lines[0]).toContain('記録も同時に削除されます');
    expect(anchorDeleteImpactView(start).groups.find((g) => g.testId === 'cascaded')?.lines).toEqual([]);
  });
});

describe('存続期間の編集のあとの状態行の文（B78）', () => {
  const othersOnly = (others: Parameters<typeof intervalDoneStatus>[0]['others']) =>
    intervalDoneStatus({ restoredStatus: null, leafPeriods: [], others }, calendar);
  it('記録も落ちるものだけ', () => {
    expect(othersOnly([{ name: '連邦 G', yearLabel: '1200年', whole: true }])).toBe(
      '存続期間を変更しました。下位領域がすべてなくなった「連邦 G」は、どの年にも存在しなくなったため、記録も同時に削除しました。',
    );
  });
  it('その年から終わるものと両方（終わる年を言う）', () => {
    expect(
      othersOnly([
        { name: '王国 H', yearLabel: '1500年', whole: false },
        { name: '連邦 G', yearLabel: '1200年', whole: true },
      ]),
    ).toBe(
      '存続期間を変更しました。下位領域がなくなった「王国 H」も、1500年で終了しました。下位領域がすべてなくなった「連邦 G」は、どの年にも存在しなくなったため、記録も同時に削除しました。',
    );
  });
  it('名前が 1 つも無ければ何も言わない', () => {
    expect(othersOnly([])).toBeNull();
    expect(othersOnly([{ name: '', yearLabel: '1500年', whole: false }])).toBeNull();
  });
});

describe('存続期間の編集で、延ばした期間を末端地物にした文（B74）', () => {
  const F = asFeatureId('F');
  const period = (start: number, end: number | null, source: LeafPeriod['source'], shapeAt: number): LeafPeriod => ({
    featureId: F,
    interval: { start: y(start), end: end === null ? null : y(end) },
    source,
    shapeAt: y(shapeAt),
  });
  it('開始年を前へ動かした期間は、下位領域ができた最初の年の形を写したと言う', () => {
    expect(intervalLeafPeriodsStatus([period(-100, 0, LEAF_PERIOD_SOURCE.Following, 0)], calendar)).toBe(
      '紀元前100年から0年までは、0年の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は紀元前100年に移動すると編集できます。',
    );
  });
  it('終わりを後ろへ延ばした期間は直前の形を写したと言う。区間の古い順', () => {
    expect(
      intervalLeafPeriodsStatus(
        [period(1700, 1800, LEAF_PERIOD_SOURCE.Preceding, 1500), period(500, 700, LEAF_PERIOD_SOURCE.Preceding, 0)],
        calendar,
      ),
    ).toBe(
      '500年から700年までは、500年直前の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は500年に移動すると編集できます。' +
        '1700年から1800年までは、1700年直前の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は1700年に移動すると編集できます。',
    );
    expect(intervalLeafPeriodsStatus([], calendar)).toBe('');
  });
  it('画面の一番下の行: 存続期間を変えた知らせの後に続けて言う', () => {
    expect(
      intervalDoneStatus(
        {
          restoredStatus: null,
          leafPeriods: [period(-100, 0, LEAF_PERIOD_SOURCE.Following, 0)],
          others: [],
        },
        calendar,
      ),
    ).toBe(
      '存続期間を変更しました。紀元前100年から0年までは、0年の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は紀元前100年に移動すると編集できます。',
    );
  });
  it('画面の一番下の行: 下位領域を元の所属へ戻した文の後に続け、存続期間を変えた知らせを 2 回言わない', () => {
    expect(
      intervalDoneStatus(
        {
          restoredStatus: '存続期間を変更しました。下位領域 2 件（a・b）が、1500年からこの上位領域の配下に戻りました。',
          leafPeriods: [period(1700, 1800, LEAF_PERIOD_SOURCE.Preceding, 1500)],
          others: [],
        },
        calendar,
      ),
    ).toBe(
      '存続期間を変更しました。下位領域 2 件（a・b）が、1500年からこの上位領域の配下に戻りました。' +
        '1700年から1800年までは、1700年直前の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は1700年に移動すると編集できます。',
    );
  });
});

describe('buildEndHereImpactView — 集約地物を終わらせる前の影響（決定 (2)）', () => {
  it('件数と名前を「この年から最上位になります」で言い、題に名前と年が入る', () => {
    const view = buildEndHereImpactView({
      targetName: '正統ノル王国',
      at: timePointYear(1500),
      promotedCount: 14,
      promotedNames: ['北ノル州', '南ノル州', '東ノル州'],
    });
    expect(view.title).toBe('「正統ノル王国」を1500年で終了します');
    const promoted = view.groups.find((g) => g.testId === 'promoted');
    expect(promoted?.lines).toEqual([
      '下位領域 14 件（北ノル州・南ノル州 ほか 1 件）は、この年から最上位になります',
    ]);
    // 実行ボタンは素性欄のボタンと同じ文。
    expect(view.confirmLabel).toBe('1500年で終了する');
    expect(view.note).toContain('Ctrl+Z');
  });

  it.each([
    ['年ちょうど', timePointYear(1200), timePointYear(1250), 'この年', '1250年'],
    [
      '月日つき',
      timePointYearMonthDay(1200, 7, 1),
      timePointYearMonthDay(1250, 3, 1),
      '1200年7月1日',
      '1250年3月1日',
    ],
  ])('最上位になる時点と、元の所属に戻る時点の言い方: %s', (_label, at, reappearsAt, thisTime, back) => {
    const view = buildEndHereImpactView({
      targetName: 'A',
      at,
      promotedCount: 2,
      promotedNames: [],
      reappearsAt,
      returningPromotedCount: 1,
    });
    expect(view.groups.find((g) => g.testId === 'promoted')?.lines).toEqual([
      `下位領域 2 件は、${thisTime}から最上位になります`,
      `そのうち下位領域 1 件は${back}から元の所属に戻ります`,
    ]);
  });

  it('名前が 1 件も引けなくても件数は言う', () => {
    const view = buildEndHereImpactView({
      targetName: 'A',
      at: timePointYear(1200),
      promotedCount: 2,
      promotedNames: [],
    });
    expect(view.groups.find((g) => g.testId === 'promoted')?.lines).toEqual([
      '下位領域 2 件は、この年から最上位になります',
    ]);
  });

  it('子が 0 件なら「最上位になるもの」の群は空（器が群ごと出さない）', () => {
    const view = buildEndHereImpactView({
      targetName: 'A',
      at: timePointYear(1200),
      promotedCount: 0,
      promotedNames: [],
    });
    expect(view.groups.find((g) => g.testId === 'promoted')?.lines).toEqual([]);
    expect(view.groups.find((g) => g.testId === 'ends')?.lines[0]).toContain('削除ではありません');
  });

  it('より新しい年に下位領域になる地物は、年ごとに名前を言う。最上位になる下位領域が無くても出す（B191）', () => {
    const view = buildEndHereImpactView({
      targetName: 'B',
      at: timePointYear(1200),
      promotedCount: 0,
      promotedNames: [],
      laterChildren: [
        { name: 'A', yearLabel: '1500年' },
        { name: 'C', yearLabel: '1500年' },
        { name: 'D', yearLabel: '1700年' },
      ],
      reappearsAt: timePointYear(1900),
      returningLaterChildCount: 2,
    });
    expect(view.groups.find((g) => g.testId === 'promoted')?.lines).toEqual([]);
    const later = view.groups.find((g) => g.testId === 'later-children');
    expect(later?.heading).toBe('下位領域にならないもの');
    expect(later?.lines).toEqual([
      '1500年からこの地物の下位領域になるはずの 2 件（A・C）は、下位領域にならず、最上位の地物として存在します',
      '1700年からこの地物の下位領域になるはずの 1 件（D）は、下位領域にならず、最上位の地物として存在します',
      'そのうち 2 件は、1900年からこの地物の下位領域になります',
    ]);
  });

  it('再び存在する行は、終了する地物の群に 1 回だけ出す（B675）', () => {
    const view = buildEndHereImpactView({
      targetName: 'B',
      at: timePointYear(1200),
      promotedCount: 1,
      promotedNames: ['P'],
      laterChildren: [{ name: 'A', yearLabel: '1500年' }],
      reappearsAt: timePointYear(1900),
    });
    const reappears = 'この地物は1900年から再び存在します（より新しい年の歴史の錨は残ります）';
    expect(view.groups.find((g) => g.testId === 'ends')?.lines[1]).toBe(reappears);
    expect(view.groups.flatMap((g) => g.lines).filter((line) => line === reappears)).toHaveLength(1);
  });

  it('集約地物が一緒に終わるときは、その行を出す。再び存在する年が無ければその行は出さない（手直し 3 回目 / 締め D）', () => {
    const view = buildEndHereImpactView({
      targetName: '合成州 02',
      at: timePointYear(1400),
      promotedCount: 0,
      promotedNames: [],
      cascaded: [{ name: '第一連邦', yearLabel: '1400年' }],
    });
    expect(view.groups.find((g) => g.testId === 'ends')?.lines).toHaveLength(1);
    expect(view.groups.find((g) => g.testId === 'cascaded')?.lines).toEqual([
      '集約地物「第一連邦」は下位領域がなくなるため、1400年で終了します',
    ]);
  });

  it('集約地物が記録も落ちるときは、その行を出す（4 回目 #1）', () => {
    const view = buildEndHereImpactView({
      targetName: '州 a',
      at: timePointYear(1400),
      promotedCount: 0,
      promotedNames: [],
      cascaded: [{ name: '連邦 G', yearLabel: '1700年', whole: true }],
    });
    expect(view.groups.find((g) => g.testId === 'cascaded')?.lines).toEqual([
      '集約地物「連邦 G」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます',
    ]);
  });
});
