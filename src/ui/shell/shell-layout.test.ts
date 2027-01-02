// @vitest-environment jsdom
// シェルの各部の寸法をCSSの宣言で固定する。jsdomはレイアウトを持たずpxを測れないため。
// 固定幅の枠に入れて中身だけ差し替える形が崩れたら赤くなる（行の高さ・折り返し・区画の伸縮・はみ出し）。実寸はE2Eで見る。

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readSourceText } from '../../test-support/read-source-text';
import { allStyleRules, decl, declarationNames, mediaRules, readCssRules, ruleBody as cssRuleBody, styleRules } from '../../test-support/css-rules';
import { snapRadiusPx } from '../../domain/editing/snap';
import { DEFAULT_FIT_PADDING_RATIO } from '../../render/fit';
import { RAIL_GROUP_WIDTH } from '../time/rail-fold';
import { TICK_OVERHANG_PX } from '../time/rail-ticks';
import {
  VERTEX_CANDIDATE_MAX_HEIGHT,
  VERTEX_CANDIDATE_WIDTH,
} from '../map/VertexCandidateList';
import {
  SIDEBAR_LIST_MIN_HEIGHT,
  SIDEBAR_PROPERTIES_MIN_HEIGHT,
  SIDEBAR_PROPERTIES_MIN_RATIO,
  SIDEBAR_SPLITTER_HEIGHT,
} from './Sidebar';
import { ALL_TOOLS, TOOL_GROUPS } from './tools';

// 改行をLFに揃えないと、複数行セレクタの照合が環境次第で外れる。
const here = dirname(fileURLToPath(import.meta.url));
const shellCss = readCssRules(readSourceText(resolve(here, 'shell.css')));
// 測量の帯は別ファイルだが、折り返すとアプリバーの高さが変わるためここで固定する。
const surveyCss = readCssRules(readSourceText(resolve(here, '../survey/survey.css')));

const ruleBody = (selector: string, rules = shellCss) => cssRuleBody(rules, selector);
const mediaBlock = (condition: string) => mediaRules(shellCss, condition);
const selectors = (rules: readonly CSSRule[]): string =>
  styleRules(rules).map((rule) => rule.selectorText).join('\n');

function px(value: string | undefined, what: string): number {
  const m = /^(-?[\d.]+)px$/.exec(value ?? '');
  if (m === null) throw new Error(`px で書かれていない: ${what} = ${String(value)}`);
  return Number(m[1]);
}

function rootColor(value: string | undefined): string {
  const variable = /^var\((--c-[a-z-]+)\)$/.exec(value ?? '')?.[1];
  if (!variable) throw new Error(`色の変数を参照していない: ${String(value)}`);
  const color = decl(ruleBody(':root'), variable);
  if (!color) throw new Error(`色が未定義: ${variable}`);
  return color;
}

describe('B103: 注意や操作の色を共通の変数から引く', () => {
  it.each([
    ['../property/property.css', '.property-panel__save-reason', 'color', '#c0392b'],
    ['../property/property.css', '.property-panel__danger > summary', 'color', '#a33'],
    ['../help-tools/help-tools.css', '.settings-dialog__errors', 'color', '#842029'],
    ['../file-ops/basemap-aspect.css', '.basemap-aspect-dialog__refusal', 'color', '#b00020'],
    ['../conflict/conflict.css', '.conflict-dialog__paused', 'background', '#fff3cd'],
    ['../knife/knife.css', '.knife-choice--selected', 'background', '#fff8e1'],
    ['shell.css', '.impact-confirm-dialog__confirm', 'background', '#b3261e'],
    ['shell.css', ".toolbar button[aria-pressed='true']", 'color', '#fff'],
  ])('%s の %s の色を保つ', (file, selector, property, color) => {
    const css = readCssRules(readSourceText(resolve(here, file)));
    const value = decl(ruleBody(selector, css), property);
    expect(rootColor(value)).toBe(color);
  });
});

describe('オプションバーの寸法契約（K-3, 設計書 §C.4 / §B.4）', () => {
  it('行は 40px 固定・折り返さない・はみ出さない', () => {
    const bar = ruleBody('.option-bar');
    expect(decl(bar, 'display')).toBe('flex');
    // 高さが固定でないと中身が増えたときに地図の上端が下がる。値はシェルの変数1か所に置く。
    expect(decl(bar, 'height')).toBe('var(--shell-optionbar-h)');
    expect(decl(ruleBody('.app-shell'), '--shell-optionbar-h')).toBe('40px');
    expect(decl(bar, 'box-sizing')).toBe('border-box');
    expect(decl(bar, 'flex-wrap')).toBe('nowrap');
    expect(decl(bar, 'overflow')).toBe('hidden');
  });

  it('固定幅の 3 区画は中身の有無で外寸が変わり得ない（対象欄の幅は窓幅だけで決まる。B775）', () => {
    expect(decl(ruleBody('.option-bar__tool'), 'flex')).toBe('0 0 112px');
    expect(decl(ruleBody('.option-bar__target'), 'flex')).toBe(
      '0 0 clamp(240px, calc(240px + (100vw - 1366px) * 0.5), 440px)',
    );
    expect(decl(ruleBody('.option-bar__commit'), 'flex')).toBe('0 0 176px');
  });

  it('伸縮するのは「次の一手」だけで、設定欄は縮まない（畳みの予算をそのまま嵌めるため）', () => {
    expect(decl(ruleBody('.option-bar__next'), 'flex')).toBe('1 1 auto');
    // 設定欄が縮むと折りたたみ用の幅の上限と実際の寸法がずれ、「≫」が欄の外へはみ出す。幅の上限は
    // `OptionBar.tsx` が `max-width` として設定する。
    expect(decl(ruleBody('.option-bar__settings'), 'flex')).toBe('0 0 auto');
  });

  it('設定欄には下限がある（「次の一手」が長くても部品 2 個ぶんは読める）', () => {
    // 下限は配置されている 2 つの部品（吸着 ▾ と［1つ戻す］）が並ぶ幅。1 部品分だと［1つ戻す］が切り
    // 落とされる。縮小は「次の一手」側で引き受ける。
    expect(decl(ruleBody('.option-bar__settings'), 'min-width')).toBe('136px');
    // 「次の一手」は文＋ボタンのflexなので、`min-width` は0でなければならない。
    expect(decl(ruleBody('.option-bar__next'), 'min-width') ?? '0').toBe('0');
  });

  it('5 区画すべてが min-width:0 + overflow:hidden（中身が枠を押し広げられない）', () => {
    // 設定欄だけ個別規則で `min-width` を上書きするが、共有規則の 0 は中身の最小幅が外側へ
    // 影響しないようにするため必要。
    const shared = ruleBody(
      '.option-bar__tool,\n.option-bar__target,\n.option-bar__next,\n.option-bar__settings,\n.option-bar__commit',
    );
    expect(decl(shared, 'min-width')).toBe('0');
    expect(decl(shared, 'overflow')).toBe('hidden');
    expect(decl(shared, 'white-space')).toBe('nowrap');
    expect(decl(shared, 'height')).toBe('100%');
  });

  it('確定ボタンは U-8 の下限（高さ 30px・幅 60px）を満たす', () => {
    const button = ruleBody('.option-bar__commit-button');
    expect(decl(button, 'min-height')).toBe('var(--control-h-lg)');
    expect(decl(ruleBody(':root'), '--control-h-lg')).toBe('32px');
    expect(decl(button, 'min-width')).toBe('60px');
  });
});

