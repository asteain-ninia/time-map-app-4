// 引き継ぎ先を選ぶ画面の、飛び地ごとの行き先の一覧（B69）。行にフォーカスまたはポインターが乗った飛び地を、図と
// 地図で示す。

import { useId } from 'react';

import type { GeoMultiPolygon } from '../../domain/geometry/types';
import type { IslandPlace } from '../../domain/knife/index';

import { ChoiceButton } from './ChoiceButton';
import { ISLAND_PLACE_LABEL, KNIFE_STRINGS } from './strings';

export interface IslandChoice {
  /** 切る前の飛び地の形。 */
  readonly area: GeoMultiPolygon;
  readonly label: string;
  /** 選べる行き先と、いまの行き先。 */
  readonly options: readonly IslandPlace[];
  readonly place: IslandPlace;
}

export interface IslandChoicesProps {
  readonly islands: readonly IslandChoice[];
  readonly geometric?: boolean;
  readonly shownIsland: number | null;
  readonly onPlace: (island: number, place: IslandPlace) => void;
  readonly onShow: (island: number | null) => void;
}

export function IslandChoices({ islands, geometric, shownIsland, onPlace, onShow }: IslandChoicesProps): JSX.Element {
  const titleId = useId();
  return (
    <section className="knife-islands" data-testid="knife-islands" aria-labelledby={titleId}>
      <h3 className="knife-islands__title" id={titleId}>{KNIFE_STRINGS.islandsTitle}</h3>
      <p className="knife-dialog__hint">{geometric === true ? KNIFE_STRINGS.geometricIslandsHint : KNIFE_STRINGS.islandsHint}</p>
      <ul
        className="knife-islands__list"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onShow(null);
        }}
      >
        {islands.map(({ label, options, place }, i) => (
          <li
            key={i}
            className={'knife-islands__row' + (shownIsland === i ? ' knife-islands__row--shown' : '')}
            data-testid={`knife-island-${String(i)}`}
            role="group"
            aria-label={label}
            onFocus={() => onShow(i)}
            onPointerEnter={() => onShow(i)}
          >
            <span className="knife-islands__name">{label}</span>
            {options.map((option) => (
              <ChoiceButton
                key={option}
                testId={`knife-island-${String(i)}-${option}`}
                selected={option === place}
                onSelect={() => onPlace(i, option)}
              >
                {ISLAND_PLACE_LABEL[option]}
              </ChoiceButton>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
