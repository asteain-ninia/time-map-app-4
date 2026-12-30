// 「ほかの錨から項目を写す」の確認画面。選んだ歴史の錨の項目を表に並べ、項目ごとに 1 つ古い錨か 1 つ新しい錨から
// 写すかを選ぶ。確定は 1 回の操作で、書き換えはこの画面の外（`useAnchorEdit.ts`）で行う。

import { useEffect, useMemo, useRef, useState } from 'react';

import { usesAreaStyle } from '../../domain/coloring';
import {
  ANCHOR_EDIT_CELL,
  ANCHOR_EDIT_ITEM,
  ANCHOR_EDIT_SOURCE,
  type AnchorEditCell,
  type AnchorEditChoices,
  type AnchorEditItem,
  type AnchorEditRecord,
  type AnchorEditSource,
  type AnchorEditTable,
} from '../../domain/editing/anchor-edit';
import { keepFocusOnBackdropPress, useModalKeydown, useModalRegistration } from '../a11y/index';
import { FEATURE_NAME_TEXT } from '../strings';
import { formatTimePoint } from '../timeline/time-display';

import { ANCHOR_EDIT_STRINGS as S } from './anchor-edit-strings';
import { anchorEditValueText, anchorShapeFigures, type AnchorEditValueContext } from './anchor-edit-values';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './messages';

export interface AnchorEditDialogProps {
  readonly table: AnchorEditTable;
  readonly context: AnchorEditValueContext;
  /** 選んだ上位領域を写すと、下位領域を失う地物に起きること。 */
  readonly impactLines: (parent: AnchorEditChoices['parent']) => readonly string[];
  readonly onConfirm: (choices: AnchorEditChoices) => void;
  readonly onCancel: () => void;
  readonly onModalChange?: (open: boolean) => void;
}

const SOURCES: readonly AnchorEditSource[] = [ANCHOR_EDIT_SOURCE.Older, ANCHOR_EDIT_SOURCE.Newer];

/** 写せない理由（写せるなら null）。 */
function blockedText(cell: AnchorEditCell): string | null {
  switch (cell) {
    case ANCHOR_EDIT_CELL.Differs:
      return null;
    case ANCHOR_EDIT_CELL.Same:
      return S.same;
    case ANCHOR_EDIT_CELL.NoAnchor:
      return S.noAnchor;
    case ANCHOR_EDIT_CELL.NotHeld:
      return S.notHeld;
  }
}

