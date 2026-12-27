// 右サイドバーの、分割・穴あけ・合体（結合）のつながりを表示する行（B731）。読み取り専用。地物が存在する年と
// 存在しない年の両方に出す。

import { PROPERTY_STRINGS } from './messages';
import { ORIGIN_STRINGS } from './origin-strings';

/** 畳まずに出す行数。何度も分割した地物で、下の欄が遠くならないようにする。 */
const SHOWN = 3;

export function OriginRow({ lines }: { readonly lines: readonly string[] }): JSX.Element | null {
  if (lines.length === 0) return null;
  const rest = lines.slice(SHOWN);
  return (
    <div className="basic-info__field basic-info__field--readonly basic-info__origin" data-testid="origin-row">
      <span>{PROPERTY_STRINGS.originLabel}</span>
      <ul>
        {lines.slice(0, SHOWN).map((line, i) => (
          <li key={i} data-testid="origin-line">{line}</li>
        ))}
      </ul>
      {rest.length > 0 && (
        <details data-testid="origin-more">
          <summary>{ORIGIN_STRINGS.more(rest.length.toLocaleString('ja-JP'))}</summary>
          <ul>
            {rest.map((line, i) => (
              <li key={i} data-testid="origin-line">{line}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
