// 存在しない期間の後に再び存在する地物を、確定の変更に含めるかの選択（B389）。
//
// 所属変更の確認（`ReparentOptionsDialog.tsx`）と結合の確認（`ui/merge/MergeOptionsDialog.tsx`）が、同じ欄をこの 1 か所から
// 使う（教訓 §5.44）。文・見た目の組の名前（`classNames`）・試験の名前の頭（`testIdPrefix`）だけを差し替える。
// 出すかどうかは呼ぶ側が決める（そのような期間が無ければ出さない）。

import { CARRY_ACROSS_ABSENCE, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { ChoiceFieldset } from '../shell/ChoiceFieldset';

export interface AbsenceCrossingChoiceProps {
  /** 存在しない期間の知らせ（地物と期間ごとに 1 行）。 */
  readonly lines: readonly string[];
  readonly value: CarryAcrossAbsence;
  readonly onChange: (value: CarryAcrossAbsence) => void;
  readonly text: { readonly heading: string; readonly stop: string; readonly carry: string };
  readonly classNames: { readonly section: string; readonly note: string; readonly choice: string };
  /** `<頭>-absence-crossing`・`<頭>-absence-stop`・`<頭>-absence-carry` になる。 */
  readonly testIdPrefix: string;
}

export function AbsenceCrossingChoice(props: AbsenceCrossingChoiceProps): JSX.Element {
  const { text, testIdPrefix, ...rest } = props;
  return (
    <ChoiceFieldset
      {...rest}
      heading={text.heading}
      options={([CARRY_ACROSS_ABSENCE.Stop, CARRY_ACROSS_ABSENCE.Carry] as const).map((choice) => ({
        value: choice,
        label: text[choice],
        testId: `${testIdPrefix}-absence-${choice}`,
      }))}
      testId={`${testIdPrefix}-absence-crossing`}
    />
  );
}