describe('状態行の寸法契約（K-3 と同じ規則, 設計書 §C.8）', () => {
  it('行は 28px 固定・折り返さない・はみ出さない', () => {
    const bar = ruleBody('.statusbar');
    expect(decl(bar, 'height')).toBe('var(--shell-status-h)');
    expect(decl(ruleBody('.app-shell'), '--shell-status-h')).toBe('28px');
    expect(decl(bar, 'box-sizing')).toBe('border-box');
    expect(decl(bar, 'flex-wrap')).toBe('nowrap');
    expect(decl(bar, 'overflow')).toBe('hidden');
  });

  it('枠の幅は中身で動かない（座標 240 / 縮尺 160 / 直前の結果 1fr / 最終保存 176）', () => {
    expect(decl(ruleBody('.statusbar__frame--coords'), 'flex')).toBe('0 0 240px');
    expect(decl(ruleBody('.statusbar__frame--scale'), 'flex')).toBe('0 0 160px');
    expect(decl(ruleBody('.statusbar__frame--result'), 'flex')).toBe('1 1 auto');
    expect(decl(ruleBody('.statusbar__frame--saved'), 'flex')).toBe('0 0 176px');
  });

  it('取り消しの枠は 160px を下限に伸びず、足りなければ直前の結果より先に縮む（B597）', () => {
    const undo = ruleBody('.statusbar__frame--undo');
    expect(decl(undo, 'min-width')).toBe('160px');
    const [grow, shrink, basis] = (decl(undo, 'flex') ?? '').split(' ');
    expect([grow, basis]).toEqual(['0', 'auto']);
    const resultShrink = (decl(ruleBody('.statusbar__frame--result'), 'flex') ?? '').split(' ')[1];
    // 割合の差が小さいと、直前の結果も 1px に満たない分だけ縮み、末尾に省略の印が付く。
    expect(Number(shrink) / Number(resultShrink)).toBeGreaterThanOrEqual(1_000_000);
  });

  it('枠は中身に押し広げられない（min-width:0 + overflow:hidden + nowrap）', () => {
    const frame = ruleBody('.statusbar__frame');
    expect(decl(frame, 'min-width')).toBe('0');
    expect(decl(frame, 'overflow')).toBe('hidden');
    expect(decl(frame, 'white-space')).toBe('nowrap');
  });
});

