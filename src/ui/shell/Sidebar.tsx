// 右サイドバー（FR-111）。地物一覧と選んだ地物の 2 区画を、上下に同時に出す。
//
// 見出しのボタンは、その区画へスクロールする。両方が見えているので `role="tab"` にはしない。
// 仕切りの位置はアプリの設定に覚える。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { APP_STRINGS, SIDEBAR_SECTION_TITLES } from './strings';
import { REVEAL_SCROLLER_ATTRIBUTE, type SidebarFocusSection, type SidebarFocusStore } from './sidebar-focus';

export const SIDEBAR_SECTION = {
  List: 'list',
  Properties: 'properties',
} as const;

export type SidebarSection = (typeof SIDEBAR_SECTION)[keyof typeof SIDEBAR_SECTION];

/** 上段の最小の高さ（px）。一覧の行が 1 行は見える高さで、CSS の `min-height` と同じ値。 */
export const SIDEBAR_LIST_MIN_HEIGHT = 172;

/**
 * 下段の下限の上限（px）。
 *
 * 下端に固定した保存の行と、その上の知らせが同時に見える高さ。列が低いときは
 * 割合（{@link propertiesMinHeight}）のほうが効く。
 */
export const SIDEBAR_PROPERTIES_MIN_HEIGHT = 300;

/** 下段の下限の、列の高さに対する割合。CSS の `min(300px, 55%)` と同じ。 */
export const SIDEBAR_PROPERTIES_MIN_RATIO = 0.55;

/** 仕切りの高さ（px、枠線を含む）。CSS の `.sidebar__splitter` と同じ。 */
export const SIDEBAR_SPLITTER_HEIGHT = 6;

/** 鍵盤で仕切りを動かす 1 回ぶん（px）。 */
const SPLITTER_KEY_STEP = 16;

/**
 * 下段の下限（px）。CSS の `min(300px, 55%)` と同じ規則。ずれると、仕切りを引き切ったときに
 * 表示が跳ねる。
 */
export function propertiesMinHeight(total: number): number {
  return Math.min(SIDEBAR_PROPERTIES_MIN_HEIGHT, total * SIDEBAR_PROPERTIES_MIN_RATIO);
}

export interface SidebarProps {
  /** 上段（地物一覧＝台帳）の中身。`SidebarContent` が組み立てて渡す。 */
  readonly listContent?: ReactNode;
  /** 下段（選んだ地物＝素性欄）の中身。 */
  readonly propertiesContent?: ReactNode;
  /** どの区画を見せるかの要求。右クリックの「プロパティを編集」などが使う。 */
  readonly focusStore?: SidebarFocusStore;
  /** 前に境界を動かして決めた上段の高さ（px）。動かしていなければ null。 */
  readonly listHeight?: number | null;
  /** 境界を動かし終えたときに上段の高さを受け取る。既定の割合へ戻すときは null。 */
  readonly onListHeightChange?: (height: number | null) => void;
  /** 最初に印が付いている区画。既定は「選んだ地物」。 */
  readonly initialSection?: SidebarSection;
}

const SECTION_TITLE: Readonly<Record<SidebarSection, string>> = {
  [SIDEBAR_SECTION.List]: SIDEBAR_SECTION_TITLES.list,
  [SIDEBAR_SECTION.Properties]: SIDEBAR_SECTION_TITLES.properties,
};

