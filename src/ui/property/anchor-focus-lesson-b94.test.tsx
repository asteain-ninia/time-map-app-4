// §5.87: jsdom だけでは閉じた details の中でも focus が成功してしまう。欄がフォーカスを当てる
// 「その瞬間」の祖先要素を確認して、後から親が開いただけの成功と区別する。
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { asAnchorId, asFeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { anchorRowsOf } from './anchor-diff';
import { AnchorList } from './AnchorList';
import { intervalDraftOf, readIntervalDraft } from './interval-draft';

const calendar = getCalendar('gregorian');
const featureId = asFeatureId('f');
const anchorId = asAnchorId('first');
const at = timePointYear(1000);
const entry = createAnchorEntry(
  createAnchor(anchorId, createAnchorSnapshot([], createVertexStore([]))), at, null,
);
const entries = [entry];
const rows = anchorRowsOf(entries);

function scene(n: number, selected = anchorId): JSX.Element {
  const draft = intervalDraftOf(entry);
  if (draft === null) throw new Error('存続期間の下書きが作れない');
  return (
    <details data-testid="outer-section">
      <summary>outer</summary>
      <details data-testid="middle-section">
        <summary>middle</summary>
        <AnchorList
          rows={rows}
          featureIdForDiff={featureId}
          currentTime={at}
          calendar={calendar}
          selectedAnchorId={anchorId}
          onSelectAnchor={() => undefined}
          intervalEditing={{
            featureId, draft, reading: readIntervalDraft(featureId, draft, entry, entries, calendar),
            onDraftChange: () => undefined, onDeleteAnchor: () => undefined, onDeleteRefusal: () => undefined, textHistoryKey: '0',
          }}
          openIntervalEditor={{ anchorId: selected, field: 'start', n }}
        />
      </details>
    </details>
  );
}

function ancestorDetails(field: HTMLElement): HTMLDetailsElement[] {
  const ancestors: HTMLDetailsElement[] = [];
  for (let detail = field.closest('details'); detail !== null;
    detail = detail.parentElement?.closest('details') ?? null) {
    ancestors.push(detail);
  }
  return ancestors;
}

describe('§5.87 畳んだ祖先を開いてから開始年に焦点を置く', () => {
  it.each([false, true])('外側が開いているか %s にかかわらず、全祖先を開いた瞬間の後に focus', (outerOpen) => {
    const { rerender } = render(scene(0));
    const field = screen.getByTestId<HTMLInputElement>('anchor-interval-start-first-year');
    const ancestors = ancestorDetails(field);
    expect(ancestors.map((detail) => detail.dataset.testid)).toEqual([
      'anchor-interval-first', 'middle-section', 'outer-section',
    ]);
    ancestors[2]!.open = outerOpen;
    expect(ancestors.map((detail) => detail.open)).toEqual([false, false, outerOpen]);

    const observed: boolean[][] = [];
    const nativeFocus = field.focus.bind(field);
    const spy = vi.spyOn(field, 'focus').mockImplementation((options) => {
      const states = ancestorDetails(field).map((detail) => detail.open);
      observed.push(states);
      // 折りたたんだ祖先があるなら、実ブラウザのようにフォーカスを受け取れないものとして扱う。
      if (states.every(Boolean)) nativeFocus(options);
    });
    try {
      rerender(scene(1, asAnchorId('another')));
      expect(observed).toEqual([]);
      expect(ancestors.map((detail) => detail.open)).toEqual([false, false, outerOpen]);
      rerender(scene(2));
      expect(screen.getByTestId('anchor-interval-start-first-year')).toBe(field);
      expect(observed).toEqual([[true, true, true]]);
      expect(document.activeElement).toBe(field);
      // 同じ合図の再描画は、利用者が畳んだ状態を勝手に開かない。
      ancestors[1]!.open = false;
      rerender(scene(2));
      expect(observed).toEqual([[true, true, true]]);
      expect(ancestors[1]!.open).toBe(false);
      rerender(scene(3));
      expect(observed).toEqual([[true, true, true], [true, true, true]]);
    } finally {
      spy.mockRestore();
    }
  });
});