describe('シェルの行割り（オプションバーは地図セルの外のシェル行, K-4 / 結合点 #1）', () => {
  it('.app-shell は 5 行で、アプリバー・オプションバー・状態行の高さが固定（増分 5a）', () => {
    // アプリバーを `auto` にすると中身が増えるたび段が増え、地図の上端が飛ぶ。
    // 時刻レールの高さも中身では変えず、可変なのはオプションバー行と主行だけにする。
    expect(decl(ruleBody('.app-shell'), 'grid-template-rows')).toBe(
      'var(--shell-appbar-h) auto minmax(0, 1fr) var(--shell-timeline-h) var(--shell-status-h)',
    );
    expect(decl(ruleBody('.app-shell'), '--shell-appbar-h')).toBe('32px');
  });

  it('アプリバーは高さ 32px 固定で折り返さない（測量や深さで段が増えない）', () => {
    const bar = ruleBody('.app-shell__menubar');
    expect(decl(bar, 'height')).toBe('var(--shell-appbar-h)');
    expect(decl(bar, 'box-sizing')).toBe('border-box');
    expect(decl(bar, 'flex-wrap')).toBe('nowrap');
    expect(decl(bar, 'overflow')).toBe('hidden');
    expect(decl(ruleBody('.app-shell__topbar'), 'flex-wrap')).toBe('nowrap');
    expect(decl(ruleBody('.longitude-shift'), 'flex-wrap')).toBe('nowrap');
    expect(decl(ruleBody('.survey-controls', surveyCss), 'flex-wrap')).toBe('nowrap');
  });

  it('オプションバー行の高さもシェルの変数 1 か所で決まる', () => {
    const row = ruleBody('.app-shell__optionbar');
    expect(decl(row, 'height')).toBe('var(--shell-optionbar-h)');
    expect(decl(row, 'box-sizing')).toBe('border-box');
  });

  it('中心経度の畳みは窓幅だけで決まる（選択状態・道具・時刻に依存しない）', () => {
    // どの段でも読み出しと ◀▶ は残す。
    const wide = mediaBlock('max-width: 1179px');
    expect(selectors(wide)).toContain(".longitude-shift input[type='range']");
    expect(selectors(wide)).toContain('.longitude-shift__presets');
    const narrow = mediaBlock('max-width: 959px');
    expect(selectors(narrow)).toContain('.longitude-shift__absolute');
    expect(decl(ruleBody(".longitude-shift input[type='range'], .longitude-shift__presets", wide), 'display')).toBe('none');
    expect(decl(ruleBody('.longitude-shift__absolute', narrow), 'display')).toBe('none');
    expect(selectors(wide)).not.toContain('.longitude-shift__readout');
    expect(selectors(wide)).not.toContain('.longitude-shift__buttons');
    expect(selectors(narrow)).not.toContain('.longitude-shift__readout');
    expect(selectors(narrow)).not.toContain('.longitude-shift__buttons');
  });

  it('列は minmax(0, 1fr) — 行の中身が列幅（＝地図セルの幅）に効かない', () => {
    // `1fr` のままだと、折り返さない長い文字列によって列がウィンドウ幅を超え、地図セルまで
    // 広がってしまう。
    expect(decl(ruleBody('.app-shell'), 'grid-template-columns')).toBe('minmax(0, 1fr)');
    const optionRow = ruleBody('.app-shell__optionbar');
    expect(decl(optionRow, 'min-width')).toBe('0');
    expect(decl(optionRow, 'overflow')).toBe('hidden');
  });

  it('行番号がずれていない（オプションバーは 2 行目、地図の主行は 3 行目）', () => {
    // 行を足したり減らしたりしたら、この一覧も同じ変更で直す（行番号の取り違えは静かに壊れる）。
    const rows = [
      ['.app-shell__menubar', 'メニューバー'],
      ['.app-shell__optionbar', 'オプションバー'],
      ['.app-shell__main', '地図の主行'],
      ['.app-shell__timeline', '時間軸'],
      ['.app-shell__statusbar', '状態行'],
    ] as const;
    rows.forEach(([selector, label], index) => {
      expect(
        decl(ruleBody(selector), 'grid-row'),
        `${label}（${selector}）は ${index + 1} 行目のはず。シェルの行が増減したなら、この検査の一覧も合わせて直すこと`,
      ).toBe(String(index + 1));
    });
  });

  it('地図セルの中の入れ子は触っていない（T-3 の取り付け先が生きている）', () => {
    // オプションバーが `.map-area` に入ると、`onMapMount` の `querySelector` が兄弟要素を取り違える。
    expect(decl(ruleBody('.map-area'), 'position')).toBe('absolute');
    expect(decl(ruleBody('.map-area__canvas-mount'), 'inset')).toBe('0');
    expect(decl(ruleBody('.map-area__input'), 'inset')).toBe('0');
    expect(allStyleRules(shellCss).some((rule) => 'selectorText' in rule && /\.map-area[^{}]*\.option-bar/.test(rule.selectorText))).toBe(false);
  });
});

describe('アプリバーの素性表示と主行の列（K-3 / B1 / B2）', () => {
  it('素性表示は固定幅（中身の長さで占有幅が変わらない）', () => {
    // 実幅が中身で変わると、未保存の印が付いたときに地図が飛ぶ。
    // 占有幅を固定し、折り返しの段数を中身で変えない。
    const identity = ruleBody('.app-identity');
    expect(decl(identity, 'flex')).toBe('0 0 var(--shell-identity-w)');
    expect(decl(identity, 'width')).toBe('var(--shell-identity-w)');
    expect(decl(identity, 'box-sizing')).toBe('border-box');
    expect(decl(identity, 'overflow')).toBe('hidden');
    expect(decl(identity, 'white-space')).toBe('nowrap');
    expect(decl(ruleBody('.app-shell'), '--shell-identity-w')).toBe('240px');
  });

  it('未保存の印は「付いていなくても枠が残る」', () => {
    // 枠を常に確保して中身だけ出し入れする（要素ごと出し入れすると、印が付いたときに広がる）。
    const dirty = ruleBody('.app-identity__dirty');
    expect(decl(dirty, 'flex')).toBe('0 0 10px');
    expect(decl(dirty, 'width')).toBe('10px');
  });

  it('主行の中央列は minmax(0, 1fr)、両脇のセルに min-width の下限を書かない', () => {
    // セルに `min-width` の下限を書くと行の合計がウィンドウ幅を超え、タブを押すと画面全体がずれて
    // 戻らない。
    expect(decl(ruleBody('.app-shell__main'), 'grid-template-columns')).toBe(
      'var(--shell-toolbar-w) minmax(0, 1fr) var(--shell-sidebar-w)',
    );
    // 列幅の真実源は grid-template-columns 1 か所。セル側に同じ値を書かない。
    expect(decl(ruleBody('.app-shell__map'), 'min-width')).toBe('0');
    expect(decl(ruleBody('.app-shell__sidebar'), 'min-width')).toBe('0');
  });
});

describe('右パネルの上段は、中の器がスクロールする（教訓 5.61 / 5.62）', () => {
  it('上段（地物一覧）の器はスクロールしない', () => {
    // 外側にもスクロール領域を作ると、行があるのに表示領域の外に出る。
    expect(
      decl(ruleBody(".sidebar__panel[data-testid='sidebar-panel-list'] > .sidebar__panel-body"), 'overflow-y'),
    ).toBe('hidden');
  });
});

describe('時間軸の読み取り（B597 — 横に空きがあるのに文を切らない）', () => {
  it('歴史の錨の行き先の文は 320px を下限に空きへ伸び、伸びる元の幅は中身で決めない', () => {
    expect(decl(ruleBody('.rail__badge'), 'flex')).toBe('1 0 320px');
    expect(decl(ruleBody('.rail__span-note'), 'flex')).toBe('0 1 auto');
    expect(decl(ruleBody('.rail__span-note'), 'min-width')).toBe('0');
  });
});

