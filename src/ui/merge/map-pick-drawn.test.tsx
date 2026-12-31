// 結合の地図のクリックは、いま描かれている地物を選ぶ（要件定義書の原則 11、B633）。深さ 0 なら国、深さを開けば州や
// 直轄領。地図の強調も同じ地物の全体を塗る。
//
// 道具の準備（`useToolHost`）・画面部品（`MergeToolController`）・ダイアログ・確定の口は本物をつなぐ。差し替えるのは
// カメラと画面の座標（押した位置 = 経度・緯度）だけ。

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { fid } from '../../domain/deletion/fixtures';
import { FEATURE_KIND } from '../../domain/feature';
import { MSG_MERGE_VERTICAL } from '../../domain/merge/messages';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { DrawPrimitive } from '../../render/map-renderer';
import { buildMergeHighlight } from '../../render/reaffiliation-batch';
import { startAtOnce } from '../../test-support/start-at-once';
import type { DomainRoot } from '../consistency-context';
import { FEATURE_KIND_AXIS } from '../discovery/axes';
import { featureShapesAt } from '../discovery/marked-shapes';
import { featuresAt } from '../live-lookup';
import { AT, P_END, world } from '../reparent/fixtures-map-pick-drawn';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { StatusMessageStore } from '../shell/status-message';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { createSharedIdMint } from '../tool-bootstraps';
import { useToolHost } from '../useToolHost';

import { MergeToolController } from './MergeToolController';
import { MERGE_STRINGS } from './strings';

const calendar = getCalendar('gregorian');

function mount(options: { readonly marked?: readonly string[]; readonly centerLon?: number } = {}) {
  const store = createSessionStore<DomainRoot>({
    initialDomain: world(),
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });
  const mint = createSharedIdMint(() => store.getState().domain);
  const optionBar = new OptionBarStore();
  const statusMessages = new StatusMessageStore();
  let highlight: readonly DrawPrimitive[] = [];
  const hits: (string | null)[] = [];
  const drawSink = { drawHighlight: (primitives: readonly DrawPrimitive[]) => { highlight = primitives; } };
  const marked = options.marked?.map(fid);
  const view = {
    camera: { centerLon: options.centerLon ?? 60, centerLat: 0, zoom: 4 },
    viewport: { widthCss: 1200, heightCss: 700, devicePixelRatio: 1 },
  };
  const readCamera = () => view;
  const recordCommit: Parameters<typeof useToolHost>[0]['recordCommit'] = (result) => {
    if (result.status !== PROCESS_STATUS.Committed) return '';
    const outcome = result.command.execute(store.getState().domain);
    store.getState().applyCommandResult(outcome.state, outcome.result);
    return '';
  };
  const announceResult = (): void => {};
  function Host(): JSX.Element {
    const { mergeBootstrap: b, onMergeCommitted } = useToolHost({
      store, sharedMint: mint, recordCommit, calendar, announceResult, announceAfterResult: announceResult, readCamera, startEditProcess: startAtOnce,
    });
    return (
      <>
        <OptionBar store={optionBar} />
        <MergeToolController<DomainRoot>
          neighbourBorders={() => () => true}
          store={store}
          startProcess={b.startProcess}
          ids={b.ids}
          reusableVertex={b.reusableVertex}
          resolveFeatures={b.resolveFeatures}
          resolveRecordedFeatures={b.resolveRecordedFeatures}
          resolveStore={b.resolveStore}
          anchorTime={() => store.getState().currentTime}
          screenToWorld={(lon, lat) => ({ lon, lat })}
          featureAtPoint={(point) => {
            const id = b.featureAtPoint(point);
            hits.push(id === null ? null : String(id));
            return id;
          }}
          resolveShapes={b.resolveShapes}
          drawSink={drawSink}
          optionBar={optionBar}
          statusMessages={statusMessages}
          onCommitted={onMergeCommitted}
          {...(marked ? { markedFeatureIds: marked } : {})}
        />
      </>
    );
  }
  render(<Host />);
  const s = store.getState;
  const moveTo = (year: number): void => act(() => s().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump));
  moveTo(1500);
  act(() => s().setActiveTool(TOOL_ID.EditMerge));
  const text = (testId: string): string => screen.getByTestId(testId).textContent ?? '';
  return {
    store,
    moveTo,
    text,
    /** ステータスバーの文。何も出ていなければ null。 */
    status: () => statusMessages.get()?.text ?? null,
    announce: (message: string): void => statusMessages.success(message),
    highlight: () => highlight,
    /** 押すたびに、押した所で選ばれた地物の id。何も選ばれなければ null。 */
    hits,
    depth: (n: number): void => act(() => s().setGlobalDepth(n)),
    select: (id: string | null): void => act(() => s().setActiveFeature(id === null ? null : fid(id))),
    hide: (id: string): void => act(() => s().setFeatureHidden(fid(id), true)),
    click: ([lon, lat]: readonly [number, number]): void => {
      fireEvent.pointerDown(screen.getByTestId('merge-input-layer'), { clientX: lon, clientY: lat, button: 0 });
    },
    /** 対象が `ids` の順に選ばれていて、地図の強調がその全部の土地を塗っている。 */
    expectPicked: (...ids: readonly string[]): void => {
      expect(text('merge-target-count')).toBe(String(ids.length));
      const targetShapes = ids.flatMap((id) => featureShapesAt(s().domain, s().currentTime, fid(id)));
      expect(highlight).toEqual(buildMergeHighlight({ targetShapes }));
    },
    /** ［結合を確定］で開くダイアログの、引き継ぎ元の候補（＝結合の対象）。 */
    openOptions: (): readonly string[] => {
      fireEvent.click(screen.getByTestId('merge-confirm'));
      const pick = screen.getByTestId<HTMLSelectElement>('merge-property-inherit-pick');
      return Array.from(pick.options, (o) => o.value);
    },
    confirm: (): DomainRoot => {
      fireEvent.click(screen.getByTestId('merge-options-confirm'));
      expect(screen.queryByTestId('merge-options-dialog')).toBeNull();
      return s().domain;
    },
  };
}