export function Sidebar(props: SidebarProps): JSX.Element {
  const {
    listContent,
    propertiesContent,
    focusStore,
    listHeight = null,
    onListHeightChange,
    initialSection = SIDEBAR_SECTION.Properties,
  } = props;

  // どちらの区画へ寄せたか。表示・非表示ではない。
  const [focused, setFocused] = useState<SidebarSection>(initialSection);
  /** 仕切りで決めた上段の高さ（px）。null なら既定の割合。 */
  const [topHeight, setTopHeight] = useState<number | null>(listHeight);
  // 設定ファイルを読み終えたときと、書き込めずに元の値へ戻ったときに値を合わせる。
  useEffect(() => {
    setTopHeight(listHeight);
  }, [listHeight]);

  const sectionsRef = useRef<HTMLDivElement | null>(null);
  const bodyRefs = useRef<Partial<Record<SidebarSection, HTMLDivElement | null>>>({});

  /** その区画の先頭までスクロールする。フォーカスは区画の中身に任せる。 */
  const reveal = useCallback((section: SidebarFocusSection): void => {
    setFocused(section as SidebarSection);
    const body = bodyRefs.current[section as SidebarSection];
    if (body == null) return;
    body.scrollTop = 0;
    // 内側が独自にスクロールする区画は、外側だけ戻しても先頭が見えない。対象は内側の要素が属性で
    // 示す。
    for (const inner of body.querySelectorAll<HTMLElement>(`[${REVEAL_SCROLLER_ATTRIBUTE}]`)) inner.scrollTop = 0;
  }, []);

  useEffect(() => {
    if (focusStore === undefined) return;
    return focusStore.subscribe(reveal);
  }, [focusStore, reveal]);

  // 仕切りのドラッグ。`setPointerCapture` で、窓の外で離しても受け取る。
  const dragRef = useRef<{
    readonly startY: number;
    readonly startHeight: number;
    /** 掴む前に決めてあった高さ。境界が動かなければ、これに戻す。 */
    readonly startTop: number | null;
    last: number | null;
  } | null>(null);

  const clampTop = useCallback((next: number): number => {
    const total = sectionsRef.current?.getBoundingClientRect().height ?? 0;
    if (total <= 0) return next;
    const max = Math.max(
      SIDEBAR_LIST_MIN_HEIGHT,
      total - propertiesMinHeight(total) - SIDEBAR_SPLITTER_HEIGHT,
    );
    return Math.min(Math.max(next, SIDEBAR_LIST_MIN_HEIGHT), max);
  }, []);

  /** いま描かれている上段の高さ（px）。窓が低い間は `topHeight` より小さい。 */
  const currentTopHeight = useCallback((): number => {
    const list = bodyRefs.current[SIDEBAR_SECTION.List]?.parentElement;
    return list?.getBoundingClientRect().height ?? 0;
  }, []);

  const onSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const startHeight = currentTopHeight();
      if (startHeight <= 0) return;
      dragRef.current = { startY: e.clientY, startHeight, startTop: topHeight, last: null };
      e.currentTarget.setPointerCapture(e.pointerId);
      e.preventDefault();
    },
    [currentTopHeight, topHeight],
  );

  const onSplitterPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (drag === null) return;
      // 低いウィンドウでは、設定した高さより縮めて表示している。動かしていないときや、下げて上限で
      // 止まったときは、縮んだ高さを記憶しない。上げて下限で止まったときは、いちばん低い高さに
      // 設定したとみなす。
      const moved = e.clientY - drag.startY;
      const height = Math.round(clampTop(drag.startHeight + moved));
      drag.last = moved >= 0 && height === Math.round(drag.startHeight) ? null : height;
      setTopHeight(drag.last ?? drag.startTop);
    },
    [clampTop],
  );

  const onSplitterPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag === null) return;
    dragRef.current = null;
    if (drag.last !== null) onListHeightChange?.(drag.last);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, [onListHeightChange]);

  // 仕切りのキーボード操作と、支援技術へ伝える現在値。値は実際に測る。
  const [measured, setMeasured] = useState<{ total: number; top: number }>({
    total: 0,
    top: 0,
  });
  useLayoutEffect(() => {
    const sections = sectionsRef.current;
    const list = bodyRefs.current[SIDEBAR_SECTION.List]?.parentElement ?? null;
    if (sections === null || list === null) return;
    const measure = (): void => {
      const total = sections.getBoundingClientRect().height;
      const top = list.getBoundingClientRect().height;
      setMeasured((prev) => (prev.total === total && prev.top === top ? prev : { total, top }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(sections);
    ro.observe(list);
    return () => {
      ro.disconnect();
    };
  }, []);

  const splitterMax = Math.max(
    SIDEBAR_LIST_MIN_HEIGHT,
    measured.total - propertiesMinHeight(measured.total) - SIDEBAR_SPLITTER_HEIGHT,
  );

  /** 固定した高さを外し、窓の高さに応じる既定の割合へ戻す。 */
  const resetSplitter = useCallback((): void => {
    dragRef.current = null;
    setTopHeight(null);
    if (topHeight !== null) onListHeightChange?.(null);
  }, [topHeight, onListHeightChange]);

  const onSplitterKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        resetSplitter();
        return;
      }
      const total = sectionsRef.current?.getBoundingClientRect().height ?? 0;
      let next: number | null = null;
      if (e.key === 'ArrowUp') next = currentTopHeight() - SPLITTER_KEY_STEP;
      else if (e.key === 'ArrowDown') next = currentTopHeight() + SPLITTER_KEY_STEP;
      else if (e.key === 'Home') next = SIDEBAR_LIST_MIN_HEIGHT;
      else if (e.key === 'End') next = total;
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      const height = Math.round(clampTop(next));
      // ドラッグと同じ。下げようとして境界が動かなければ、決めた高さを残す。
      const current = currentTopHeight();
      if (next > current && height === Math.round(current)) return;
      setTopHeight(height);
      onListHeightChange?.(height);
    },
    [clampTop, currentTopHeight, onListHeightChange, resetSplitter],
  );

  const content: Record<SidebarSection, ReactNode> = {
    [SIDEBAR_SECTION.List]: listContent,
    [SIDEBAR_SECTION.Properties]: propertiesContent,
  };

  return (
    <aside className="sidebar" aria-label={APP_STRINGS.sidebarAriaLabel} data-testid="sidebar">
      <div className="sidebar__sections" ref={sectionsRef}>
        <ContiguousSection
          section={SIDEBAR_SECTION.List}
          focused={focused === SIDEBAR_SECTION.List}
          onReveal={reveal}
          {...(topHeight !== null ? { fixedHeight: topHeight } : {})}
          bodyRef={(el) => {
            bodyRefs.current[SIDEBAR_SECTION.List] = el;
          }}
        >
          {content[SIDEBAR_SECTION.List]}
        </ContiguousSection>
        <div
          className="sidebar__splitter"
          role="separator"
          aria-orientation="horizontal"
          aria-label={APP_STRINGS.sidebarSplitterAriaLabel}
          aria-keyshortcuts="Enter"
          title={APP_STRINGS.sidebarSplitterResetHint}
          data-testid="sidebar-splitter"
          tabIndex={0}
          aria-valuenow={Math.round(measured.top)}
          aria-valuemin={SIDEBAR_LIST_MIN_HEIGHT}
          aria-valuemax={Math.round(splitterMax)}
          onPointerDown={onSplitterPointerDown}
          onPointerMove={onSplitterPointerMove}
          onPointerUp={onSplitterPointerUp}
          onPointerCancel={onSplitterPointerUp}
          onDoubleClick={resetSplitter}
          onKeyDown={onSplitterKeyDown}
        />
        <ContiguousSection
          section={SIDEBAR_SECTION.Properties}
          focused={focused === SIDEBAR_SECTION.Properties}
          onReveal={reveal}
          bodyRef={(el) => {
            bodyRefs.current[SIDEBAR_SECTION.Properties] = el;
          }}
        >
          {content[SIDEBAR_SECTION.Properties]}
        </ContiguousSection>
      </div>
    </aside>
  );
}