describe('狭い窓での状態行（D2 — 最小窓で「直前の結果」が潰れない）', () => {
  it('「直前の結果」の枠に下限がある', () => {
    // 下限が無いと、最小の窓で「直前の結果」が読めなくなる。
    expect(decl(ruleBody('.statusbar__frame--result'), 'min-width')).toBe('200px');
  });

  it('狭い窓では両端の 4 枠を詰める（枠を消さずに幅だけ詰める）', () => {
    // 狭いウィンドウでも枠を消さず幅だけ詰める（開いているファイル・未保存の印・最終保存時刻を
    // 見せるため）。
    const media = mediaBlock('max-width: 1180px');
    expect(selectors(media)).toContain('.statusbar__frame--coords');
    expect(selectors(media)).toContain('.statusbar__frame--scale');
    expect(selectors(media)).toContain('.statusbar__frame--undo');
    expect(selectors(media)).toContain('.statusbar__frame--saved');
    expect(styleRules(media).some((rule) => decl([rule.style], 'display') === 'none')).toBe(false);
    // 800px で収まる合計であること（余白 20 ＋ 隙間 32 ＋ 4 枠 ＋ 下限 200 ≦ 800）。
    const widths = styleRules(media).flatMap(({ style }) => {
      const flex = /^0 0 (\d+)px$/.exec(decl([style], 'flex') ?? '');
      const min = /^(\d+)px$/.exec(decl([style], 'min-width') ?? '');
      return [flex, min].flatMap((match) => match === null ? [] : [Number(match[1])]);
    });
    expect(widths).toHaveLength(4);
    const total = widths.reduce((a, b) => a + b, 0);
    expect(total + 200 + 32 + 20).toBeLessThanOrEqual(800);
  });
});

describe('鍵はアプリバー右端の 96px 固定枠（手直し D1 / 設計書 §C.1 の 4）', () => {
  it('枠は 96px 固定で、中身の長さで占有幅が変わらない', () => {
    // 枠を中身に合わせると編集ロックの切り替えでアプリバーの右端が動くため、枠は固定する。
    const lock = ruleBody('.app-shell__lock');
    expect(decl(lock, 'flex')).toBe('0 0 var(--shell-lock-w)');
    expect(decl(lock, 'width')).toBe('var(--shell-lock-w)');
    expect(decl(lock, 'box-sizing')).toBe('border-box');
    expect(decl(lock, 'overflow')).toBe('hidden');
    expect(decl(ruleBody('.app-shell'), '--shell-lock-w')).toBe('96px');
  });

  it('鍵のボタンは枠いっぱいで、折り返さない（アプリバーの 32px を突き破らない）', () => {
    const button = ruleBody('.app-shell__lock-button');
    expect(decl(button, 'width')).toBe('100%');
    expect(decl(button, 'box-sizing')).toBe('border-box');
    expect(decl(button, 'white-space')).toBe('nowrap');
    expect(decl(button, 'overflow')).toBe('hidden');
  });
});

