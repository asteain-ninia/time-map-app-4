// 読み込んだファイルの不整合を直す画面。不整合ごとに 1 行を出し、直し方を選ばせる。
// 全部選ぶと［修復して読み込む］を押せる。［読み込みを中止］は null を返す。
//
// - 直し方が 1 つしか無い行は、選ばせずに「こう直します: …」と出す。
// - どの行も、最初（おすすめ）の直し方を選んだ状態で始める。
// - 内部の ID や項目名は、画面に出さない。
//
// 見つけることと直すことは、`checkConsistency` などの側が行う。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { formatTimePoint } from '../timeline/time-display';
import { DraggablePanel } from '../shell/DraggablePanel';
import { useModalKeydown } from '../a11y/index';
import type {
  ConsistencyReport,
  Inconsistency,
} from '../../domain/persistence/index';
import {
  allChoicesMade,
  applyChosenRepairs,
  CHOOSE_SUBTRACTION,
  REPAIR_OUTCOME,
  type RepairChoice,
  buildRepairRows,
  defaultRepairChoices,
  describeInconsistency,
  describeInconsistencyDetail,
  repairOptionText,
  setRepairChoice,
  type RepairChoices,
  type RepairRowContext,
} from './repair-flow';
import { repairTargetLabel, type RepairNamer } from './repair-names';
import { conflictShapesFor, initialRepairPriority, repairConflict, type SubtractRejection } from './repair-overlap-subtract';
import { ConflictResolutionModal } from '../conflict/ConflictResolutionModal';
import { PROCESS_STATUS, REJECTION_KIND } from '../../domain/consistency/index';
import { createCommandResult, createStateSwapCommand, defineCommandKind } from '../../domain/command/index';
import type { FeatureId } from '../../domain/ids';
import { REPAIR_DIALOG_TEXT, REPAIR_STRINGS } from './strings';

export interface RepairDialogProps {
  /** 不整合の報告（空ではない）。 */
  readonly report: ConsistencyReport;
  /** 選んだ直し方を返す。null なら読み込みを中止する。 */
  readonly onResolve: (choices: RepairChoices | null) => void;
  /** 1 回目の修復で解消しなかったときに、その旨を一覧の上に出す。 */
  readonly unresolved?: boolean;
  readonly zIndex?: number;
  /**
   * 地物を名前で呼ぶための参照先（{@link buildRepairNamer}）。無ければ、報告の名前の欄だけを
   * 使う。
   */
  readonly namer?: RepairNamer | undefined;
  /**
   * 選択肢を並べるために参照する、読み込み済みのプロジェクト。修正時に使う行と同じものを渡す。
   * 無ければ、報告だけで並べる。
   */
  readonly context?: RepairRowContext | undefined;
}

/** 不整合の歴史上の時点か期間。無ければ null。 */
function timeScopeOf(inc: Inconsistency, halfOpen = false): string | null {
  if (inc.atTime !== undefined) {
    return `${REPAIR_STRINGS.fieldTime}: ${formatTimePoint(inc.atTime)}`;
  }
  if (inc.timeRange !== undefined) {
    const end = inc.timeRange.end === null ? null : formatTimePoint(inc.timeRange.end);
    return (halfOpen ? REPAIR_DIALOG_TEXT.overlapRangeScope : REPAIR_DIALOG_TEXT.rangeScope)(REPAIR_STRINGS.fieldRange, formatTimePoint(inc.timeRange.start), end);
  }
  return null;
}

