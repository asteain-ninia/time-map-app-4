// 右サイドバーの作業メモの節。作業メモは書式の無い文字で、HTML としては差し込まない。
// 編集できるときは入力欄を、できないときは改行も含めてそのままの文字を出す。記録の項目名は
// `detailDocument`。
//
// 下書きと保存ボタンはパネルが持ち、長すぎるメモの断りも、パネルの保存で行う
// （`planDetailDocumentEdit`）。

import type { Feature } from '../../domain/feature';

import { PROPERTY_STRINGS } from './messages';

export interface DetailDocumentSectionProps {
  readonly feature: Feature;
  readonly editable: boolean;
  /** 表示・編集する下書きの作業メモ（親が持つ。単一真実源）。 */
  readonly draft: string;
  /** 下書きの書き換えを親へ返す。 */
  readonly onDraftChange: (next: string) => void;
  /** 値を変えると、打った文字の Ctrl+Z の履歴を捨てる。 */
  readonly textHistoryKey?: number;
}

export function DetailDocumentSection(props: DetailDocumentSectionProps): JSX.Element {
  const { feature, editable, draft, onDraftChange } = props;

  const baseline = feature.detailDocument ?? '';

  return (
    /* 初めは畳んでおく。畳んだままでも量が分かるよう、見出しに字数を添える。 */
    <details className="detail-document" data-testid="detail-document-section">
      <summary data-testid="detail-document-summary">
        {PROPERTY_STRINGS.detailDocumentTitleWithLength(draft.length)}
      </summary>

      {editable ? (
        <>
          <textarea
            data-testid="detail-doc-textarea"
            data-text-history-key={props.textHistoryKey}
            aria-label={PROPERTY_STRINGS.detailDocTextareaLabel}
            value={draft}
            rows={8}
            onChange={(e) => onDraftChange(e.target.value)}
          />
          <p className="detail-document__hint" data-testid="detail-doc-save-hint">
            {PROPERTY_STRINGS.savedTogetherHint}
          </p>
        </>
      ) : baseline.length > 0 ? (
        <p className="detail-document__text" data-testid="detail-doc-text">
          {baseline}
        </p>
      ) : (
        <p className="detail-document__empty" data-testid="detail-doc-empty">
          {PROPERTY_STRINGS.detailDocEmpty}
        </p>
      )}
    </details>
  );
}