describe('左のレールは道具 12 個が縦に収まる（手直し D2 / 設計書 §C.3）', () => {
  /** 時刻レールの高さ。内訳は余白4＋読み取り24＋錨レーン28＋目盛り22＋操作列32＋枠線2。 */
  const TIMELINE_H = 112;

  const groupSizes = [...TOOL_GROUPS.map((g) => g.tools.length), 1 /* 調べる（測る） */];

  it('レールの幅は 88px（シェルの変数 1 か所）', () => {
    expect(decl(ruleBody('.app-shell'), '--shell-toolbar-w')).toBe('88px');
  });

  it('道具のレールの左右の余白は、いちばん長い名前（◎ 穴・飛び地）が入る幅を残す', () => {
    // 文字に使える幅 = 88 − 枠線 1 − レールの左右 − ボタンの左右 padding − ボタンの枠線 2。
    const railSide = px(decl(ruleBody('.toolbar'), 'padding')?.split(' ')[1], '.toolbar の padding（横）');
    const btnSide = px(
      decl(ruleBody('.toolbar button'), 'padding')?.split(' ')[1],
      '.toolbar button の padding（横）',
    );
    const railW = px(decl(ruleBody('.app-shell'), '--shell-toolbar-w'), '--shell-toolbar-w');
    const textWidth = railW - 1 - railSide * 2 - btnSide * 2 - 2;
    // 「◎ 穴・飛び地」の文字幅は 75.3px で、4px 余白では 70px しか無く 5px 切れる。
    expect(textWidth).toBeGreaterThanOrEqual(77);
  });

  it('窓が低くて縦スクロール条（約 15px）が出る間は、レールを広げて名前が入る幅を残す', () => {
    // 縦スクロール条は隠さず出す。
    const block = mediaBlock('max-height: 689px');
    // 幅の変数は `.app-shell` に置く（grid 列とオーバーレイの橋が参照するため。別の規則では
    // 効かない）。
    const railW = px(decl(ruleBody('.app-shell', block), '--shell-toolbar-w'), '低い窓の --shell-toolbar-w');
    const railSide = px(decl(ruleBody('.toolbar'), 'padding')?.split(' ')[1], '.toolbar の padding（横）');
    const btnSide = px(
      decl(ruleBody('.toolbar button'), 'padding')?.split(' ')[1],
      '.toolbar button の padding（横）',
    );
    // 棒が出始める高さ（下の予算の検査と同じ計算）と、幅を広げる境界の突き合わせ。
    const thresholds = shellCss.filter((rule): rule is CSSMediaRule => rule.type === CSSRule.MEDIA_RULE)
      .flatMap((rule) => {
        const m = /^\(max-height:\s*(\d+)px\)$/.exec(rule.conditionText);
        const definesWidth = styleRules(Array.from(rule.cssRules)).some((nested) =>
          nested.selectorText === '.app-shell' && decl([nested.style], '--shell-toolbar-w') !== undefined,
        );
        return m !== null && definesWidth ? [Number(m[1])] : [];
      });
    const buttonH = px(
      decl(ruleBody('.toolbar button'), 'min-height'),
      '.toolbar button の min-height',
    );
    const content =
      2 * px(decl(ruleBody('.toolbar'), 'padding')?.split(' ')[0], '道具の上下余白') +
      px(decl(ruleBody('.toolbar__tools'), 'gap'), '群の間') * (groupSizes.length - 1) +
      px(decl(ruleBody('.toolbar__group'), 'gap'), '群の中') * groupSizes.reduce((a, n) => a + (n - 1), 0) +
      buttonH * groupSizes.reduce((a, b) => a + b, 0);
    const fitShort = 32 + 40 + 28 + 104 + content; // 690: レーンが縮んだ窓の下限側
    const fitTall = 32 + 40 + 28 + TIMELINE_H + content;
    expect(fitTall).toBeLessThanOrEqual(700);
    expect(new Set(thresholds)).toEqual(new Set([fitShort - 1]));
    const SCROLLBAR = 15;
    const textWidth = railW - 1 - railSide * 2 - btnSide * 2 - 2 - SCROLLBAR;
    expect(textWidth).toBeGreaterThanOrEqual(76); // 75.3px を切り上げた値
    // 条を隠す宣言（`scrollbar-width`）は置かない。
    expect(decl(ruleBody('.app-shell__toolbar'), 'scrollbar-width')).toBeUndefined();
  });

  it('道具のボタンは padding と枠線を高さの内側に入れる（border-box）', () => {
    // `box-sizing` が `content-box` だと `min-height: 36px` にpaddingと枠線が加わり46pxになる。
    // 12個で120pxの差になり、レールがあふれる。
    const button = ruleBody('.toolbar button');
    expect(decl(button, 'box-sizing')).toBe('border-box');
    expect(decl(button, 'min-height')).toBe('36px');
  });

  it('高さの計算に使う道具の数は、道具の一覧と「測る」の合計である', () => {
    const buttonCount = groupSizes.reduce((a, b) => a + b, 0);
    // 数の元は `tools.ts` 側。道具を足すと高さの予算も増える。
    expect(buttonCount).toBe(ALL_TOOLS.length + 1);
  });

  it('B476: 690〜700px は全道具が収まり、689px では送れる', () => {
    const toolbar = ruleBody('.toolbar');
    const padding = decl(toolbar, 'padding')?.split(' ') ?? [];
    const content = px(padding[0], '道具の上の余白') + px(padding[2] ?? padding[0], '道具の下の余白')
      + px(decl(ruleBody('.toolbar__tools'), 'gap'), '群の間') * (groupSizes.length - 1)
      + px(decl(ruleBody('.toolbar__group'), 'gap'), '群の中') * groupSizes.reduce((n, size) => n + size - 1, 0)
      + px(decl(ruleBody('.toolbar button'), 'min-height'), 'ボタンの高さ') * groupSizes.reduce((n, size) => n + size, 0);
    const shell = ruleBody('.app-shell');
    const fixed = ['--shell-appbar-h', '--shell-optionbar-h', '--shell-status-h']
      .reduce((n, name) => n + px(decl(shell, name), name), 0);
    const lane = px(decl(ruleBody('.app-shell', mediaBlock('max-height: 699px')), '--rail-lane-h'), '低い窓の錨レーン');
    const standardLane = px(decl(shell, '--rail-lane-h'), '標準の錨レーン');
    const available = (height: number): number =>
      height - fixed - TIMELINE_H + (height <= 699 ? standardLane - lane : 0);
    for (let height = 690; height <= 700; height += 1) {
      expect(content, `${String(height)}px: 道具 ${String(content)}px / 枠 ${String(available(height))}px`).toBeLessThanOrEqual(available(height));
    }
    expect(content).toBeGreaterThan(available(689));
  });

  it('最小の窓（800×600）は収まらないので「送れる」ようにしてある', () => {
    // 最小の窓には入らないため、隠さず送れるようにする。
    expect(decl(ruleBody('.app-shell__toolbar'), 'overflow-y')).toBe('auto');
    expect(decl(ruleBody('.app-shell__toolbar'), 'overflow-x')).toBe('hidden');
  });
});

describe('設定欄の畳み「≫」（手直し D3 / 設計書 §B.4）', () => {
  it('部品は縮まない（潰れて「入っている」ように見えない）', () => {
    // 部品が縮むと入り切っていないことが実測値に現れず、「≫」へ送る判断を誤る。
    expect(decl(ruleBody('.option-bar__slot'), 'flex')).toBe('0 0 auto');
  });

  it('パネルは `[hidden]` の打ち消しを併記している（教訓 5.56 / K-2）', () => {
    // クラスの `display: flex` は `[hidden]` より優先されるため、上書きが無いと閉じても残ってクリックを妨げる。
    expect(decl(ruleBody('.option-bar__overflow-panel[hidden]'), 'display')).toBe('none');
    const panel = ruleBody('.option-bar__overflow-panel');
    // 帯は `overflow: hidden` なので、`fixed` でないと下へ伸ばした瞬間に切れる。
    expect(decl(panel, 'position')).toBe('fixed');
  });

  it('「≫」ボタンは押せる大きさを持つ', () => {
    const button = ruleBody('.option-bar__overflow-button');
    expect(decl(button, 'min-height')).toBe('var(--control-h)');
    expect(px(decl(ruleBody(':root'), '--control-h'), '--control-h')).toBeGreaterThanOrEqual(24);
    expect(px(decl(button, 'min-width'), '≫ の min-width')).toBeGreaterThanOrEqual(24);
    expect(decl(button, 'flex')).toBe('0 0 auto');
  });
});