/** その年に居る地物を「id<上位領域」で並べる。結合でできた地物は `*`。 */
function layout(root: DomainRoot, year = 1500): readonly string[] {
  const before = new Set(world().histories.map((h) => String(h.featureId)));
  const label = (id: string): string => (before.has(id) ? id : '*');
  return featuresAt(root, timePointYear(year))
    .filter((f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate)
    .map((f) => `${label(String(f.id))}${f.parentId === undefined ? '' : `<${label(String(f.parentId))}`}`)
    .sort();
}

describe('深さ 0: 国の土地を押すと、国が選ばれる', () => {
  it('2 つの国を押して確定すると、国どうしの結合になり、州は結合後の国の下に入る', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Z);
    expect(h.openOptions()).toEqual(['A', 'U']);
    const after = layout(h.confirm());
    expect(after).toEqual(expect.arrayContaining(['*', 'P<*', 'Q<*', 'Z<*']));
    expect(after).not.toContain('A');
    expect(after).not.toContain('U');
  });

  it.each(['P', 'Q', 'D'] as const)('%s の土地を押すと国 A。離れた州も直轄領も含めて強調する', (id) => {
    const h = mount();
    h.click(AT[id]);
    h.expectPicked('A');
    expect(h.highlight()).toHaveLength(3);
  });

  it('確定した記録は、同じ国を一覧のチェックから結合したときと、どの年も、居る地物と所属が同じ', () => {
    const byMap = mount();
    byMap.click(AT.P);
    byMap.click(AT.Z);
    expect(byMap.openOptions()).toEqual(['A', 'U']);
    const fromMap = byMap.confirm();
    cleanup();
    const byList = mount({ marked: ['A', 'U'] });
    byList.expectPicked('A', 'U');
    expect(byList.openOptions()).toEqual(['A', 'U']);
    const fromList = byList.confirm();
    for (const year of [1499, 1500, P_END + 100]) expect(layout(fromMap, year)).toEqual(layout(fromList, year));
  });

  it('同じ国の別の所をもう一度押すと対象から外れ、強調・対象欄・案内が選ぶ前に戻る', () => {
    const h = mount();
    const bar = h.text('option-bar-target');
    h.click(AT.P);
    h.expectPicked('A');
    expect(h.text('option-bar-target')).not.toBe(bar);
    h.click(AT.Q);
    h.expectPicked();
    expect(h.text('option-bar-target')).toBe(bar);
    expect(h.text('option-bar-next-step')).toBe(MERGE_STRINGS.guideSelect);
  });

  it('国を 2 つ選んでから片方の別の所を押すと、その国だけが外れ、対象欄の件数と強調が減る', () => {
    const h = mount();
    h.click(AT.Z);
    const one = h.text('option-bar-target');
    h.click(AT.P);
    h.expectPicked('U', 'A');
    expect(h.text('option-bar-target')).not.toBe(one);
    h.click(AT.Q);
    expect(h.hits).toEqual(['U', 'A', 'A']);
    h.expectPicked('U');
    expect(h.text('option-bar-target')).toBe(one);
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
  });
});

