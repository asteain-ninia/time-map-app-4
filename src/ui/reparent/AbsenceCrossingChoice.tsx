// 存在しない期間の後に再び存在する地物を、確定の変更に含めるかどうかの選択部品。所属変更と結合の
// 確認画面で使い、文言・クラス名・testid の接頭辞だけを変える。表示するかどうかは呼び出し元が
// 決める。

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
