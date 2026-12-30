// UI layer (U20 / shell): 右パネル（設計書 §B.1 / §E-1 / FR-111）。
//
// **増分 4 で排他タブをやめた。** 上下 2 区画（地物一覧 / 選んだ地物）を **同時に**出す。
// 理由は C5「探す・見る・直すが 1 画面で閉じない」で、タブだと「一覧で探す → タブを
// 切り替える → 直す → タブを戻す」を 220 回繰り返すことになる。FR-111 が求めている
// 「2 区画」という数はそのまま守る（区画の数は変えず、**同時に見えるか**だけを変えた）。
//
// **見出しのボタンは残す**（`sidebar-tab-list` / `sidebar-tab-properties`）。役割は
// 「タブを切り替える」から **「その区画へ寄せる」** に変わったが、T-1 の趣旨（testid は
// 役割で維持する）に照らすと、利用者から見た役割は「その区画を見る」で変わっていない。
// 22 本の E2E がこの 2 つを押して区画を出しているので、押したら寄せる形にしておけば
// 意図も検査も生きたまま残る。**ただし `role="tab"` / `aria-selected` はやめた** ――
// 2 つとも見えている状態で「選ばれているタブ」を名乗るのは嘘になるので、押されている
// 状態は `aria-pressed`（トグルボタン）で表す。
//
// **仕切りは動かせる**。既定は上が 60% で、幅 1500px 以上の窓では「選んだ地物」に存続期間の行までが入る高さを
// 先に取る（数字と理由は `shell.css` の `@media (min-width: 1500px)`）。
// 動かした値は px で覚え、アプリを閉じても残す（アプリ側の設定ファイル。B979）。窓が低くて入らない間は CSS が縮める。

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

/** The sidebar section keys, in display order (上 → 下). */
export const SIDEBAR_SECTION = {
  List: 'list',
  Properties: 'properties',
} as const;

export type SidebarSection = (typeof SIDEBAR_SECTION)[keyof typeof SIDEBAR_SECTION];

// 上の区画（地物一覧）の既定の高さは **CSS で定義する**
// （`.sidebar__panel[data-testid='sidebar-panel-list']` の `flex`）。ここに同じ数値の定数を
// 置いていたが、呼び出し元が 1 つも無く、CSS を直しても古いまま残るため削除した（同じ寸法の定義元を
// 2 つ持たない）。

/**
 * 上段（地物一覧）がこれ以上小さくならない高さ（px）。
 *
 * **「行が 1 行は見える高さ」** ＝ 見出し 31 ＋ 余白 20 ＋ 一覧の見出し群 90 ＋ 行 28。
 * ここが 60px だったので、既定の 1280×800 では上段が 108px しか取れず、**一覧の行が
 * 1 行も区画の中に入っていなかった**。CSS 側の `min-height` と同じ値で、片方だけ
 * 動かすと仕切りの可動域と実際の見た目が食い違う。 */
export const SIDEBAR_LIST_MIN_HEIGHT = 172;

/**
 * 下段（選んだ地物）の下限の**上限**（px）。実際の下限は窓に追随する
 * （{@link propertiesMinHeight}）。
 *
 * 下端に固定した保存列（36px）とその上の予告・断りの行が同時に見えていないと、保存列が
 * 節の見出しを覆って「押せるはずのものが押せない」になる（教訓 5.14）。ただし **300px を
 * 固定値で先に取ると上段が潰れる** ので、列が低いときは割合のほうが効く。 */
export const SIDEBAR_PROPERTIES_MIN_HEIGHT = 300;

/** 下段の下限が窓に追随するときの割合（列の高さの 55%）。CSS の `min(300px, 55%)` と同値。 */
export const SIDEBAR_PROPERTIES_MIN_RATIO = 0.55;

/** 仕切りの高さ（px、上下の枠線を含む）。CSS の `.sidebar__splitter` と同値。 */
export const SIDEBAR_SPLITTER_HEIGHT = 6;

/** 鍵盤で仕切りを動かす 1 回ぶん（px）。 */
const SPLITTER_KEY_STEP = 16;

