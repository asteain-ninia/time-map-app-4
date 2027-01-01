// 所属変更と結合で新しい上位領域を作る欄。
import type { ReactNode } from 'react';

import { REPARENT_STRINGS } from './strings';

interface CreateParentFieldsProps {
  readonly prefix: string;
  readonly name: string;
  readonly kindLabel: string;
  readonly top: boolean;
  readonly onNameChange: (value: string) => void;
  readonly onKindChange: (value: string) => void;
  readonly onTopChange: (value: boolean) => void;
  readonly picker: ReactNode;
}

export function CreateParentFields(props: CreateParentFieldsProps): JSX.Element {
  const { prefix, name, kindLabel, top, onNameChange, onKindChange, onTopChange, picker } = props;
  return (
    <div className="reparent-options-dialog__branch">
      <input
        type="text"
        className="reparent-options-dialog__text"
        data-testid={`${prefix}-parent-create-name`}
        aria-label={REPARENT_STRINGS.parentCreateNameLabel}
        placeholder={REPARENT_STRINGS.parentCreateNameLabel}
        value={name}
        onChange={e => onNameChange(e.target.value)}
      />
      <input
        type="text"
        className="reparent-options-dialog__text"
        data-testid={`${prefix}-parent-create-kind`}
        aria-label={REPARENT_STRINGS.parentCreateKindLabel}
        placeholder={REPARENT_STRINGS.parentCreateKindLabel}
        value={kindLabel}
        onChange={e => onKindChange(e.target.value)}
      />
      <fieldset className="reparent-options-dialog__terminal">
        <legend>{REPARENT_STRINGS.parentCreateTerminalHeading}</legend>
        <label className="reparent-options-dialog__choice">
          <input
            type="radio"
            name={`${prefix}-create-terminal`}
            data-testid={`${prefix}-create-terminal-top`}
            checked={top}
            onChange={() => onTopChange(true)}
          />
          {REPARENT_STRINGS.parentCreateTerminalTop}
        </label>
        <label className="reparent-options-dialog__choice">
          <input
            type="radio"
            name={`${prefix}-create-terminal`}
            data-testid={`${prefix}-create-terminal-under`}
            checked={!top}
            onChange={() => onTopChange(false)}
          />
          {REPARENT_STRINGS.parentCreateTerminalUnder}
        </label>
        {!top && picker}
      </fieldset>
    </div>
  );
}
