// U32: 錨の一覧（FR-84）と、選んだ錨 1 本ぶんの存続期間エディタ（HB3-12 / FR-70,
// FR-54〜FR-59）の検査。
//
// 一覧の形は次の 2 つで決まっている。
//   - 存続期間のエディタは、選ばれている錨 1 本ぶんだけ、一覧の下に出る。行の中に入れると行の高さが
//     可変になり、行数が増えたときに仮想スクロールが成り立たない。だからこのファイルのエディタの
//     検査は、どれも `selectedAnchorId` でその錨を選んだ状態で行う。
//   - 行は高さ 28px 固定の仮想スクロールで、前後 2 本を見比べた「その年に何が変わったか」の文が付く。
//     存続期間だけでは、錨が並んだときに何が起きたのか読み取れない（N-45）。
//
// エディタの検査で見ること:
//   1. 年月日の粒度が選べ、月日を空にしたときは年だけの時刻になること（FR-70）。
//   2. 終わりが決まっていない錨に、勝手な日付を作らないこと（F2）。
// 保存の後に欄が直した後の値を映すことは PropertyPanel.test.tsx で見る（下書きは右サイドバーが持つ。B29）。


import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot, type AnchorSnapshot } from '../../domain/anchor';
import {
  type AnchorEntry,
  type AnchorSeries,
  createAnchorEntry,
  withEntrySecondary,
} from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createPointFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId, type AnchorId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { anchorRowsOf } from './anchor-diff';
import {
  ANCHOR_OVERSCAN_ROWS,
  ANCHOR_ROW_HEIGHT,
  ANCHOR_VISIBLE_ROWS,
  AnchorList,
  neighbourWindow,
  ANCHOR_NEIGHBOUR_COUNT,
  visibleRange,
} from './AnchorList';
import { ANCHOR_INTERVAL_OP, type IntervalBoundaryIntent } from './contracts';
import { intervalDraftOf, readIntervalDraft } from './interval-draft';
import { PROPERTY_STRINGS } from './messages';

const cal = getCalendar('gregorian');
const fid = asFeatureId('F');
const color = createColorInfo(true, '#111111', '#222222', '#333333');
/** 既定の母数（現在時刻の前後）を決める時刻。錨が 2 本だけの列では、どの時刻でもすべて表示される。 */
const now = timePointYear(1000);

function entryA(): AnchorEntry {
  const snap = createAnchorSnapshot([], createVertexStore([]));
  return createAnchorEntry(createAnchor(asAnchorId('a1'), snap), timePointYear(1000), timePointYear(1500));
}

function entryB(): AnchorEntry {
  const snap = createAnchorSnapshot([], createVertexStore([]));
  return createAnchorEntry(
    createAnchor(asAnchorId('a2'), snap),
    timePointYear(2000),
    null,
  );
}

// --- 欄の取り出し（YearMonthDayInput は testId から中の testid を作る） ---
const startYear = () => screen.getByTestId('anchor-interval-start-a1-year') as HTMLInputElement;
const startMonth = () => screen.getByTestId('anchor-interval-start-a1-month') as HTMLInputElement;
const startDay = () => screen.getByTestId('anchor-interval-start-a1-day') as HTMLInputElement;
const startMonthToggle = () => screen.getByTestId('anchor-interval-start-a1-month-toggle');
const startDayToggle = () => screen.getByTestId('anchor-interval-start-a1-day-toggle');

/**
 * 選んだ歴史の錨 1 つ分の欄を、下書きを外に持つ形（右サイドバーと同じ）で表示する。返すのは、いま［保存］を
 * 押したら適用する操作を取得する関数である。欄そのものは何も確定しない（B29）。
 */