describe('B638: 対象から外れたことをステータスバーで知らせる', () => {
  it('外れた国の名前を言う。対象に加えただけなら何も言わない', () => {
    const h = mount();
    h.click(AT.Z);
    h.click(AT.P);
    expect(h.status()).toBeNull();
    h.click(AT.Q);
    h.expectPicked('U');
    expect(h.status()).toBe('「agg-A」を対象から外しました。');
  });

  it('外した国をまた対象に加えると、外したという文は残らない', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Q);
    h.click(AT.P);
    h.expectPicked('A');
    expect(h.status()).toBe('「agg-A」を対象に追加しました。');
  });

  it('外した後に別の操作の結果が出ていれば、対象に加えてもその文を消さない', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Q);
    h.announce('別の操作の結果');
    h.click(AT.P);
    expect(h.status()).toBe('別の操作の結果');
  });
});

describe('深さ 1: 描かれている州と直轄領が選ばれる', () => {
  it('同じ国の州 2 つを押して確定すると、州どうしの結合になる', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.P);
    h.click(AT.Q);
    h.expectPicked('P', 'Q');
    expect(h.openOptions()).toEqual(['P', 'Q']);
    const after = layout(h.confirm());
    expect(after).toContain('A');
    expect(after).not.toContain('P<A');
    expect(after).not.toContain('Q<A');
  });

  it('直轄領の土地を押すと、直轄領が対象になる', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.D);
    h.click(AT.Z);
    h.expectPicked('D', 'Z');
  });
});

describe('選んだ後に表示を変えても、選んだ地物と強調が揃っている', () => {
  it('深さを変えても対象は変わらず、続けて押した所は今の深さで選ばれる', () => {
    const h = mount();
    h.click(AT.P);
    h.depth(1);
    h.expectPicked('A');
    h.click(AT.Z);
    h.expectPicked('A', 'Z');
    h.depth(0);
    h.expectPicked('A', 'Z');
  });

  it('年を動かすと、強調はその年の国の土地になる（州 P が終わった後は 2 か所）', () => {
    const h = mount();
    h.click(AT.P);
    h.moveTo(P_END + 100);
    h.expectPicked('A');
    expect(h.highlight()).toHaveLength(2);
  });

  it('対象の国を非表示にしても、対象のまま', () => {
    const h = mount();
    h.click(AT.P);
    h.hide('A');
    h.expectPicked('A');
  });

  it('州を選んでから深さを 0 に戻して同じ国を押すと、上位・下位の関係なので確定できない理由を出す', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.P);
    h.depth(0);
    h.click(AT.Q);
    h.expectPicked('P', 'A');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    expect(h.text('option-bar-next-step')).toBe(MSG_MERGE_VERTICAL);
  });
});

describe('描かれていないものは選ばれず、描かれているものは選ばれる', () => {
  it('集約地物でない国は、深さに関わらずその国。穴の中と、何も無い所は選ばれない', () => {
    const h = mount();
    h.click([90, 10]);
    h.click([150, 50]);
    h.expectPicked();
    h.click(AT.W);
    h.expectPicked('W');
    h.depth(3);
    h.click(AT.P);
    h.expectPicked('W', 'P');
  });

  it('形を持ったまま下位領域を持つ面情報: 下位領域の土地を押しても上位領域が選ばれ、押した所も強調する', () => {
    const h = mount();
    h.click([135, 5]);
    h.expectPicked('V');
    expect(h.highlight()).toHaveLength(2);
  });

  it('非表示の国の土地を押しても選ばれない', () => {
    const h = mount();
    h.hide('A');
    h.click(AT.P);
    h.expectPicked();
  });

  it('種別の絞り込みで面情報を隠すと選ばれない', () => {
    const h = mount();
    act(() => h.store.getState().setFilterKindVisible(FEATURE_KIND_AXIS.Area, false));
    h.click(AT.P);
    h.click(AT.W);
    h.expectPicked();
  });

  it('深さ 0 でも、選択中の州は一番上に描かれているので、押すとその州。隣は国のまま', () => {
    const h = mount();
    h.select('P');
    h.click(AT.P);
    h.click(AT.Z);
    expect(h.hits).toEqual(['P', 'U']);
    h.expectPicked('P', 'U');
  });

  it('点情報と線情報は対象にならず、その下に描かれている面情報が選ばれる', () => {
    const h = mount();
    h.click([5, 5]);
    h.expectPicked('A');
    cleanup();
    const deep = mount();
    deep.depth(1);
    deep.click([25, 5]);
    deep.expectPicked('Q');
  });

  it.each([0, 360, -720])('経度 180 度をまたぐ国は、地図を %d 度ずらしていても、線のどちら側でも選べる', (turn) => {
    for (const lon of [178, 182]) {
      const h = mount({ centerLon: 180 + turn });
      h.click([lon + turn, 5]);
      expect(h.hits).toEqual(['T']);
      h.expectPicked('T');
      cleanup();
    }
  });
});
