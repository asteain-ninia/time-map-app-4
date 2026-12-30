// 新しい上位領域を、一覧と同じ階層の木から選ぶ。
//
// 行は一覧と同じ {@link buildLedgerRows} で作る。高さは定数で決め、画面から測らない。レイアウトの
// 無いテスト環境では測ると 0 になり、1 行も出ないことに気づけない。

import { useMemo, useState, type RefObject } from 'react';

import { featureDisplayName, type Feature } from '../../domain/feature';
import { buildForest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import {
  LEDGER_ROW_HEIGHT,
  buildLedgerRows,
  ledgerWindow,
  type LedgerFeature,
} from '../discovery/index';
import type { DomainFeatureKind } from '../discovery/index';

import { REPARENT_STRINGS, REPARENT_TEXT } from './strings';

/** 木に見せる行数。 */
export const PARENT_TREE_VISIBLE_ROWS = 8;

/** 候補の木の窓の高さ（px）。実測しない理由は見出しのとおり。 */
export const PARENT_TREE_VIEWPORT_HEIGHT = PARENT_TREE_VISIBLE_ROWS * LEDGER_ROW_HEIGHT;

export interface ParentTreePickerProps {
  /**
   * 候補になる地物。その年に存在する地物と、その年に存在しない
   * 集約地物（`affiliation/candidates.ts` の `destinationCandidateFeatures`）。
   */
  readonly features: readonly Feature[];
  /** `features` のうち、その年に存在しない集約地物。 */
  readonly absentIds: ReadonlySet<FeatureId>;
  /** 添え書きの中で、見ている時点を指す言い方（`formatThisTime`）。 */
  readonly thisTime: string;
  /**
   * 選べるか。null なら選べる。文字列なら、選べない理由。確定のときと同じ
   * `isLegalNewParent` で決めること。
   */
  readonly eligibility: (featureId: FeatureId) => string | null;
  /** いま選んでいる候補。 */
  readonly value: FeatureId | null;
  readonly onChange: (featureId: FeatureId) => void;
  /** `data-testid` の前置き（ダイアログごとに違う）。 */
  readonly testIdPrefix: string;
  /** 読み上げ名。 */
  readonly label: string;
  /** 絞り込みの欄（出す側がフォーカスを移すとき）。 */
  readonly filterRef?: RefObject<HTMLInputElement>;
}

/** 空の集合（同一性を保つ）。 */
const NO_IDS: ReadonlySet<FeatureId> = new Set();

export function ParentTreePicker(props: ParentTreePickerProps): JSX.Element {
  const { features, absentIds, eligibility, value, onChange, testIdPrefix, label } = props;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<FeatureId>>(NO_IDS);
  const [collapsed, setCollapsed] = useState<ReadonlySet<FeatureId>>(NO_IDS);
  const [scrollTop, setScrollTop] = useState(0);

  const forest = useMemo(() => buildForest(features), [features]);

  // 一覧に渡すデータ。非表示・歴史の錨の数・代表点は、上位領域を選ぶのに要らないので空にする。
  const ledgerFeatures = useMemo<readonly LedgerFeature[]>(
    () =>
      features.map((f) => ({
        id: f.id,
        name: featureDisplayName(f),
        kind: f.kind as DomainFeatureKind,
        kindLabel: f.kindLabel ?? '',
        parentId: f.parentId ?? null,
        color: f.color.fillColor,
        anchorCount: 0,
        hidden: false,
        hiddenReason: null,
        point: null,
      })),
    [features],
  );

  const built = useMemo(
    () =>
      buildLedgerRows({
        features: ledgerFeatures,
        forest,
        expanded,
        collapsed,
        query,
        tree: true,
      }),
    [ledgerFeatures, forest, expanded, collapsed, query],
  );

  const win = ledgerWindow(built.rows.length, scrollTop, PARENT_TREE_VIEWPORT_HEIGHT);
  const visible = built.rows.slice(win.startIndex, win.endIndex);

  const toggle = (featureId: FeatureId, isOpen: boolean): void => {
    if (isOpen) {
      const nextCollapsed = new Set(collapsed);
      nextCollapsed.add(featureId);
      const nextExpanded = new Set(expanded);
      nextExpanded.delete(featureId);
      setCollapsed(nextCollapsed);
      setExpanded(nextExpanded);
      return;
    }
    const nextExpanded = new Set(expanded);
    nextExpanded.add(featureId);
    const nextCollapsed = new Set(collapsed);
    nextCollapsed.delete(featureId);
    setExpanded(nextExpanded);
    setCollapsed(nextCollapsed);
  };

  return (
    <div className="parent-tree" data-testid={`${testIdPrefix}-tree`}>
      <input
        type="search"
        ref={props.filterRef}
        className="parent-tree__filter"
        data-testid={`${testIdPrefix}-filter`}
        aria-label={REPARENT_STRINGS.parentExistingFilterLabel}
        placeholder={REPARENT_STRINGS.parentExistingFilterLabel}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setScrollTop(0);
        }}
      />
      {built.rows.length === 0 ? (
        <p className="parent-tree__empty" data-testid={`${testIdPrefix}-empty`}>
          {REPARENT_STRINGS.parentExistingEmpty}
        </p>
      ) : (
        <div
          className="parent-tree__scroller"
          data-testid={`${testIdPrefix}-scroller`}
          role="listbox"
          aria-label={label}
          style={{ height: `${String(PARENT_TREE_VIEWPORT_HEIGHT)}px` }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div style={{ height: `${String(win.totalHeight)}px`, position: 'relative' }}>
            <div style={{ transform: `translateY(${String(win.offsetY)}px)` }}>
              {visible.map((row) => {
                const reason = eligibility(row.featureId);
                const selectable = reason === null;
                // 選べない行では、理由を先頭に置き、省略した名前と一緒に 1 つのツールチップにする。
                const disabledTitle = selectable ? undefined :
                  [reason, row.name, row.qualifier, row.kindLabel].filter(Boolean).join('\n');
                const isOpen = row.expanded;
                return (
                  <div
                    key={row.featureId}
                    className="parent-tree__row"
                    style={{ height: `${String(LEDGER_ROW_HEIGHT)}px` }}
                  >
                    {row.hasChildren ? (
                      <button
                        type="button"
                        className="parent-tree__expand"
                        data-testid={`${testIdPrefix}-expand-${row.featureId}`}
                        aria-label={isOpen ? REPARENT_TEXT.collapseAriaLabel : REPARENT_TEXT.expandAriaLabel}
                        onClick={() => toggle(row.featureId, isOpen)}
                      >
                        {isOpen ? '▾' : '▸'}
                      </button>
                    ) : (
                      <span className="parent-tree__expand parent-tree__expand--none" />
                    )}
                    <button
                      type="button"
                      className="parent-tree__pick"
                      data-testid={`${testIdPrefix}-item-${row.featureId}`}
                      role="option"
                      aria-selected={value === row.featureId}
                      aria-disabled={!selectable}
                      disabled={!selectable}
                      title={disabledTitle}
                      onClick={() => onChange(row.featureId)}
                    >
                      <span
                        className="parent-tree__indent"
                        style={{ width: `${String(row.indent * 12)}px` }}
                      />
                      <span className="parent-tree__name" title={selectable ? row.name : undefined}>{row.name}</span>
                      {row.qualifier !== null && (
                        <span className="parent-tree__qualifier" title={selectable ? row.qualifier : undefined}>{row.qualifier}</span>
                      )}
                      {row.kindLabel !== '' && (
                        <span className="parent-tree__kind" title={selectable ? row.kindLabel : undefined}>{row.kindLabel}</span>
                      )}
                      {absentIds.has(row.featureId) && (
                        <span
                          className="parent-tree__absent"
                          data-testid={`${testIdPrefix}-absent-${row.featureId}`}
                        >
                          {REPARENT_STRINGS.absentDestinationNote(props.thisTime)}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