function renderEditor(selected: AnchorId): () => readonly IntervalBoundaryIntent[] {
  const entries = [entryA(), entryB()];
  const entry = entries.find((e) => e.anchor.id === selected) ?? null;
  let latest: readonly IntervalBoundaryIntent[] = [];
  function Host(): JSX.Element {
    const [draft, setDraft] = useState(intervalDraftOf(entry));
    if (draft === null) throw new Error('選ぶ錨が見つからない');
    const reading = readIntervalDraft(fid, draft, entry, entries, cal);
    latest = reading.intents;
    return (
      <AnchorList
        rows={anchorRowsOf(entries)}
        featureIdForDiff={fid}
        currentTime={now}
        calendar={cal}
        selectedAnchorId={selected}
        onSelectAnchor={() => {}}
        intervalEditing={{
          featureId: fid,
          draft,
          reading,
          onDraftChange: setDraft,
          onDeleteAnchor: () => null,
          onDeleteRefusal: () => undefined,
          textHistoryKey: '0',
        }}
      />
    );
  }
  render(<Host />);
  return () => latest;
}

// F2 (FR-70): 継続中の錨に、存在しない終了日を表示・作成しない。［終了を指定］を押して年を入力したときだけ
// 終了日が付く。
describe('存続期間の欄 — 継続中の錨に終わりの日付を作らない (F2)', () => {
  const endYearB = () => screen.getByTestId('anchor-interval-end-a2-year') as HTMLInputElement;
  const endClearB = () => screen.getByTestId('anchor-interval-end-a2-clear');
  const endSpecifyB = () => screen.getByTestId('anchor-interval-end-a2-specify');

  it('継続中の錨は「継続中」と出し、年の欄は空で打てない。保存で当てる操作も無い', () => {
    const intents = renderEditor(asAnchorId('a2'));
    expect(endYearB().value).toBe('');
    expect(endYearB()).toBeDisabled();
    expect(screen.getByTestId('anchor-interval-end-a2-open')).toHaveTextContent('継続中');
    expect(intents()).toEqual([]);
  });

  it('［終了を指定］を押して年を打つと、保存で当てる終わりになる', () => {
    const intents = renderEditor(asAnchorId('a2'));
    fireEvent.click(endSpecifyB());
    expect(endYearB()).toBeEnabled();
    // 押しただけでは、まだ継続中のまま。
    expect(intents()).toEqual([]);
    fireEvent.change(endYearB(), { target: { value: '2500' } });
    expect(intents()).toEqual([
      expect.objectContaining({ op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: timePointYear(2500) }),
    ]);
  });

  // すでに継続中の錨で［継続中にする］が押せると、何も変わらないのに
  // 「存続期間の変更を行いました」と表示し、未保存の印と取り消しの 1 操作が増える。
  it('もう継続中の錨では「継続中にする」を押せない（1-2）', () => {
    const intents = renderEditor(asAnchorId('a2'));
    expect(endClearB()).toBeDisabled();
    expect(endClearB()).toHaveAttribute('title', 'すでに継続中です。');
    fireEvent.click(endClearB());
    expect(intents()).toEqual([]);
  });

  it('［終了を指定］を押してから「継続中にする」で戻すと、変更なしへ戻る', () => {
    const intents = renderEditor(asAnchorId('a2'));
    fireEvent.click(endSpecifyB());
    fireEvent.change(endYearB(), { target: { value: '2500' } });
    fireEvent.click(endClearB());
    expect(intents()).toEqual([]);
    expect(screen.getByTestId('anchor-interval-end-a2-open')).toHaveTextContent('継続中');
    expect(endClearB()).toBeDisabled();
  });

  it('終わりのある錨で「継続中にする」を押すと、欄が「継続中」になり、保存で当てる操作は終わりを外す 1 つ', () => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.click(screen.getByTestId('anchor-interval-end-a1-clear'));
    expect(screen.getByTestId('anchor-interval-end-a1-open')).toHaveTextContent('継続中');
    expect(intents()).toEqual([
      expect.objectContaining({ op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: null }),
    ]);
  });
});