describe('「◯◯ ▾」のパネルは帯の「折り返さない」を受け継がない（［表示］の板の種別の行）', () => {
  it('器の class が文の折り返しを戻す（設定欄は nowrap のまま）', () => {
    // 設定欄の `nowrap` を継承すると案内文が1行のまま伸びるため、折り返しを戻す。
    expect(decl(ruleBody('.option-popover__layer'), 'white-space')).toBe('normal');
  });

  it('［表示］の板の欄（fieldset）は中身の最長の 1 行まで広がらない', () => {
    // `min-inline-size: min-content` のままだと長い種別名で欄ごと延び、ボタンが板の外へ出る。
    const fieldset = ruleBody('.display-filter fieldset');
    expect(decl(fieldset, 'min-inline-size')).toBe('0');
    expect(decl(fieldset, 'min-width')).toBe('0');
    const kinds = ruleBody('.display-filter__kinds,\n.display-filter__emphasize-kinds,\n.display-filter__grid');
    expect(decl(kinds, 'flex-wrap')).toBe('wrap');
    const name = ruleBody('.display-filter__label-name');
    expect(decl(name, 'min-width')).toBe('0');
    expect(decl(name, 'text-overflow')).toBe('ellipsis');
  });
});

describe('時刻レールの寸法契約（設計書 §C.7。増分 6）', () => {
  it('帯は 112px 固定で、中身が増えても伸びない', () => {
    const shell = ruleBody('.app-shell');
    expect(decl(shell, '--rail-lane-h')).toBe('28px');
    expect(decl(shell, '--shell-timeline-h')).toBe(
      'calc(4px + 24px + var(--rail-lane-h) + 22px + 32px + 2px)',
    );
    const row = ruleBody('.app-shell__timeline');
    expect(decl(row, 'height')).toBe('var(--shell-timeline-h)');
    expect(decl(row, 'box-sizing')).toBe('border-box');
    // `max-height` を付けて高さを `auto` にすると、入力エラーが出たときに帯が伸びる。
    expect(decl(row, 'max-height')).toBeUndefined();
    expect(decl(row, 'overflow')).toBe('hidden');
    const rail = ruleBody('.rail');
    expect(decl(rail, 'height')).toBe('var(--shell-timeline-h)');
    expect(decl(rail, 'overflow')).toBe('hidden');
  });

  it('4 段の高さが設計書どおり（読み取り 24 / レーン 28 / 目盛り 22 / 操作列 32）', () => {
    expect(px(decl(ruleBody('.rail__readout'), 'height'), '読み取り')).toBe(24);
    expect(decl(ruleBody('.rail__lane-box'), 'height')).toBe('var(--rail-lane-h)');
    expect(px(decl(ruleBody('.rail__ticks'), 'height'), '目盛り')).toBe(22);
    expect(px(decl(ruleBody('.rail__controls'), 'height'), '操作列')).toBe(32);
  });

  it('窓が低いとレーンが 20px に縮む（**窓の大きさだけで決まる**＝ K-3）', () => {
    const block = mediaBlock('max-height: 699px');
    expect(decl(ruleBody('.app-shell', block), '--rail-lane-h')).toBe('20px');
    expect(selectors(block)).not.toContain('active');
    expect(selectors(block)).not.toContain('selected');
  });

  it('錨レーンと目盛りは同じ内寸を使う（印と目盛りがずれない）', () => {
    // 両行が同じ変数から余白を引かないと、同じ軸に2つの写像が並ぶ。
    expect(decl(ruleBody('.rail__lane-box'), 'margin-right')).toBe('var(--rail-unit-gutter)');
    expect(decl(ruleBody('.rail__ticks-unit'), 'flex')).toBe('0 0 var(--rail-unit-gutter)');
    // 余白は右端ラベルのはみ出しを含む。より長いラベルは `RailTicks` が同じ値まで左へ寄せる。
    expect(decl(ruleBody('.app-shell'), '--rail-unit-gutter')).toBe(
      'calc(var(--rail-unit-text) + var(--rail-tick-overhang) + 6px)',
    );
    expect(decl(ruleBody('.app-shell'), '--rail-tick-overhang')).toBe(`${String(TICK_OVERHANG_PX)}px`);
  });

  it('操作列は折り返さない（段が増えると地図の上端が動く）', () => {
    const controls = ruleBody('.rail__controls');
    expect(decl(controls, 'flex-wrap')).toBe('nowrap');
    expect(decl(controls, 'overflow')).toBe('hidden');
    expect(px(decl(controls, 'gap'), '操作列の gap')).toBe(8);
  });

  it('まとまりの幅は `rail-fold.ts` の見積りと同じ数を嵌める（教訓 5.74）', () => {
    const basis = (selector: string, what: string): number =>
      px(decl(ruleBody(selector), 'flex')?.split(' ')[2], what);
    expect(basis('.rail__group--step1', '±1')).toBe(RAIL_GROUP_WIDTH.step1);
    expect(basis('.rail__group--step10', '10 年')).toBe(RAIL_GROUP_WIDTH.step10);
    expect(basis('.rail__group--step100', '100 年')).toBe(RAIL_GROUP_WIDTH.step100);
    expect(basis('.rail__year', '年入力')).toBe(RAIL_GROUP_WIDTH.year);
    expect(basis('.rail__ymd', '月日 ▾')).toBe(RAIL_GROUP_WIDTH.ymd);
    expect(basis('.rail__unit', 'ステップ単位')).toBe(RAIL_GROUP_WIDTH.unit);
    expect(basis('.rail__overflow', '≫')).toBe(RAIL_GROUP_WIDTH.overflow);
    // 一部だけ見ると、残りの幅が予算とずれても気付けない。
    expect(basis('.rail__playback', '再生')).toBe(RAIL_GROUP_WIDTH.playFull);
    expect(
      basis(".rail__controls[data-fold='keysOnly'] .rail__playback", '再生（▶ だけ）'),
    ).toBe(RAIL_GROUP_WIDTH.playMin);
    expect(basis('.rail__zoom', '拡大 3 ボタン')).toBe(RAIL_GROUP_WIDTH.zoomFull);
    expect(basis('.rail__zoom--menu', '拡大 ▾')).toBe(RAIL_GROUP_WIDTH.zoomMenu);
    expect(basis('.rail__anchor-jump', '錨ジャンプ')).toBe(RAIL_GROUP_WIDTH.anchorJump);
  });

  it('まとまりは中身の最小幅で押し広がらない（`min-width: 0`）', () => {
    // `min-width: auto` だと中身の最小幅が `flex-basis` に勝つ。
    // ステップ単位は予算76pxに対して100.8pxを占める。
    expect(decl(ruleBody('.rail__group'), 'min-width')).toBe('0');
  });

  it('再生ボタンは「再生」⇄「一時停止」で幅が変わらない', () => {
    // 字数が違うので、幅を固定しないと押すだけで操作列の幅が 23.5px 動く。
    const button = ruleBody('.timeline-playback__button');
    expect(px(decl(button, 'width'), '再生ボタンの width')).toBeGreaterThan(0);
  });

  it('±1 の送りと再生は U-8 の下限（64×32）を守る', () => {
    const button = ruleBody('.timeline-step__button');
    expect(px(decl(button, 'min-height'), '±1 の min-height')).toBe(32);
    expect(px(decl(button, 'min-width'), '±1 の min-width')).toBe(64);
  });

  it('レールのポップオーバーは `[hidden]` の打ち消しを併記している（教訓 5.56 / K-2）', () => {
    expect(decl(ruleBody('.rail__popover[hidden]'), 'display')).toBe('none');
    expect(decl(ruleBody('.rail__popover'), 'position')).toBe('fixed');
  });

  it('束の吹き出しも画面座標で置く（帯の `overflow: hidden` で切れない）', () => {
    // `absolute` だと帯の `overflow: hidden` で上へ伸びた分が切れ、中のボタンが押せなくなる。
    const bundle = ruleBody('.rail__bundle');
    expect(decl(bundle, 'position')).toBe('fixed');
    expect(decl(bundle, 'pointer-events')).toBe('none');
    expect(decl(ruleBody('.rail__bundle button'), 'pointer-events')).toBe('auto');
  });

  it('断りの読み上げは寸法を持たない（断りで帯が伸びない）', () => {
    const error = ruleBody('.rail__year-error');
    expect(decl(error, 'position')).toBe('absolute');
    expect(px(decl(error, 'width'), '断りの width')).toBe(1);
    expect(px(decl(error, 'height'), '断りの height')).toBe(1);
  });
});