/**
 * その列の高さでの、下段の実際の下限（px）。CSS の `min(300px, 55%)` と同じ規則を
 * ここでも使う ―― 仕切りの可動域と CSS がずれると、引き切った位置で見た目が跳ねる。
 */
export function propertiesMinHeight(total: number): number {
  return Math.min(SIDEBAR_PROPERTIES_MIN_HEIGHT, total * SIDEBAR_PROPERTIES_MIN_RATIO);
}

export interface SidebarProps {
  /** 上段（地物一覧＝台帳）の中身。`SidebarContent` が組み立てて渡す。 */
  readonly listContent?: ReactNode;
  /** 下段（選んだ地物＝素性欄）の中身。 */
  readonly propertiesContent?: ReactNode;
  /**
   * 「どの区画に注目させるか」を管理するストア（結合点 #3）。右クリックの「プロパティを編集」と
   * 追加の確定がここを呼ぶ。渡さなければ移動の要求は来ない（見出しを押して開く手段は残る）。
   */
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

  // 「いまどちらを見ればよいか」の印。**区画の表示/非表示ではない**（両方いつも見えている）。
  const [focused, setFocused] = useState<SidebarSection>(initialSection);
  /** 仕切りで決めた上段の高さ（px）。窓が低い間は CSS がここから縮める。null なら既定の割合で決める。 */
  const [topHeight, setTopHeight] = useState<number | null>(listHeight);
  // 設定ファイルを読み終えたときと、書けずに元の値へ戻ったときに合わせる。
  useEffect(() => {
    setTopHeight(listHeight);
  }, [listHeight]);

  const sectionsRef = useRef<HTMLDivElement | null>(null);
  const bodyRefs = useRef<Partial<Record<SidebarSection, HTMLDivElement | null>>>({});

  /**
   * その区画へスクロールする（設計書 §I.3）。**先頭までスクロールし、印を移す。**
   * フォーカスそのものは区画の中身（素性欄の名前欄など）が持つため、ここでは触らない。中身を
   * 知らないコンテナが中身のフォーカスを決めると、中身を差し替えたときに黙って壊れる。
   */
  const reveal = useCallback((section: SidebarFocusSection): void => {
    setFocused(section as SidebarSection);
    const body = bodyRefs.current[section as SidebarSection];
    if (body == null) return;
    body.scrollTop = 0;
    // 中身が独自にスクロールするコンテナを持つ区画では、外側だけ戻しても先頭が見えない。どのコンテナかは中身側が
    // 属性で示す（B657）。
    for (const inner of body.querySelectorAll<HTMLElement>(`[${REVEAL_SCROLLER_ATTRIBUTE}]`)) inner.scrollTop = 0;
  }, []);

  useEffect(() => {
    if (focusStore === undefined) return;
    return focusStore.subscribe((request) => {
      reveal(request.section);
    });
  }, [focusStore, reveal]);

  // --- 仕切りのドラッグ -------------------------------------------------------
  //
  // ポインタを掴んだら `setPointerCapture` で最後まで受け取る（教訓 5.8: 押下 → 移動 →
  // 解放を全パスで保証する。窓の外へ出ても解放が届く）。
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
      // 低いウィンドウでは決めた高さより縮めて表示している。元の位置のままか、下げようとして上限で止まったときは、
      // 縮んだ高さを決めた高さとして覚えない。上げようとして下限で止まったときは、いちばん低い高さに決めたとみなす。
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

  // --- 仕切りの鍵盤操作と ARIA の現在値 ---------------------------------------
  //
  // `role="separator"` は「動かせる仕切り」を名乗るので、**動かす手段と現在値を
  // 両方持たなければ嘘になる**（矢印で動かせない・支援技術に値が伝わらない）。
  // 値は実測なので、列の高さと上段の高さを測って持つ。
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

  /** 固定した高さを外し、窓の高さに応じる既定の割合へ戻す（B1059）。 */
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
          : // 窓が縮んで入らなくなったら、下限（CSS の `min-height`）まで縮む。固定にすると下段が枠の外へ出る。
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