describe('存続期間の欄 — 年月日の粒度 (FR-70)', () => {
  const newStart = (intents: readonly IntervalBoundaryIntent[]) => {
    const intent = intents[0];
    return intent?.op === ANCHOR_INTERVAL_OP.ChangeStart ? intent.newStart : null;
  };

  it('月日を指定しなければ、年だけの時点になる', () => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.change(startYear(), { target: { value: '1200' } });
    expect(newStart(intents())).toEqual(timePointYear(1200));
  });

  it('月だけ指定すると、年月の時点になる', () => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.click(startMonthToggle());
    fireEvent.change(startMonth(), { target: { value: '6' } });
    expect(newStart(intents())?.granularity).toBe('yearMonth');
  });

  it('月と日を指定すると、年月日の時点になる', () => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.click(startMonthToggle());
    fireEvent.change(startMonth(), { target: { value: '3' } });
    fireEvent.click(startDayToggle());
    fireEvent.change(startDay(), { target: { value: '15' } });
    expect(newStart(intents())).toEqual(timePointYearMonthDay(1000, 3, 15));
  });

  it('暦に無い月 (13) は欄の下で断り、保存で当てる操作を作らない', () => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.click(startMonthToggle());
    fireEvent.change(startMonth(), { target: { value: '13' } });
    expect(intents()).toEqual([]);
    expect(screen.getByTestId('anchor-interval-start-a1-error')).toHaveTextContent(
      '月は1〜12の範囲で入力してください。',
    );
  });

  it('日は月が未指定のあいだ操作できない', () => {
    renderEditor(asAnchorId('a1'));
    expect(startDay()).toBeDisabled();
    expect(startDayToggle()).toBeDisabled();
    fireEvent.click(startMonthToggle());
    expect(startDayToggle()).toBeEnabled();
  });
});

// --- 行に付く変化の文と、仮想スクロール -----------------------------------------

/** その錨の時点でこの地物が「その名前で」居るスナップショット。 */
function snapshotNamed(name: string): AnchorSnapshot {
  return createAnchorSnapshot(
    [createPointFeature(fid, createBasicAttributes(name, 0, 9999), pointLineColorOf(color), asVertexId('F-v'))],
    createVertexStore([]),
  );
}

describe('錨の行には「その年に何が変わったか」が出る（現状分析 N-45）', () => {
  it('最初の錨は「ここから記録が始まる」、次の錨は変わった中身を書く', () => {
    render(
      <AnchorList
        rows={anchorRowsOf(
          [
            createAnchorEntry(
              createAnchor(asAnchorId('n1'), snapshotNamed('アアウェン州')),
              timePointYear(1000),
              null,
            ),
            createAnchorEntry(
              createAnchor(asAnchorId('n2'), snapshotNamed('北アアウェン州')),
              timePointYear(1200),
              null,
            ),
          ],
        )}
        featureIdForDiff={fid}
        currentTime={now}
        calendar={cal}
        selectedAnchorId={null}
        onSelectAnchor={() => {}}
      />,
    );

    expect(screen.getByTestId('anchor-diff-n1')).toHaveTextContent(
      '記録の開始: アアウェン州',
    );
    // 「0年 → 継続中」だけでは、錨が並んだときに何が起きたのか読み取れない。
    expect(screen.getByTestId('anchor-diff-n2')).toHaveTextContent(
      '名前の変更: アアウェン州 → 北アアウェン州',
    );
  });
});

describe('二次錨の行は、歴史の錨と見分けられる（FR-84）', () => {
  it('二次錨の行にだけ、札・説明・破線の枠のクラスが付く。選んでいても残る', () => {
    const entries = [entryA(), withEntrySecondary(entryB(), true)];
    render(
      <AnchorList
        rows={anchorRowsOf(entries)}
        featureIdForDiff={fid}
        currentTime={now}
        calendar={cal}
        selectedAnchorId={asAnchorId('a2')}
        onSelectAnchor={() => {}}
      />,
    );
    const tag = screen.getByTestId('anchor-secondary-a2');
    expect(tag.textContent).toBe(PROPERTY_STRINGS.secondaryAnchorTag);
    expect(tag.title).toBe(PROPERTY_STRINGS.secondaryAnchorHint);
    expect([...screen.getByTestId('anchor-row-a2').classList]).toEqual([
      'anchor-list__row', 'anchor-list__row--secondary', 'anchor-list__row--selected',
    ]);
    expect(screen.queryByTestId('anchor-secondary-a1')).toBeNull();
    expect([...screen.getByTestId('anchor-row-a1').classList]).toEqual(['anchor-list__row']);
    // 札は行の中にあるので、読み上げでも行の名前に入る。
    expect(screen.getByRole('option', { name: new RegExp(PROPERTY_STRINGS.secondaryAnchorTag) })).toBe(
      screen.getByTestId('anchor-row-a2'),
    );
  });
});