export function AnchorEditDialog({ table, context, impactLines, onConfirm, onCancel, onModalChange }: AnchorEditDialogProps): JSX.Element {
  const [choices, setChoices] = useState<AnchorEditChoices>({});
  // 試算は確定 1 回分の時間がかかる。結果は上位領域の選択だけで決まるので、名前や色を選び直したときは試算しない。
  const impacts = useMemo(() => impactLines(choices.parent), [choices.parent, impactLines]);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalRegistration(onModalChange, true);
  const onKeyDown = useModalKeydown(dialogRef, onCancel);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const { target, sources, rows } = table;
  const colors = SOURCES.flatMap((side) => sources[side]?.feature.color ?? []);
  const own = target.feature.color;
  const showSelected = colors.some((c) => c.selectedColor !== own.selectedColor || c.selectedOpacity !== own.selectedOpacity);
  const area = usesAreaStyle(target.feature.kind);
  const showBorder = area && colors.some((c) => c.borderColor !== own.borderColor);
  const showPalette = area && colors.some((c) => c.paletteTheme !== own.paletteTheme);
  const figures = useMemo(() => anchorShapeFigures([target, sources.older, sources.newer]), [target, sources]);
  const startOf = (record: AnchorEditRecord | undefined): string | null =>
    record === undefined ? null : formatTimePoint(record.entry.start);
  const start = formatTimePoint(target.entry.start);
  const title = S.title(FEATURE_NAME_TEXT.quoted(target.feature.attributes.name), start);
  const copyable = rows.some(({ cells }) => SOURCES.some((source) => cells[source] === ANCHOR_EDIT_CELL.Differs));
  const chosen = Object.keys(choices).length > 0;
  const blockedReason = !copyable ? S.nothingToCopy : chosen ? null : S.nothingChosen;

  const choose = (item: AnchorEditItem, source: AnchorEditSource | null): void =>
    setChoices((before) => {
      const next: Partial<Record<AnchorEditItem, AnchorEditSource>> = { ...before };
      if (source === null) delete next[item];
      else next[item] = source;
      return next;
    });

  /** 値の言葉と、色の見本か形の図。 */
  const value = (record: AnchorEditRecord, item: AnchorEditItem, figure: number): JSX.Element => {
    const path = item === ANCHOR_EDIT_ITEM.Shape ? figures?.paths[figure] : undefined;
    const color = record.feature.color;
    const isColor = item === ANCHOR_EDIT_ITEM.Color;
    return (
      <>
        {path !== undefined && (
          <svg className="anchor-edit__figure" viewBox={figures?.viewBox} aria-hidden="true">
            <path d={path} fillRule="evenodd" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        <span className="anchor-edit__value">
          {isColor && (
            <span className="anchor-edit__swatch" style={{ backgroundColor: color.fillColor }} aria-hidden="true" />
          )}
          {anchorEditValueText(record, item, context)}
        </span>
        {isColor && showSelected && (
          <span className="anchor-edit__value">
            <span className="anchor-edit__swatch" style={{ backgroundColor: color.selectedColor }} aria-hidden="true" />
            {STYLE_STRINGS.selectedColorLabel} {color.selectedColor}{S.valueSeparator}{S.opacity(color.selectedOpacity.toLocaleString('ja-JP'))}
          </span>
        )}
        {isColor && showBorder && <span className="anchor-edit__value">{PROPERTY_STRINGS.borderColorLabel} {color.borderColor}</span>}
        {isColor && showPalette && <span className="anchor-edit__value">{STYLE_STRINGS.paletteLabel} {color.paletteTheme}</span>}
      </>
    );
  };

  return (
    <div className="impact-confirm-root" data-testid="anchor-edit-root">
      <div
        className="impact-confirm-backdrop"
        data-testid="anchor-edit-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="impact-confirm-dialog anchor-edit"
        data-testid="anchor-edit"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <h3 className="impact-confirm-dialog__title">{title}</h3>
        <p className="impact-confirm-dialog__message">{S.description}</p>
        <table className="anchor-edit__table">
          <thead>
            <tr>
              <th scope="col">{S.itemHeading}</th>
              <th scope="col">{S.targetHeading(start)}</th>
              <th scope="col">{S.olderHeading(startOf(sources.older))}</th>
              <th scope="col">{S.newerHeading(startOf(sources.newer))}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item, cells }) => (
              <tr key={item} data-testid={`anchor-edit-row-${item}`}>
                <th scope="row">{S.items[item]}</th>
                <td>
                  {value(target, item, 0)}
                  <label className="anchor-edit__choice">
                    <input
                      type="radio"
                      name={`anchor-edit-${item}`}
                      data-testid={`anchor-edit-${item}-keep`}
                      aria-label={`${S.items[item]} ${S.keep}`}
                      checked={choices[item] === undefined}
                      onChange={() => choose(item, null)}
                    />
                    {S.keep}
                  </label>
                </td>
                {SOURCES.map((source, i) => {
                  const record = sources[source];
                  const cell = cells[source];
                  const blocked = blockedText(cell);
                  const shown = cell === ANCHOR_EDIT_CELL.Differs || cell === ANCHOR_EDIT_CELL.Same;
                  return (
                    <td key={source} className={blocked === null ? undefined : 'anchor-edit__cell--blocked'}>
                      {record !== undefined && shown && value(record, item, i + 1)}
                      <label className="anchor-edit__choice">
                        <input
                          type="radio"
                          name={`anchor-edit-${item}`}
                          data-testid={`anchor-edit-${item}-${source}`}
                          aria-label={`${S.items[item]} ${source === ANCHOR_EDIT_SOURCE.Older ? S.olderHeading(null) : S.newerHeading(null)} ${blocked ?? S.copy}`}
                          disabled={blocked !== null}
                          checked={choices[item] === source}
                          onChange={() => choose(item, source)}
                        />
                        {blocked ?? S.copy}
                      </label>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {blockedReason !== null && (
          <p className="impact-confirm-dialog__note" data-testid="anchor-edit-blocked">{blockedReason}</p>
        )}
        <div role="status">
          {impacts.map((line) => <p key={line} className="impact-confirm-dialog__note">{line}</p>)}
        </div>
        <p className="impact-confirm-dialog__note">{PROPERTY_STRINGS.impactUndoNote}</p>
        <div className="impact-confirm-dialog__footer anchor-edit__footer">
          <button type="button" data-testid="anchor-edit-cancel" onClick={onCancel}>
            {PROPERTY_STRINGS.impactCancel}
          </button>
          <button
            type="button"
            className="anchor-edit__confirm"
            data-testid="anchor-edit-confirm"
            disabled={blockedReason !== null}
            title={blockedReason ?? undefined}
            onClick={() => onConfirm(choices)}
          >
            {S.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
