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

import { useCallback, useState } from 'react';

import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import type { FeatureId } from '../../domain/ids';

import { REPARENT_STRINGS } from './strings';

/**
 * 分け残しが生じる場合の予告の 1 行（反証 2-5 / B219）。`typed` は欄に入れた名前（前後の空白を除去する
 * 前でよい）。`thisTime` は確定の時点を指す表現（`formatThisTime`）。新しく作る場合は入力した名前（空なら既定の
 * 名前）で表示し、使い回す場合は、名前を変えないときと変えるときで文言を分ける。
 */
export function directDomainPreviewLine(preview: DirectDomainPreview, typed: string, thisTime: string): string {
  const name = typed.trim();
  if (!preview.reused) {
    return REPARENT_STRINGS.previewDirectDomain(preview.ownerName, name === '' ? preview.defaultName : name);
  }
  if (name === '' || name === preview.defaultName) {
    return REPARENT_STRINGS.previewDirectDomainReuse(preview.ownerName, preview.defaultName);
  }
  return REPARENT_STRINGS.previewDirectDomainReuseRename(preview.ownerName, preview.defaultName, name, thisTime);
}

/**
 * 欄の値（2 つのダイアログが共有する）。入力した名前は、入力時の直轄領の持ち主（行き先の末端）に結び付けて
 * 保持する。行き先を別の地物に選び直すと欄は空（その地物の既定の名前）に戻り、前の地物のために入力した名前を
 * 確定処理へ渡さない（お手紙 2026-12-10 の指摘 4。進め役の仮決定）。欄が表示されていない（`preview` が null）
 * ときの値も空。`carried` は、重なりの解決をやめて戻ってきたときの、以前入力した名前とその持ち主（B491。欄を
 * 開いたときだけ読む）。
 */
export function useDirectDomainName(
  preview: DirectDomainPreview | null,
  carried?: { readonly ownerId: FeatureId | undefined; readonly value: string | undefined },
): readonly [string, (value: string) => void] {
  const [typed, setTyped] = useState<{ readonly ownerId: FeatureId; readonly value: string } | null>(
    carried?.ownerId === undefined || carried.value === undefined
      ? null
      : { ownerId: carried.ownerId, value: carried.value },
  );
  const ownerId = preview?.ownerId;
  const value = ownerId !== undefined && typed?.ownerId === ownerId ? typed.value : '';
  const setValue = useCallback(
    (next: string) => {
      if (ownerId !== undefined) setTyped({ ownerId, value: next });
    },
    [ownerId],
  );
  return [value, setValue];
}

/** 欄に入れた名前を確定へ渡す形（空なら渡さない。確定は既定の名前を使う）。 */
export function directDomainNameOverrideOf(typed: string): { readonly directDomainNameOverride?: string } {
  const name = typed.trim();
  return name === '' ? {} : { directDomainNameOverride: name };
}

export interface DirectDomainNameFieldProps {
  readonly preview: DirectDomainPreview;
  readonly value: string;
  /** 確定の時点を指す言い方（`formatThisTime`）。 */
  readonly thisTime: string;
  readonly notice?: string;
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
        {props.notice ?? (preview.reused
          ? REPARENT_STRINGS.directDomainReuseNotice(preview.ownerName, preview.defaultName, props.thisTime)
          : REPARENT_STRINGS.directDomainNotice(preview.ownerName))}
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
