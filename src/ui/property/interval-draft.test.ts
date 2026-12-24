// 存続期間の下書きの読み取り（B29）。欄の断り・保存の列の 1 行・保存に渡す操作は、全部ここの結果を使う。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, type AnchorEntry } from '../../domain/anchor-series';
import { asAnchorId, asFeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonth } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { EMPTY_YMD_DRAFT, type YmdDraft } from '../timeline/ymd-draft';

import { ANCHOR_INTERVAL_OP, type PropertyEditIntent, type PropertyEditValues } from './contracts';
import {
  intervalDraftOf,
  propertySaveSteps,
  readIntervalDraft,
  rebaseIntervalDraft,
  rebasePropertyDraft,
  type ConfirmedDraft,
  type IntervalDraft,
} from './interval-draft';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

const cal = getCalendar('gregorian');
const fid = asFeatureId('F');
const entryOf = (start: number, end: number | null, id = 'a1'): AnchorEntry =>
  createAnchorEntry(
    createAnchor(asAnchorId(id), createAnchorSnapshot([], createVertexStore([]))),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
const year = (y: number | string): YmdDraft => ({ ...EMPTY_YMD_DRAFT, yearText: String(y) });
const draftOf = (entry: AnchorEntry, patch: Partial<IntervalDraft> = {}): IntervalDraft => ({
  ...intervalDraftOf(entry)!,
  ...patch,
});
const read = (entry: AnchorEntry, patch: Partial<IntervalDraft>) =>
  readIntervalDraft(fid, draftOf(entry, patch), entry, [entry], cal);
const opsOf = (entry: AnchorEntry, patch: Partial<IntervalDraft>) => read(entry, patch).intents.map((i) => i.op);

describe('readIntervalDraft', () => {
  it('触っていない・打ち方だけが違う・継続中のまま空の欄を開いただけなら、変更なし', () => {
    const bounded = entryOf(500, 900);
    expect(read(bounded, {}).changed).toBe(false);
    expect(read(bounded, { start: year('0500') }).changed).toBe(false);
    expect(read(entryOf(500, null), { end: EMPTY_YMD_DRAFT }).changed).toBe(false);
  });

  it('粒度だけの違い（500年 と 500年1月）は変更', () => {
    const entry = entryOf(500, 900);
    const start = { ...year(500), monthSpecified: true, monthText: '1' };
    expect(read(entry, { start }).intents).toEqual([
      expect.objectContaining({ op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: timePointYearMonth(500, 1) }),
    ]);
  });

  it('両方を変えたときの順: 終わりを後ろへ動かす・外すなら終了が先、それ以外は開始が先', () => {
    const entry = entryOf(500, 900);
    const { ChangeStart, SetEnd } = ANCHOR_INTERVAL_OP;
    // 1000〜1200 年へ: 開始が先だと、途中で開始（1000 年）が終わり（900 年）を追い越す。
    expect(opsOf(entry, { start: year(1000), end: year(1200) })).toEqual([SetEnd, ChangeStart]);
    expect(opsOf(entry, { start: year(1000), end: null })).toEqual([SetEnd, ChangeStart]);
    // 100〜300 年へ: 終了が先だと、途中で終わり（300 年）が開始（500 年）より前になる。
    expect(opsOf(entry, { start: year(100), end: year(300) })).toEqual([ChangeStart, SetEnd]);
  });

  it('終わりのある欄を空にしただけでは「継続中」にせず、読めない年として断る', () => {
    const reading = read(entryOf(500, 900), { end: EMPTY_YMD_DRAFT });
    expect(reading.endError).not.toBeNull();
    expect(reading.refusal).not.toBeNull();
    expect(reading.intents).toEqual([]);
  });

  it('開始と終了が同じ・逆なら、触った欄の下で断る', () => {
    const entry = entryOf(500, 900);
    expect(read(entry, { start: year(900) })).toMatchObject({ endError: null, intents: [] });
    expect(read(entry, { start: year(900) }).startError).not.toBeNull();
    expect(read(entry, { end: year(400) }).endError).not.toBeNull();
  });

  it('開始の限りは確定と同じ。1 つ新しい歴史の錨の開始年からは断り、終わりが書いてあってもなくても同じに読む', () => {
    const { ChangeStart, SetEnd } = ANCHOR_INTERVAL_OP;
    const older = entryOf(200, 300, 'a0');
    const next = entryOf(900, 1500, 'a2');
    const readings = [900, null].map((end) => {
      const entry = entryOf(500, end);
      return (patch: Partial<IntervalDraft>) =>
        readIntervalDraft(fid, draftOf(entry, patch), entry, [older, entry, next], cal);
    });
    for (const of of readings) {
      expect(of({ start: year(800) })).toMatchObject({ startError: null, intents: [{ op: ChangeStart }] });
      for (const y of [900, 1000, 1500]) {
        expect(of({ start: year(y) })).toMatchObject({
          startError: PROPERTY_TEXT.intervalStartCrossesNewer('900年'),
          refusal: `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_TEXT.intervalStartCrossesNewer('900年')}`,
          intents: [],
        });
      }
      expect(of({ start: year(200) }).startError).toBe(PROPERTY_TEXT.intervalStartCrossesOlder('200年'));
      // 続く期間の途中の終わりは地図に効かないので、終わりを一緒に変えても開始が先。
      expect(of({ start: year(600), end: year(800) }).intents.map((i) => i.op)).toEqual([ChangeStart, SetEnd]);
    }
    // 途切れの前の歴史の錨は、自分の終わりまで。
    const entry = entryOf(500, 800);
    expect(readIntervalDraft(fid, draftOf(entry, { start: year(850) }), entry, [entry, next], cal).startError)
      .toBe(PROPERTY_TEXT.intervalStartNotBeforeEnd('800年'));
  });

  it('別の歴史の錨の下書きは読まない', () => {
    expect(readIntervalDraft(fid, draftOf(entryOf(1, 2, 'other')), entryOf(500, 900), [], cal).changed).toBe(false);
  });
});

describe('下書きを新しい確定値の上へ移す', () => {
  const values: PropertyEditValues = {
    name: '甲', kindLabel: '', referenceName: '', detailDocument: '', autoColorEnabled: false, fillColor: '',
    fillOpacity: 1, selectedColor: '', selectedOpacity: 1, borderColor: '', paletteTheme: '',
  };
  const old = entryOf(500, 900);
  /** `entries` のうち `entry` を欄に出している、確定済みの姿。 */
  const confirmed = (entry: AnchorEntry | null, entries: readonly AnchorEntry[]): ConfirmedDraft => ({
    values,
    interval: intervalDraftOf(entry),
    series: { entries },
  });
  const rebase = (patch: Partial<IntervalDraft>, from: AnchorEntry, to: AnchorEntry | null, after: readonly AnchorEntry[],
    before: readonly AnchorEntry[] = [from]) =>
    rebaseIntervalDraft(draftOf(from, patch), confirmed(from, before), confirmed(to, after), cal);

  it('変えた欄だけを残し、変えていない欄は今の確定値に合わせる', () => {
    const now = entryOf(500, 950);
    const next = rebasePropertyDraft(
      { values: { ...values, name: '乙' }, interval: draftOf(old, { start: year(450) }) },
      confirmed(old, [old]),
      { ...confirmed(now, [now]), values: { ...values, kindLabel: '国' } },
      cal,
    );
    expect(next.values).toMatchObject({ name: '乙', kindLabel: '国' });
    expect(next.interval).toMatchObject({ start: year(450), end: { yearText: '950' } });
    expect(rebase({ start: year(450) }, old, now, [now])).toMatchObject({ lostStart: false, lostEnd: false });
  });

  it.each([
    ['終わりのある歴史の錨の終了を変えた', 900, year(1300)],
    ['終わりのある歴史の錨を継続中にした', 900, null],
    ['継続中の歴史の錨に終了を入力した', null, year(1300)],
  ])('途中が分かれて新しい歴史の錨が終わりを受け継いだら、変えた終了だけを持ち越す: %s', (_case, stored, typed) => {
    const from = entryOf(500, stored);
    const added = entryOf(700, stored, 'new');
    const next = rebase({ start: year(450), end: typed }, from, added, [entryOf(500, 700), added]);
    expect(next).toMatchObject({ lostStart: true, lostEnd: false, endMoved: true });
    expect(next.interval).toEqual({ anchorId: added.anchor.id, start: draftOf(added).start, end: typed });
  });

  it('新しい歴史の錨の終わりが違う・前からある歴史の錨なら持ち越さず、残せない欄を答える', () => {
    const shorter = entryOf(700, 800, 'new');
    expect(rebase({ end: year(1300) }, old, shorter, [entryOf(500, 700), shorter, entryOf(800, 900, 'new2')]))
      .toMatchObject({ interval: draftOf(shorter), lostStart: false, lostEnd: true, endMoved: false });
    // 前からあった 1100 年の歴史の錨の開始が 700 年へ動いた形。終わりは同じ「継続中」。
    const from = entryOf(500, null);
    const moved = entryOf(700, null, 'a2');
    expect(rebase({ end: year(1000) }, from, moved, [from, moved], [from, entryOf(1100, null, 'a2')]))
      .toMatchObject({ interval: draftOf(moved), lostEnd: true, endMoved: false });
  });

  it('別の歴史の錨・歴史の錨の無い所へは移さず、変えた欄だけを残せないと答える', () => {
    const other = entryOf(900, null, 'a2');
    expect(rebase({ start: year(450) }, old, other, [old, other], [old, other]))
      .toMatchObject({ interval: draftOf(other), lostStart: true, lostEnd: false });
    expect(rebase({ end: null }, old, null, [])).toMatchObject({ interval: null, lostStart: false, lostEnd: true });
  });

  it('保存の順: 見ている年の歴史の錨を上書きするなら名前などが先、新しく作るなら存続期間が先', () => {
    const attributes: PropertyEditIntent = { featureId: fid, editTime: timePointYear(500), attributes: values };
    const { intents } = read(old, { start: year(450) });
    expect(propertySaveSteps(intents, attributes, true)).toEqual([attributes, ...intents]);
    expect(propertySaveSteps(intents, attributes, false)).toEqual([...intents, attributes]);
    expect(propertySaveSteps(intents, null, true)).toEqual(intents);
  });
});