describe('錨が極端に多い地物でも画面が持つ（実装計画 増分 2 の受け入れ条件）', () => {
  const HUGE = 5000;

  function hugeSeries(): AnchorSeries {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    const entries: AnchorEntry[] = [];
    for (let i = 0; i < HUGE; i += 1) {
      entries.push(
        createAnchorEntry(createAnchor(asAnchorId(`h${String(i)}`), snap), timePointYear(i), null),
      );
    }
    return { entries };
  }

  function renderHuge(): HTMLElement {
    const { container } = render(
      <AnchorList
        rows={anchorRowsOf(hugeSeries().entries)}
        featureIdForDiff={fid}
        currentTime={timePointYear(2500)}
        calendar={cal}
        selectedAnchorId={null}
        onSelectAnchor={() => {}}
      />,
    );
    return container;
  }

  const rowCount = (container: HTMLElement): number =>
    container.querySelectorAll('[data-testid^="anchor-row-"]').length;

  it('錨 5000 本を渡しても、実際に作る行はひと握りで済む', () => {
    const container = renderHuge();

    // 件数は隠さずそのまま出す（「一部しか見えていない」ことが分かるように）。
    expect(screen.getByTestId('anchor-list-count')).toHaveTextContent(
      PROPERTY_STRINGS.anchorCount(HUGE),
    );
    const rows = rowCount(container);
    expect(rows).toBeGreaterThan(0);
    // 5000 本を全部 DOM に作らない。
    expect(rows).toBeLessThanOrEqual(25);
  });

  it('［全部見る］で母数を全件に広げても、作る行の数は変わらない', () => {
    const container = renderHuge();
    fireEvent.click(screen.getByTestId('anchor-list-expand'));

    // 広げたので「近くだけ見る」に切り替わる＝全件が母数になっている。
    expect(screen.getByTestId('anchor-list-collapse')).toBeInTheDocument();
    expect(rowCount(container)).toBeLessThanOrEqual(25);
  });
});

// 仮想スクロールの表示範囲がスクロール位置に追随していることを直接確かめる。DOM の行数だけを見ると、
// 常に先頭の 16 行を出す実装でも通ってしまう。
describe('visibleRange — スクロール位置に追随する（C2 / 反証 F12）', () => {
  it('スクロールしていなければ先頭から', () => {
    expect(visibleRange(5000, 0)).toEqual({ start: 0, end: ANCHOR_VISIBLE_ROWS + ANCHOR_OVERSCAN_ROWS * 2 });
  });

  it('スクロールすると窓が動く（先頭固定の実装ならここが赤くなる）', () => {
    const at40 = visibleRange(5000, 40 * ANCHOR_ROW_HEIGHT);
    expect(at40.start).toBeGreaterThan(0);
    expect(at40.start).toBe(40 - ANCHOR_OVERSCAN_ROWS);
    expect(at40.end).toBe(at40.start + ANCHOR_VISIBLE_ROWS + ANCHOR_OVERSCAN_ROWS * 2);

    // さらにスクロールすればさらに進む（単調）。
    const at100 = visibleRange(5000, 100 * ANCHOR_ROW_HEIGHT);
    expect(at100.start).toBeGreaterThan(at40.start);
  });

  it('末尾では窓が件数に収まる（はみ出さない）', () => {
    const atEnd = visibleRange(30, 1000 * ANCHOR_ROW_HEIGHT);
    expect(atEnd.end).toBe(30);
    expect(atEnd.start).toBe(30 - (ANCHOR_VISIBLE_ROWS + ANCHOR_OVERSCAN_ROWS * 2));
  });

  it('件数が窓より少なければ全件', () => {
    expect(visibleRange(3, 0)).toEqual({ start: 0, end: 3 });
  });
});

