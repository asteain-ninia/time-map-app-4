// 作図中の輪を、世界を一周する輪郭にするボタンと、内側の極の側を入れ替えるボタン（FR-07）。面の追加と、穴・飛び地の
// 追加で使用する。分断線は側を選ばずに一周させるだけなので、［一周の輪郭にする］のみを使用する。

import { ADD_STRINGS } from './strings';

export interface CirclingButtonProps {
  /** 真なら［反対側にする］、偽なら［一周の輪郭にする］。 */
  readonly circling: boolean;
  /** testid の頭（道具ごと）。 */
  readonly idPrefix: string;
  readonly onCircle: () => void;
  readonly onFlip?: () => void;
}

export function CirclingButton({ circling, idPrefix, onCircle, onFlip }: CirclingButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className="option-bar__commit-button"
      data-testid={`${idPrefix}-${circling ? 'flip-circling-side' : 'circle-world'}`}
      onClick={circling ? onFlip : onCircle}
    >
      {circling ? ADD_STRINGS.flipCirclingSide : ADD_STRINGS.circleWorld}
    </button>
  );
}
