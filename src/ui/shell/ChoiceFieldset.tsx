// 確定前の画面に表示する、通知の行と、1 つを選ぶ選択肢の欄。文言とスタイルの名前は呼び出し側が
// 渡す。

export interface ChoiceFieldsetProps<V extends string> {
  /** 知らせ（1 行ずつ）。 */
  readonly lines: readonly string[];
  readonly value: V;
  readonly onChange: (value: V) => void;
  readonly heading: string;
  readonly options: readonly { readonly value: V; readonly label: string; readonly testId: string }[];
  readonly classNames: { readonly section: string; readonly note: string; readonly choice: string };
  /** 欄の試験の名前。ラジオボタンの組の名前にも使う。 */
  readonly testId: string;
}

export function ChoiceFieldset<V extends string>(props: ChoiceFieldsetProps<V>): JSX.Element {
  const { lines, value, onChange, heading, options, classNames, testId } = props;
  return (
    <fieldset className={classNames.section} data-testid={testId}>
      <legend>{heading}</legend>
      {lines.map((line, i) => (
        <p key={`${String(i)}-${line}`} className={classNames.note}>
          {line}
        </p>
      ))}
      {options.map((option) => (
        <label key={option.value} className={classNames.choice}>
          <input
            type="radio"
            name={testId}
            data-testid={option.testId}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