describe('neighbourWindow — 現在時刻の前後を切り出す（C2）', () => {
  function rowsOfYears(years: readonly number[]) {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    return anchorRowsOf(
      years.map((y) =>
        createAnchorEntry(createAnchor(asAnchorId(`w${String(y)}`), snap), timePointYear(y), null),
      ),
    );
  }

  it('現在時刻が動くと切り出す範囲も動く（固定の先頭 25 件ならここが赤くなる）', () => {
    const years = Array.from({ length: 200 }, (_, i) => i);
    const rows = rowsOfYears(years);
    const early = neighbourWindow(rows, timePointYear(5), cal);
    const late = neighbourWindow(rows, timePointYear(150), cal);
    expect(early.offset).toBe(0);
    expect(late.offset).toBeGreaterThan(100);
    expect(late.rows[0]?.entry.start.year).toBe(late.offset);
  });

  it('件数が少なければ全件（offset は 0）', () => {
    const rows = rowsOfYears([0, 10, 20]);
    const w = neighbourWindow(rows, timePointYear(10), cal);
    expect(w.rows).toHaveLength(3);
    expect(w.offset).toBe(0);
  });

  // 二分探索の切り出しを、線形に探す参照実装と突き合わせる。境界（現在時刻ちょうど・全部が未来・全部が
  // 過去）の扱いが線形探索とずれたら失敗する。
  it('線形に探した中心と、二分探索の切り出しが一致する（境界も含めて）', () => {
    const years = Array.from({ length: 120 }, (_, i) => i * 3); // 0,3,6,…,357
    const rows = rowsOfYears(years);
    /** 線形の参照実装。 */
    const linearOffset = (at: number): number => {
      let center = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r === undefined) break;
        if (r.entry.start.year <= at) center = i;
      }
      const n = ANCHOR_NEIGHBOUR_COUNT;
      return Math.max(0, Math.min(center - n, rows.length - (n * 2 + 1)));
    };
    for (let at = -5; at <= 360; at += 1) {
      const got = neighbourWindow(rows, timePointYear(at), cal);
      expect(got.offset, `${String(at)} 年での切り出しが線形版とずれた`).toBe(
        linearOffset(at),
      );
    }
  });
});

