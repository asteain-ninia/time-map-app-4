// 分け残し（直轄領）の名前の欄と、その予告の 1 行（G-4 / FR-37 must。「既定名称はダイアログで上書き可能」）。
//
// 行き先（結果地物の置き場）に形を持つ末端を選ぶと、確定はそれを集約地物 ＋ 直轄領に作り替える。所属変更の板
// （`ReparentOptionsDialog.tsx`）と合体（結合）の板（`ui/merge/MergeOptionsDialog.tsx`。B249。所有者の答え 2026-12-10
// 「合体のダイアログにも欄を足す」）が、同じ欄・同じ文・同じ既定値をこの 1 か所から使う（教訓 §5.44）。見た目は板ごとの
// 組の名前（`classNames`）と試験の名前（`testIds`）だけを差し替える。
//
// 欄を出すのは、行き先が形を持つ末端のとき（`previewDirectDomain` が null でないとき）。ほかの年の直轄領を使い回すときも
// 出し、付けた名前はその年からの改名になる（B219。所有者の答え 2026-11-22）。空欄なら既定の名前（新しく作るなら
// 「<元名> 直轄領」、使い回すならその直轄領のこの年の名前）を使う。

import type { DirectDomainPreview } from '../../domain/affiliation/preview';

import { REPARENT_STRINGS } from './strings';

/**
 * 分け残しが生まれる枝の予告の 1 行（反証 2-5 / B219）。`typed` は欄に入れた名前（前後の空白を落とす前でよい）。
 * 新しく作るなら入れた名前（空なら既定の名前）で言い、使い回すなら、名前を変えないときと変えるときで文を分ける。
 */
export function directDomainPreviewLine(preview: DirectDomainPreview, typed: string): string {
  const name = typed.trim();
  if (!preview.reused) {
    return REPARENT_STRINGS.previewDirectDomain(preview.ownerName, name === '' ? preview.defaultName : name);
  }
  if (name === '' || name === preview.defaultName) {
    return REPARENT_STRINGS.previewDirectDomainReuse(preview.ownerName, preview.defaultName);
  }
  return REPARENT_STRINGS.previewDirectDomainReuseRename(preview.ownerName, preview.defaultName, name);
}

/** 欄に入れた名前を確定へ渡す形（空なら渡さない。確定は既定の名前を使う）。 */
export function directDomainNameOverrideOf(typed: string): { readonly directDomainNameOverride?: string } {
  const name = typed.trim();
  return name === '' ? {} : { directDomainNameOverride: name };
}

export interface DirectDomainNameFieldProps {
  readonly preview: DirectDomainPreview;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** 板ごとの組の名前（枠・説明・入力欄）。 */
  readonly classNames: { readonly section: string; readonly note: string; readonly text: string };
  /** 板ごとの試験の名前（枠・入力欄）。 */
  readonly testIds: { readonly section: string; readonly input: string };
}

/** 分け残し（直轄領）の名前の欄（見出し・説明・入力欄）。 */
export function DirectDomainNameField(props: DirectDomainNameFieldProps): JSX.Element {
  const { preview, value, onChange, classNames, testIds } = props;
  return (
    <fieldset className={classNames.section} data-testid={testIds.section}>
      <legend>{REPARENT_STRINGS.directDomainHeading}</legend>
      <p className={classNames.note}>
        {preview.reused
          ? REPARENT_STRINGS.directDomainReuseNotice(preview.ownerName, preview.defaultName)
          : REPARENT_STRINGS.directDomainNotice(preview.ownerName)}
      </p>
      <input
        type="text"
        className={classNames.text}
        data-testid={testIds.input}
        aria-label={REPARENT_STRINGS.directDomainNameLabel}
        placeholder={preview.defaultName}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </fieldset>
  );
}
