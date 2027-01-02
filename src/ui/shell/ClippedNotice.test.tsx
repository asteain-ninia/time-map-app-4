// B734: 帯の枠に入り切らない断りの全文を、地図の上に出す。
// jsdom は寸法を測れないので、枠の幅と文の幅を差し替えて「いつ出すか」だけを見る。実寸は `e2e/b734-long-notice.spec.ts`。
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClippedNotice } from './ClippedNotice';
import { OptionBarStore } from './option-bar';
import { StatusMessageStore } from './status-message';

const LONG = '長い断りの文。次にできること。';
const OTHER = '別の長い断りの文。次にできること。';
/** 枠に入る文字の数。 */
const FITS = 5;

function mount(): { optionBar: OptionBarStore; status: StatusMessageStore } {
  const optionBar = new OptionBarStore();
  const status = new StatusMessageStore();
  const Bars = (): JSX.Element => (
    <>
      <span className="option-bar__next-text" />
      <span className="statusbar__frame--result">
        <span className="statusbar__result-text" />
      </span>
      <ClippedNotice optionBar={optionBar} status={status} />
    </>
  );
  render(<Bars />);
  // 帯の代わり: ストアの文を、計測対象の要素へ写す（本物の帯と同じく、通知の描画より先に入る）。
  const copy = (): void => {
    document.querySelector('.option-bar__next-text')!.textContent = optionBar.get().nextStep ?? '';
    document.querySelector('.statusbar__result-text')!.textContent = status.get()?.text ?? '';
  };
  optionBar.subscribe(copy);
  status.subscribe(copy);
  return { optionBar, status };
}

const shown = (): string | null => screen.queryByTestId('clipped-notice')?.textContent ?? null;

describe('ClippedNotice（B734）', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(FITS);
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent?.length ?? 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('枠で切れた断りだけを出し、普通の案内と、枠に入る断りは出さない', () => {
    const { optionBar } = mount();
    expect(shown()).toBeNull();
    act(() => optionBar.setNextStep(LONG));
    expect(shown()).toBeNull();
    act(() => optionBar.setNextStep(LONG, [], null, true));
    expect(shown()).toBe(LONG);
    act(() => optionBar.setNextStep('短い断り', [], null, true));
    expect(shown()).toBeNull();
  });

  it('ステータスバーは失敗だけを出し、閉じると一緒に消える', () => {
    const { status } = mount();
    act(() => status.success(LONG));
    expect(shown()).toBeNull();
    act(() => status.failure(LONG));
    expect(shown()).toBe(LONG);
    act(() => status.clear());
    expect(shown()).toBeNull();
  });

  it('両方で切れているときは「次の一手」の断りを 1 つだけ出す', () => {
    const { optionBar, status } = mount();
    act(() => {
      status.failure(OTHER);
      optionBar.setNextStep(LONG, [], null, true);
    });
    expect(shown()).toBe(LONG);
    act(() => optionBar.setNextStep(null));
    expect(shown()).toBe(OTHER);
  });

  it('同じ断りの全文がオプションバーで読めるときは、ステータスバーで切れていても重ねない', () => {
    const { optionBar, status } = mount();
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('statusbar__result-text') ? FITS + 1 : 0;
    });
    act(() => {
      status.failure(LONG);
      optionBar.setNextStep(LONG, [], null, true);
    });
    expect(shown()).toBeNull();
  });
});
