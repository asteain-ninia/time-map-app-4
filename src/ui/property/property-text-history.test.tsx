// 右サイドバーの名前の欄の Ctrl+Z の履歴を、いつ捨てていつ残すか（B393・B507）。
/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createPointFeature, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId, type FeatureId } from '../../domain/ids';
import { ownerLookupFromMap } from '../../domain/selection';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonth, type TimePoint } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { BLOCKED, pressHistoryKey, typeInto } from '../../test-support/text-typing';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { buildDefaultKeymap } from '../shell/default-keymap';
import { useShortcuts } from '../shell/useShortcuts';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { PropertyDraftStatusStore } from './draft-status';
import { existenceIndexOfSeries } from './fixtures-existence-lookup';
import { PROPERTY_STRINGS } from './messages';
import { PropertyDraftConfirm } from './PropertyDraftConfirm';
import { PropertyPanel } from './PropertyPanel';

const CALENDAR = getCalendar('gregorian');
const KEYMAP = buildDefaultKeymap();
const REGISTRY = new CommandRegistry();
const mapUndo = vi.fn();
REGISTRY.register(COMMAND_ID.EditUndo, { run: mapUndo });

const A = asFeatureId('A');
const B = asFeatureId('B');
/** 2 つとも同じ名前にする。欄の値が同じなら、値の違いでは履歴は捨てられない。 */
const featureAt = (id: FeatureId): Feature | null =>
  id === A || id === B
    ? createPointFeature(
        id,
        createBasicAttributes('国', 1100, 1900),
        pointLineColorOf(createColorInfo(true, '#111111', '#222222', '#333333')),
        asVertexId(`${id}-v`),
      )
    : null;

/** 1100 年から続く歴史の錨 1 本。右サイドバーに存続期間の欄が出る。 */
const SERIES: AnchorSeries = {
  entries: [createAnchorEntry(
    createAnchor(asAnchorId('a1'), createAnchorSnapshot([], createVertexStore([]))), timePointYear(1100), null,
  )],
};

function mount(series: AnchorSeries | null = null) {
  const store = createSessionStore<Record<string, never>>({
    initialDomain: {},
    initial: { mode: EDIT_MODE.Edit, activeFeature: A, currentTime: timePointYear(1500) },
  });
  const draftStatus = new PropertyDraftStatusStore();
  let confirmFeature: (at: typeof featureAt) => void = () => {};
  function Host(): JSX.Element {
    const [lookup, setLookup] = useState({ featureAt });
    confirmFeature = (at) => setLookup({ featureAt: at });
    useShortcuts({ keymap: KEYMAP, registry: REGISTRY, mode: EDIT_MODE.Edit });
    return (
      <>
        <PropertyPanel
          store={store}
          draftStatus={draftStatus}
          featureLookup={lookup}
          anchorLookup={{
            anchorSeriesOf: () => series,
            existenceIndex: () => existenceIndexOfSeries(CALENDAR, series === null ? [] : [series]),
          }}
          editDispatch={{ dispatchEdit: () => {} }}
          {...(series === null ? {} : {
            anchorIntervalDispatch: { dispatchAnchorInterval: () => {}, dispatchPropertySave: () => {} },
          })}
          calendar={CALENDAR}
          ownerLookup={ownerLookupFromMap(new Map())}
        />
        <PropertyDraftConfirm draftStatus={draftStatus} />
      </>
    );
  }
  render(<Host />);
  name().focus();
  return {
    goTo: (time: TimePoint) => act(() => store.getState().setCurrentTime(time, TIME_CHANGE_SOURCE.NumericJump)),
    /** 取り消し・やり直しなどで、記録にある地物の姿が替わる。 */
    confirm: (at: typeof featureAt) => act(() => confirmFeature(at)),
    choose: (id: FeatureId) => act(() => store.getState().setActiveFeature(id)),
  };
}
const name = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
/** 打って消し、確定済みの名前へ戻す（未確定の変更は無く、文字の履歴だけが残る）。 */
function typeAndErase(): void {
  typeInto(name(), '国x');
  typeInto(name(), '国', 'deleteContentBackward');
}
/** Ctrl+Z が欄の文字を変えず、地図の操作を戻す。 */
function expectMapUndo(value: string): void {
  expect(pressHistoryKey('z', name())).toEqual(BLOCKED);
  expect(name()).toHaveValue(value);
  expect(mapUndo).toHaveBeenCalledTimes(1);
}

beforeEach(() => vi.clearAllMocks());

describe('右サイドバーの名前の欄の文字の履歴', () => {
  it('打って消しただけなら、履歴は残る', () => {
    mount();
    typeAndErase();
    pressHistoryKey('z', name());
    expect(name()).toHaveValue('国x');
    expect(mapUndo).not.toHaveBeenCalled();
  });

  it('保存した後は捨てる', () => {
    mount();
    typeInto(name(), '国x');
    fireEvent.click(screen.getByTestId('save-button'));
    expectMapUndo('国x');
  });

  it('別の地物へ移ったら、名前が同じでも捨てる', () => {
    const { choose } = mount();
    typeAndErase();
    choose(B);
    expectMapUndo('国');
  });

  it('未確定の変更が無ければ、同じ年の中で月へ移っただけでも捨てる', () => {
    const { goTo } = mount();
    typeAndErase();
    goTo(timePointYearMonth(1500, 2));
    expectMapUndo('国');
  });

  it('未確定の変更があれば、同じ年の中で月へ移っても残り、戻し切った後もやり直せる', () => {
    const { goTo } = mount();
    typeInto(name(), '国x');
    goTo(timePointYearMonth(1500, 2));
    expect(name()).toHaveValue('国x');
    pressHistoryKey('z', name());
    expect(name()).toHaveValue('国');
    pressHistoryKey('y', name());
    expect(name()).toHaveValue('国x');
    expect(mapUndo).not.toHaveBeenCalled();
  });

  it('存続期間に未確定の変更を残したまま、取り消しで確定済みの種別が替わったら、名前が同じでも捨てる', () => {
    const { confirm } = mount(SERIES);
    typeAndErase();
    const start = screen.getByTestId<HTMLInputElement>('anchor-interval-start-a1-year');
    typeInto(start, '1050');
    confirm((id) => {
      const feature = featureAt(id);
      return feature === null ? null : { ...feature, kindLabel: '王国' };
    });
    expect(start).toHaveValue('1050');
    expect(pressHistoryKey('z', name())).toEqual(BLOCKED);
    expect(name()).toHaveValue('国');
  });

  it('月へ移った後に別の年へ動かし、［元の場所に戻る］を選んでも残る', () => {
    const { goTo } = mount();
    typeInto(name(), '国x');
    goTo(timePointYearMonth(1500, 2));
    goTo(timePointYear(1600));
    fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
    expect(name()).toHaveValue('国x');
    pressHistoryKey('z', name());
    expect(name()).toHaveValue('国');
    expect(mapUndo).not.toHaveBeenCalled();
  });
});