function ContiguousSection(props: {
  readonly section: SidebarSection;
  readonly focused: boolean;
  readonly onReveal: (section: SidebarFocusSection) => void;
  readonly fixedHeight?: number;
  readonly bodyRef: (el: HTMLDivElement | null) => void;
  readonly children: ReactNode;
}): JSX.Element {
  const { section, focused, onReveal, fixedHeight, bodyRef, children } = props;
  return (
    <section
      id={`sidebar-panel-${section}`}
      aria-labelledby={`sidebar-tab-${section}`}
      className="sidebar__panel"
      data-testid={`sidebar-panel-${section}`}
      data-focused={focused ? 'true' : 'false'}
      style={
        fixedHeight === undefined
          ? undefined
          : // 窓が縮んだら下限まで縮む。固定にすると、下段が枠の外へ出る。
            { flex: `0 1 ${String(fixedHeight)}px` }
      }
    >
      <div className="sidebar__panel-head">
        <button
          type="button"
          id={`sidebar-tab-${section}`}
          aria-controls={`sidebar-panel-${section}`}
          aria-pressed={focused}
          data-testid={`sidebar-tab-${section}`}
          className="sidebar__panel-title"
          onClick={() => onReveal(section)}
        >
          {SECTION_TITLE[section]}
        </button>
      </div>
      <div className="sidebar__panel-body" ref={bodyRef}>
        {children}
      </div>
    </section>
  );
}