describe('地図セルの中に置く部品（設計書 §B.5 の台帳 #10〜#12。増分 6）', () => {
  it('ズームと全体表示は右下 16px 内側・40px 幅（台帳の寸法どおり）', () => {
    const box = ruleBody('.map-view-controls');
    expect(px(decl(box, 'right'), 'right')).toBe(16);
    expect(px(decl(box, 'bottom'), 'bottom')).toBe(16);
    expect(px(decl(box, 'width'), 'width')).toBe(40);
    const button = ruleBody('.map-view-controls__button');
    expect(px(decl(button, 'width'), 'ボタンの width')).toBe(40);
    expect(px(decl(button, 'height'), 'ボタンの height')).toBe(40);
  });

  it('縮尺バーは **押せない**（表示だけ）', () => {
    expect(decl(ruleBody('.map-area__overlay > .map-scale-bar'), 'pointer-events')).toBe(
      'none',
    );
    expect(px(decl(ruleBody('.map-scale-bar'), 'bottom'), '縮尺バーの bottom')).toBe(16);
    expect(px(decl(ruleBody('.map-scale-bar'), 'height'), '縮尺バーの height')).toBe(20);
  });

  it('頂点の候補一覧は一時部品で、幅と高さは端で内側へ寄せる計算と同じ値', () => {
    // 幅は部品の定数とCSSで食い違ったら失敗させる。
    const box = ruleBody('.vertex-candidates');
    expect(decl(box, 'position')).toBe('absolute');
    expect(px(decl(box, 'width'), '候補一覧の width')).toBe(VERTEX_CANDIDATE_WIDTH);
    expect(px(decl(box, 'max-height'), '候補一覧の max-height')).toBe(
      VERTEX_CANDIDATE_MAX_HEIGHT,
    );
  });
});

describe('初回起動のガイド（FR-118 / 設計書 §H.3。増分 6）', () => {
  it('**地図には重ねない**（右パネルの下・時刻レールの上）', () => {
    const box = ruleBody('.first-run-guide');
    expect(decl(box, 'bottom')).toBe(
      'calc(var(--shell-status-h) + var(--shell-timeline-h) + 12px)',
    );
    expect(decl(box, 'pointer-events')).toBe('none');
    expect(decl(ruleBody('.first-run-guide__panel'), 'pointer-events')).toBe('auto');
  });

  it('上端はオプションバーの下で止まり、入り切らない手順だけを巻き取る（B598）', () => {
    // 下端だけで固定すると小さいウィンドウで題名が上へはみ出て編集ロックを覆う。上限はサイドバー
    // 列の高さから上下 12px を引いた値。
    const box = ruleBody('.first-run-guide');
    expect(decl(box, 'max-height')).toBe(
      'calc(100% - var(--shell-appbar-h) - var(--shell-optionbar-h) - var(--shell-timeline-h) - var(--shell-status-h) - 24px)',
    );
    expect(decl(box, 'display')).toBe('flex');
    expect(decl(box, 'flex-direction')).toBe('column');

    const panel = ruleBody('.first-run-guide__panel');
    expect(decl(panel, 'display')).toBe('flex');
    expect(decl(panel, 'flex-direction')).toBe('column');
    expect(decl(panel, 'min-height')).toBe('0');

    expect(decl(ruleBody('.first-run-guide__panel h3'), 'flex')).toBe('0 0 auto');
    expect(decl(ruleBody('.first-run-guide__panel__actions'), 'flex')).toBe('0 0 auto');
    const steps = ruleBody('.first-run-guide__panel ol');
    expect(decl(steps, 'flex')).toBe('1 1 auto');
    expect(decl(steps, 'min-height')).toBe('0');
    expect(decl(steps, 'overflow-y')).toBe('auto');
  });
});