// 選ばれている錨まで自動でスクロールし、キーボードで表示範囲の外へも行ける。
describe('錨表の操作性（C1）', () => {
  const BIG = 200;

  function bigRows() {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    return anchorRowsOf(
      Array.from({ length: BIG }, (_, i) =>
        createAnchorEntry(createAnchor(asAnchorId(`k${String(i)}`), snap), timePointYear(i), null),
      ),
    );
  }

  function renderBig(selected: AnchorId | null, onSelect: (e: AnchorEntry) => void = () => {}) {
    return render(
      <AnchorList
        rows={bigRows()}
        featureIdForDiff={fid}
        // 母数（現在時刻の前後 12 本）を 100 前後に寄せる。
        currentTime={timePointYear(100)}
        calendar={cal}
        selectedAnchorId={selected}
        onSelectAnchor={onSelect}
      />,
    );
  }

  it('選ばれている錨の行が、開いた直後から DOM に載っている（末尾側でも）', () => {
    // 母数は 88..112 の 25 件で、窓は 12 行。先頭から出すだけでは 112 の行は DOM に載らない。
    renderBig(asAnchorId('k112'));
    expect(screen.getByTestId('anchor-row-k112')).toBeInTheDocument();
  });

  it('選んでいなければ勝手にスクロールしない（先頭から出す）', () => {
    renderBig(null);
    expect(screen.getByTestId('anchor-row-k88')).toBeInTheDocument();
  });

  it('↓ で次の錨を選ぶ。仮想スクロールで DOM に無い行にも行ける（反証 F8）', () => {
    const picked: AnchorEntry[] = [];
    renderBig(asAnchorId('k100'), (e) => picked.push(e));
    // 100 は母数の 13 番目（0 起点 12）。次は 101。
    fireEvent.keyDown(screen.getByTestId('anchor-list'), { key: 'ArrowDown' });
    expect(picked.map((e) => e.anchor.id)).toEqual([asAnchorId('k101')]);
  });

  it('↑ で前の錨を選ぶ', () => {
    const picked: AnchorEntry[] = [];
    renderBig(asAnchorId('k100'), (e) => picked.push(e));
    fireEvent.keyDown(screen.getByTestId('anchor-list'), { key: 'ArrowUp' });
    expect(picked.map((e) => e.anchor.id)).toEqual([asAnchorId('k99')]);
  });

  it('Home / End は「全件の端」へ跳ぶ（既定の窓の端で止まらない。増分 3）', () => {
    // 既定の表示対象は現在時刻の前後 12 本（88..112）に切られている。そのまま表示範囲の端で止まると
    // 「いちばん古い錨へ移動した」という解釈と食い違うので、全件の端へ移動する。
    const picked: AnchorEntry[] = [];
    renderBig(asAnchorId('k100'), (e) => picked.push(e));
    const list = screen.getByTestId('anchor-list');
    fireEvent.keyDown(list, { key: 'Home' });
    fireEvent.keyDown(list, { key: 'End' });
    expect(picked.map((e) => e.anchor.id)).toEqual([
      asAnchorId('k0'),
      asAnchorId(`k${String(BIG - 1)}`),
    ]);
  });

  it('Home を押すと母数が全件へ広がる（跳んだ先が見える状態になる）', () => {
    renderBig(asAnchorId('k100'));
    const list = screen.getByTestId('anchor-list');
    // 広がる前は「近くだけ」なので［全部見る］が出ている。
    expect(screen.getByTestId('anchor-list-expand')).toBeInTheDocument();
    fireEvent.keyDown(list, { key: 'Home' });
    // 表示範囲が広がったので［近くのみ表示］に切り替わる（表示対象が全件になった印）。この
    // コンポーネントは選択を親から受け取る制御コンポーネントなので、移動先が DOM に反映されるかは
    // 親が選択を書き換えたあとの話であり、ここでは表示範囲が広がったことだけを確認する。
    expect(screen.getByTestId('anchor-list-collapse')).toBeInTheDocument();
    expect(screen.queryByTestId('anchor-list-expand')).toBeNull();
  });

  it('焦点は枠が持ち、いまの行は aria-activedescendant で示す（窓の外へ出ても焦点が落ちない）', () => {
    renderBig(asAnchorId('k100'));
    const list = screen.getByTestId('anchor-list');
    expect(list).toHaveAttribute('aria-activedescendant', 'anchor-row-k100');
    // 行のボタンは Tab の順路から外れている（焦点を持たない）。
    expect(screen.getByTestId('anchor-row-k100')).toHaveAttribute('tabindex', '-1');
  });

  it('端では行き止まりになる（範囲の外へ出ない）', () => {
    const picked: AnchorEntry[] = [];
    renderBig(asAnchorId('k88'), (e) => picked.push(e));
    fireEvent.keyDown(screen.getByTestId('anchor-list'), { key: 'ArrowUp' });
    expect(picked.map((e) => e.anchor.id)).toEqual([asAnchorId('k88')]);
  });

  it('listbox の子は option になっている（入れ物の li は木から外す）', () => {
    renderBig(asAnchorId('k100'));
    const list = screen.getByTestId('anchor-list');
    expect(list).toHaveAttribute('role', 'listbox');
    for (const li of Array.from(list.querySelectorAll('li'))) {
      expect(li.getAttribute('role')).toBe('presentation');
    }
    expect(list.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
  });
});

describe('B1297: 存続期間の年月日は、桁区切りや全角の文字を共通の読み方に渡す', () => {
  it.each(['1,200','１２００','１，２００'])('開始 %s、月日を全角で入力する', (typedYear) => {
    const intents = renderEditor(asAnchorId('a1'));
    fireEvent.change(startYear(), {target:{value:typedYear}});
    expect(startYear().value).toBe(typedYear);
    fireEvent.click(startMonthToggle());
    fireEvent.change(startMonth(), {target:{value:'２'}});
    expect(startMonth().value).toBe('２');
    fireEvent.click(startDayToggle());
    fireEvent.change(startDay(), {target:{value:'２９'}});
    expect(startDay().value).toBe('２９');
    expect(intents()).toEqual([expect.objectContaining({newStart: timePointYearMonthDay(1200,2,29)})]);
  });
  it('終了年も桁区切りを失わない',()=>{
    const intents = renderEditor(asAnchorId('a1'));
    const end = screen.getByTestId('anchor-interval-end-a1-year') as HTMLInputElement;
    fireEvent.change(end,{target:{value:'１，６００'}});
    expect(end.value).toBe('１，６００');
    expect(intents()).toEqual([expect.objectContaining({newEnd:timePointYear(1600)})]);
  });
});
