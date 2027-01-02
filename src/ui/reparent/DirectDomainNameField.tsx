// 直轄領の名前の欄と、予告の 1 行。所属変更と結合のダイアログで使う。
//
// 移動先が 1 枚の面のときに出す（`previewDirectDomain` が null でないとき）。確定すると、
// その面が集約地物と直轄領になるためである。空欄なら、既定の名前を使う。

import { useCallback, useRef, useState } from 'react';

import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import type { FeatureId } from '../../domain/ids';

import { REPARENT_STRINGS } from './strings';

/**
 * 直轄領の予告の 1 行。`typed` は欄に入れた名前。`thisTime` は確定の時点の
 * 言い方（`formatThisTime`）。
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
 * 欄の値。入力した名前は、そのときの移動先に結び付ける。移動先を選び直すと、前の移動先のための
 * 名前は使わない。`carried` は、重なりの解決をやめて戻ったときの、前に入力した名前とその移動先。
 */
export function useDirectDomainName(
  preview: DirectDomainPreview | null,
  carried?: { readonly ownerId: FeatureId | undefined; readonly value: string | undefined },
): readonly [string, (value: string) => void, { readonly modified: boolean; readonly revision: string }] {
  const [typed, setTyped] = useState<{ readonly ownerId: FeatureId; readonly value: string } | null>(
    carried?.ownerId === undefined || carried.value === undefined
      ? null
      : { ownerId: carried.ownerId, value: carried.value },
  );
  // 移動先を選び直して欄が隠れても、前の移動先へ戻したときに復元する入力は残っている。
  const initial = useRef(typed).current;
  const initialValue = initial?.ownerId === typed?.ownerId ? initial?.value ?? '' : '';
  const input = { modified: (typed?.value ?? '') !== initialValue, revision: JSON.stringify(typed) };
  const ownerId = preview?.ownerId;
  const value = ownerId !== undefined && typed?.ownerId === ownerId ? typed.value : '';
  const setValue = useCallback(
    (next: string) => {
      if (ownerId !== undefined) setTyped({ ownerId, value: next });
    },
    [ownerId],
  );
  return [value, setValue, input];
}

/** 欄に入れた名前を確定処理へ渡す形（空なら渡さない。確定時は既定の名前を使う）。 */
export function directDomainNameOverrideOf(typed: string): { readonly directDomainNameOverride?: string } {
  const name = typed.trim();
  return name === '' ? {} : { directDomainNameOverride: name };
}

export interface DirectDomainNameFieldProps {
  readonly preview: DirectDomainPreview;
  readonly value: string;
  readonly thisTime: string;
  readonly notice?: string;
  readonly onChange: (value: string) => void;
  /** ダイアログごとの id の組（枠・説明・入力欄）。 */
  readonly classNames: { readonly section: string; readonly note: string; readonly text: string };
  /** ダイアログごとの testid（枠・入力欄）。 */
  readonly testIds: { readonly section: string; readonly input: string };
}

/** 直轄領の名前の欄（見出し・説明・入力欄）。 */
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