describe('時刻レールの案内の文はレーンの 1 行に収まる（B140 / 教訓 5.49・5.50）', () => {
  // 実寸はE2Eで見る。ここでははみ出さない構造の宣言を固定する。
  const texts = ruleBody('.rail__lane-texts');
  const empty = ruleBody('.rail__lane-empty');

  it('文を入れる器が flex の 1 行で、文は縮められて省略記号で切れる', () => {
    expect(decl(texts, 'display')).toBe('flex');
    expect(decl(empty, 'min-width')).toBe('0');
    expect(decl(empty, 'overflow')).toBe('hidden');
    expect(decl(empty, 'text-overflow')).toBe('ellipsis');
    expect(decl(empty, 'white-space')).toBe('nowrap');
    expect(decl(empty, 'position')).not.toBe('absolute');
  });
});

describe('幅の広い窓では、右サイドバーの幅と「選んだ地物」の既定の高さを大きくする（B159・B585）', () => {
  const WIDE_FROM = 1500;
  const wide = mediaBlock(`min-width: ${String(WIDE_FROM)}px`);
  const toolbar = px(decl(ruleBody('.app-shell'), '--shell-toolbar-w'), '道具の欄の幅');
  const narrowSidebar = px(decl(ruleBody('.app-shell'), '--shell-sidebar-w'), '右サイドバーの幅');
  const wideSidebar = px(decl(ruleBody('.app-shell', wide), '--shell-sidebar-w'), '広い窓の右サイドバーの幅');

  it('既定は 280px で、広い窓では 2 割広い', () => {
    expect(narrowSidebar).toBe(280);
    expect(wideSidebar).toBe(336);
  });

  it('切り替わる幅でも、地図は 1366px の窓より狭くならない', () => {
    expect(WIDE_FROM - toolbar - wideSidebar).toBeGreaterThanOrEqual(1366 - toolbar - narrowSidebar);
  });

  it('動作保証の上限の窓（幅 3840px）の［全体表示］で、吸着の半径が設定の 50px のまま効く（B102）', () => {
    const zoom = (3840 - toolbar - wideSidebar) / (360 * (1 + 2 * DEFAULT_FIT_PADDING_RATIO));
    expect(snapRadiusPx(50, zoom)).toBe(50);
  });

  it('下の区画の既定の高さだけを変え、仕切りで決めた高さ（inline の flex）と可動域は変えない', () => {
    const list = ruleBody(".sidebar__panel[data-testid='sidebar-panel-list']", wide);
    expect(decl(list, 'flex')).toBe('0 1 max(281px, min(60%, 100% - 489px))');
    expect(decl(list, 'min-height')).toBeUndefined();
    expect(list.some((body) => declarationNames(body).some((name) => body.getPropertyPriority(name) === 'important'))).toBe(false);
    expect(selectors(wide)).not.toContain('sidebar-panel-properties');
  });
});

describe('右サイドバーの 2 区画と仕切りの寸法（B501）', () => {
  it('仕切りの枠線は高さの内側にあり、CSS と仕切りの可動域の計算が同じ寸法を使う', () => {
    const splitter = ruleBody('.sidebar__splitter');
    expect(decl(splitter, 'box-sizing')).toBe('border-box');
    expect(decl(splitter, 'height')).toBe(`${String(SIDEBAR_SPLITTER_HEIGHT)}px`);
    expect(decl(splitter, 'flex')).toBe(`0 0 ${String(SIDEBAR_SPLITTER_HEIGHT)}px`);
    expect(decl(ruleBody(".sidebar__panel[data-testid='sidebar-panel-list']"), 'min-height')).toBe(
      `${String(SIDEBAR_LIST_MIN_HEIGHT)}px`,
    );
    expect(decl(ruleBody(".sidebar__panel[data-testid='sidebar-panel-properties']"), 'min-height')).toBe(
      `min(${String(SIDEBAR_PROPERTIES_MIN_HEIGHT)}px, ${String(Math.round(SIDEBAR_PROPERTIES_MIN_RATIO * 100))}%)`,
    );
  });
});

describe('動かせる窓の幅（B505）', () => {
  it('見出しの長さは幅に効かず、長い名前は幅の中で折り返す', () => {
    const header = ruleBody('.draggable-panel__header');
    expect(decl(header, 'width')).toBe('0');
    expect(decl(header, 'min-width')).toBe('100%');
    expect(decl(ruleBody('.draggable-panel'), 'overflow-wrap')).toBe('anywhere');
  });
});

describe('選ばれている行の補助の字（B943）', () => {
  /** WCAG のコントラスト比。色は `#rgb`・`#rrggbb`。 */
  function contrast(a: string, b: string): number {
    const luminance = (hex: string): number => {
      const full = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, (c) => c + c) : hex;
      const [r, g, bl] = [1, 3, 5].map((i) => {
        const v = parseInt(full.slice(i, i + 2), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  }

  it.each([
    ".ledger__name[aria-pressed='true'] .ledger__qualifier",
    ".jump-palette__item[aria-pressed='true'] .jump-palette__item-note",
  ])('%s は、青い地の上でコントラスト比 4.5 以上', (selector) => {
    const accent = decl(ruleBody(':root'), '--c-accent')!;
    expect(contrast(rootColor(decl(ruleBody(selector), 'color')), accent)).toBeGreaterThanOrEqual(4.5);
  });
});