export function RepairDialog(props: RepairDialogProps): JSX.Element {
  const { report, onResolve, unresolved, zIndex, namer, context } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);

  const rows = useMemo(() => buildRepairRows(report, context), [report, context]);
  // どの行も最初（おすすめ）の方法を選んだ状態から始める。
  const [choices, setChoices] = useState<RepairChoices>(() => defaultRepairChoices(rows));

  const complete = allChoicesMade(rows, choices);
  const [subtracting, setSubtracting] = useState(false);
  const selectedChoices = useRef<RepairChoices | null>(null);
  const conflicts = useMemo(() => context === undefined ? [] : rows.flatMap(row => {
    if (choices.get(row.index) !== CHOOSE_SUBTRACTION) return [];
    const c = repairConflict(context.project, row.inconsistency, String(row.index));
    if (c === undefined) return [];
    const name = (id: FeatureId, original: string) => namer === undefined ? original : repairTargetLabel(namer.featureInfo(id), c.a.displayName === c.b.displayName);
    return [{ ...c, a: { ...c.a, displayName: name(c.a.featureId, c.a.displayName) }, b: { ...c.b, displayName: name(c.b.featureId, c.b.displayName) } }];
  }), [context, rows, choices, namer]);

  const choose = useCallback((index: number, optionId: RepairChoice) => {
    setChoices((prev) => setRepairChoice(prev, index, optionId));
  }, []);

  // Esc は読み込みの中止。
  const abort = useCallback(() => onResolve(null), [onResolve]);
  const onKeyDown = useModalKeydown(rootRef, abort);

  useEffect(() => {
    rootRef.current?.focus();
  }, [subtracting]);

  if (subtracting && context !== undefined && conflicts.length > 0) {
    const drafts = new Map<string, FeatureId>();
    for (const c of conflicts) {
      const priority = initialRepairPriority(c, context.project);
      if (priority !== undefined) drafts.set(c.id, priority);
    }
    return <ConflictResolutionModal
      repair
      pending={{ status: PROCESS_STATUS.ConflictsPending, conflicts, trialState: context.project, unresolvedConflictIds: conflicts.filter(c => !drafts.has(c.id)).map(c => c.id) }}
      initialDrafts={drafts}
      showGuide={false}
      shapesFor={conflictShapesFor}
      onCancel={() => setSubtracting(false)}
      applyResolutionsWithProgress={(resolutions, request) => {
        let next = choices;
        for (const r of resolutions) next = setRepairChoice(next, Number(r.conflictId), { adjust: r.adjustFeatureId });
        const tested = applyChosenRepairs(context.project, rows, next, context.calendar);
        if (tested.outcome === REPAIR_OUTCOME.Incomplete) {
          request.onFinished({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: REPAIR_DIALOG_TEXT.subtractRejected });
          return;
        }
        if (tested.outcome === REPAIR_OUTCOME.Unresolved && tested.subtractionRejected !== undefined) {
          const messages: Record<SubtractRejection | 'new-inconsistency', string> = REPAIR_DIALOG_TEXT.subtractRejectedByReason;
          request.onFinished({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: messages[tested.subtractionRejected] });
          return;
        }
        selectedChoices.current = next;
        request.onFinished({ status: PROCESS_STATUS.Committed, state: tested.project,
          command: createStateSwapCommand(defineCommandKind('repair-overlap-preview'), REPAIR_DIALOG_TEXT.subtract, context.project, tested.project, createCommandResult({})) });
      }}
      onCommitted={() => { if (selectedChoices.current !== null) onResolve(selectedChoices.current); }}
    />;
  }
  return (
    <div
      className="repair-modal-root"
      data-testid="repair-modal-root"
      role="dialog"
      aria-modal="true"
      aria-label={REPAIR_STRINGS.title}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <DraggablePanel
        id="repair-dialog"
        title={REPAIR_STRINGS.title}
        initialPosition="center"
        zIndex={zIndex ?? 1000}
        onClose={() => onResolve(null)}
      >
        <div className="repair-dialog" data-testid="repair-dialog">
          <p className="repair-dialog__intro">{REPAIR_STRINGS.intro}</p>
          {unresolved === true && (
            <p className="repair-dialog__unresolved" role="alert" data-testid="repair-unresolved">
              {REPAIR_STRINGS.unresolved}
            </p>
          )}

          <ul className="repair-dialog__list" data-testid="repair-list">
            {rows.map((row) => {
              const scope = timeScopeOf(row.inconsistency, row.slices !== undefined);
              const detail = describeInconsistencyDetail(row.inconsistency);
              const single = row.options.length === 1 ? row.options[0] : undefined;
              return (
                <li
                  key={row.index}
                  className="repair-row"
                  data-testid={`repair-row-${String(row.index)}`}
                >
                  <p className="repair-row__summary">
                    {describeInconsistency(row.inconsistency, namer)}
                  </p>
                  {scope !== null && <p className="repair-row__time">{scope}</p>}
                  {detail !== null && <p className="repair-row__detail">{detail}</p>}
                  {row.note !== undefined && (
                    <p className="repair-row__note" data-testid={`repair-note-${String(row.index)}`}>
                      {row.note}
                    </p>
                  )}

                  {/* 直し方が 1 つなら選ばせない。 */}
                  {single !== undefined ? (
                    <p
                      className="repair-row__fix"
                      data-testid={`repair-fix-${String(row.index)}`}
                    >
                      {REPAIR_STRINGS.fixLabel}
                      {repairOptionText(single, row.inconsistency, namer)}
                    </p>
                  ) : (
                    <fieldset className="repair-row__options">
                      <legend className="repair-row__options-legend">
                        {REPAIR_STRINGS.chooseLegend}
                      </legend>
                      {row.options.map((option) => (
                        <label key={option.id} className="repair-row__option">
                          <input
                            type="radio"
                            name={`repair-${String(row.index)}`}
                            data-testid={`repair-option-${String(row.index)}-${option.id}`}
                            aria-label={repairOptionText(option, row.inconsistency, namer)}
                            checked={choices.get(row.index) === option.id}
                            onChange={() => choose(row.index, option.id)}
                          />
                          {repairOptionText(option, row.inconsistency, namer)}
                        </label>
                      ))}
                          {row.slices !== undefined && (
                        <label className="repair-row__option">
                          <input type="radio" name={`repair-${String(row.index)}`} data-testid={`repair-option-${String(row.index)}-${CHOOSE_SUBTRACTION}`} checked={choices.get(row.index) === CHOOSE_SUBTRACTION} onChange={() => choose(row.index, CHOOSE_SUBTRACTION)} />
                          {REPAIR_DIALOG_TEXT.subtract}
                        </label>
                      )}
                    </fieldset>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="repair-dialog__actions">
            <button
              type="button"
              className="repair-dialog__abort"
              data-testid="repair-abort"
              onClick={() => onResolve(null)}
            >
              {REPAIR_STRINGS.abort}
            </button>
            <button
              type="button"
              className="repair-dialog__apply"
              data-testid="repair-apply"
              disabled={!complete}
              onClick={() => conflicts.length > 0 ? setSubtracting(true) : onResolve(choices)}
            >
              {REPAIR_STRINGS.apply}
            </button>
          </div>
        </div>
      </DraggablePanel>
    </div>
  );
}
