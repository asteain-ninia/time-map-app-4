// 移す国が存在しない期間を越えた後に、行き先がその国の下位領域になる記録の所属変更。「存在しない期間で止める」を
// 選べば、引き継ぎは国が再び現れる年で止まり、行き先が下に入る年へ届かないので確定する。越えるを選ぶと循環になるので
// 拒否する。本物のダイアログ・予告の口・確定の束ねをつないで、予告と確定が同じ結果を返すことを検証する。

import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { checkConsistency } from '../../domain/persistence/consistency';
import type { DomainProject } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear as Y } from '../../domain/time/time-point';
import { buildEmptyProject } from '../file-ops/save-context';
import { featureByIdAt, featuresAt } from '../live-lookup';
import { createSessionStore } from '../state/store';
import { useToolPreviewNotices } from '../useToolPreviewNotices';

import { startMove } from './fixtures-commit-move';
import type { ReparentCommitOptions } from './preview-decision';
import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';

const calendar = getCalendar('gregorian');
const at = Y(1000);

/** 国 A（州 c は 1000〜1500 年と 1800 年から。A の歴史の錨は 1000 年の 1 本）と、`under` 年に A の下へ入る国 E（州 e）。 */
function world(under: number): DomainProject {
  const c = leafTile('c', 0, 0, 10, 10, 'A');
  const e = leafTile('e', 20, 0, 10, 10, 'E');
  const only = (year: number, tile: typeof c, end?: number) =>
    ({ year, features: [tile.feature], vertices: tile.vertices, ...(end === undefined ? {} : { end }) });
  const root: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history('A', [{ year: 1000, features: [aggregate('A')], vertices: [] }]),
      history('E', [
        { year: 1000, features: [aggregate('E')], vertices: [] },
        { year: under, features: [aggregate('E', 'A')], vertices: [] },
      ]),
      history('c', [only(1000, c, 1500), only(1800, c)]),
      history('e', [only(1000, e)]),
    ],
  };
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  return root;
}

function open(root: DomainProject) {
  const store = createSessionStore({ initialDomain: root, initial: { currentTime: at } });
  const { result } = renderHook(() => useToolPreviewNotices(store, calendar));
  const onConfirm = vi.fn<(decision: ParentDecision, options: ReparentCommitOptions) => void>();
  render(
    <ReparentOptionsDialog
      at={at}
      features={featuresAt(root, at)}
      plan={{ movedIds: [fid('A')], dropped: [] }}
      initialChoice={REPARENT_CHOICE.Existing}
      initialParentId={fid('E')}
      eligibility={() => null}
      message={null}
      committing={false}
      onConfirm={onConfirm}
      onCancel={() => {}}
      carryNotice={result.current.reparentCarryNoticeOf}
      absenceCrossingNotice={result.current.reparentAbsenceCrossingNoticeOf}
      cycleNotice={result.current.reparentCycleNoticeOf}
    />,
  );
  return {
    onConfirm,
    refusal: () => screen.queryByTestId('reparent-options-ineligible')?.textContent ?? '',
    button: () => screen.getByTestId('reparent-options-confirm'),
  };
}

const parentIn = (root: DomainProject, id: string, year: number) => featureByIdAt(root, Y(year), fid(id))?.parentId;

describe('行き先が、存在しない期間より後の年に移す国の下へ入る所属変更', () => {
  it('止めるなら予告も確定も通り、越えるなら予告も確定も同じ年を言って断る', () => {
    const root = world(2000);
    const h = open(root);
    expect(screen.getByTestId('reparent-absence-stop')).toBeChecked();
    expect(h.refusal()).toBe('');
    expect(h.button()).toBeEnabled();

    fireEvent.click(screen.getByTestId('reparent-absence-carry'));
    const refusal = h.refusal();
    expect(refusal).toContain('2000年');
    expect(h.button()).toBeDisabled();
    // 断っていても選び直せる。
    fireEvent.click(screen.getByTestId('reparent-absence-stop'));
    expect(h.button()).toBeEnabled();
    fireEvent.click(h.button());
    const options = h.onConfirm.mock.calls[0]![1];
    expect(options.carryAcrossAbsence).toBe(CARRY_ACROSS_ABSENCE.Stop);

    const moved = startMove(root, at, [fid('A')], parentExisting(fid('E')), options.carryAcrossAbsence);
    if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${moved.status}`);
    expect(parentIn(moved.state, 'A', 1200)).toBe(fid('E'));
    expect(parentIn(moved.state, 'A', 1900)).toBeUndefined();
    expect(parentIn(moved.state, 'E', 2100)).toBe(fid('A'));
    expect(checkConsistency(moved.state, calendar).inconsistencies).toEqual([]);

    const carried = startMove(root, at, [fid('A')], parentExisting(fid('E')), CARRY_ACROSS_ABSENCE.Carry);
    expect(carried).toMatchObject({ status: PROCESS_STATUS.Rejected, message: refusal });
  });

  it('存在しない期間より前に行き先が下へ入るなら、止めるを選んでも避けられないので、選択を出さずに断る', () => {
    const root = world(1300);
    const h = open(root);
    expect(h.refusal()).toContain('1300年');
    expect(h.button()).toBeDisabled();
    expect(screen.queryByTestId('reparent-absence-stop')).not.toBeInTheDocument();
    const stopped = startMove(root, at, [fid('A')], parentExisting(fid('E')), CARRY_ACROSS_ABSENCE.Stop);
    expect(stopped).toMatchObject({ status: PROCESS_STATUS.Rejected, message: h.refusal() });
  });

  it('行き先が、上位領域 K の終わっている間の直轄領なら、K が移す国の下で再び現れる年の手前で止まって確定する', () => {
    // K（州 k・直轄領 D）は 1500〜1700 年と、A の下で 1900 年から。A は 1800 年に D の下へ移す。
    const k = leafTile('k', 40, 0, 10, 10, 'K');
    const d = leafTile('D', 60, 0, 10, 10, 'K');
    const domain: Feature = { ...d.feature, directDomain: true };
    const a = leafTile('a', 0, 0, 10, 10, 'A');
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('A', [{ year: 1000, features: [aggregate('A')], vertices: [] }]),
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('K', [
          { year: 1500, end: 1700, features: [aggregate('K')], vertices: [] },
          { year: 1900, features: [aggregate('K', 'A')], vertices: [] },
        ]),
        history('k', [
          { year: 1500, end: 1700, features: [k.feature], vertices: k.vertices },
          { year: 1900, features: [k.feature], vertices: k.vertices },
        ]),
        history('D', [{ year: 1500, features: [domain], vertices: d.vertices }]),
      ],
    };
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const moved = startMove(root, Y(1800), [fid('A')], parentExisting(fid('D')));
    if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${moved.status}`);
    expect(parentIn(moved.state, 'A', 1850)).toBe(fid('D'));
    expect(parentIn(moved.state, 'A', 1950)).toBeUndefined();
    expect(parentIn(moved.state, 'K', 1950)).toBe(fid('A'));
    expect(checkConsistency(moved.state, calendar).inconsistencies).toEqual([]);
  });
});
