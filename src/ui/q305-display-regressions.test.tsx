import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createCommandResult } from '../domain/command/result';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, withAttributes } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { richValidProject } from '../domain/persistence/fixtures';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as year } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { CommandRegistry } from './shell/commands';
import { representativePoints } from './discovery/ledger-source';
import { LEDGER_STRINGS } from './discovery/strings';
import { JumpPalette } from './discovery/JumpPalette';
import { type DomainRoot } from './consistency-context';
import { ANCHOR_DIFF_STRINGS } from './property/messages';
import { Sidebar } from './shell/Sidebar';
import { buildSidebarContent } from './shell/SidebarContent';
import { createSessionStore, TIME_CHANGE_SOURCE } from './state/store';

const cal = getCalendar('gregorian');
const name = (id: string, label: string) => withAttributes(aggregate(id), createBasicAttributes(label, 0, 1));
function historicalWorld() {
  const p = leafTile('P', 0, 10, 3, 3, 'A');
  const q = leafTile('P', 0, 10, 3, 3, 'B');
  return { ...richValidProject(), histories: [
    history('A', [{ year: 1000, end: 1500, features: [name('A','旧国A')], vertices: [] }]),
    history('B', [
      { year: 1500, features: [name('B','国B')], vertices: [] },
      { year: 1800, features: [name('B','新国B')], vertices: [] },
    ]),
    history('P', [
      { year: 1000, features: [p.feature], vertices: p.vertices },
      { year: 1500, features: [q.feature], vertices: q.vertices },
    ]),
  ] };
}

function showSidebar(root: DomainRoot, currentYear: number) {
  const store = createSessionStore<DomainRoot>({initialDomain: root, initial:{currentTime:year(currentYear)}});
  const getRoot = () => store.getState().domain;
  const getTime = () => store.getState().currentTime;
  render(<Sidebar {...buildSidebarContent({store, getRoot, getTime, calendar:cal, editDispatch: { dispatchEdit: () => {} }})}/>);
  return {store,getRoot,getTime};
}
const row = () => screen.getByTestId('anchor-row-anchor-P-1');

describe('B1295 錨の差分に出す親の名前は、その錨の年のもの', () => {
  it('旧国が終了し新しい国も改名した後で、現在ではなく前後の錨の国名を出す', () => {
    const {store} = showSidebar(historicalWorld(),1900);
    act(() => store.getState().setActiveFeature(fid('P')));
    expect(row()).toHaveTextContent(ANCHOR_DIFF_STRINGS.parent('旧国A','国B'));
    act(() => store.getState().setCurrentTime(year(1600),TIME_CHANGE_SOURCE.NumericJump));
    expect(row()).toHaveTextContent(ANCHOR_DIFF_STRINGS.parent('旧国A','国B'));
  });

  it('開いたまま、親だけの改名でも同じ子の錨の文を更新する', () => {
    const original = historicalWorld();
    const {store} = showSidebar(original,1600);
    act(() => store.getState().setActiveFeature(fid('P')));
    const previousChild = original.histories[2]!.series;
    const changed = history('B', [
      { year: 1500, features: [name('B','改名B')], vertices: [] },
      { year: 1800, features: [name('B','新国B')], vertices: [] },
    ]);
    const next = {...original, histories:[original.histories[0]!, changed, original.histories[2]!]};
    act(() => store.getState().applyCommandResult(next, createCommandResult({survived:[fid('B'),fid('P')]})));
    expect(store.getState().domain.histories[2]!.series).toBe(previousChild);
    expect(row()).toHaveTextContent(ANCHOR_DIFF_STRINGS.parent('旧国A','改名B'));
  });
});

const color = pointLineColorOf(createColorInfo(true, '#102030', '#405060','#708090'));
const a = createVertex(asVertexId('a'), {lon: 179, lat:2});
const b = createVertex(asVertexId('b'), {lon:-179,lat:4});
const line = createLineFeature(fid('L'),createBasicAttributes('同名',0,1),color,[a.id,b.id]);
const leafRaw = leafTile('P',179,10,2,4);
const leaf = {...leafRaw, vertices:leafRaw.vertices.map(v=>createVertex(v.id,{lon:v.coordinate.lon>180?v.coordinate.lon-360:v.coordinate.lon,lat:v.coordinate.lat}))};
const agg = aggregate('N');
const east = leafTile('E',178,20,1,1,'N');
const west = leafTile('W',-179,20,1,1,'N');
const ordinary = leafTile('O',-12,10,6,4);
describe('B1296 日付変更線をまたぐ代表点', () => {
  it('線、末端面、集約面を 180 度付近で表し、通常の面は従前の平均を保つ', () => {
    const fs = [line,leaf.feature,agg,east.feature,west.feature,ordinary.feature];
    const vs = createVertexStore([a,b,...leaf.vertices,...east.vertices,...west.vertices,...ordinary.vertices]);
    const points = representativePoints(fs,vs,new Set([line.id,leaf.feature.id,agg.id,ordinary.feature.id]));
    expect(Math.abs(points.get(line.id)!.lon)).toBeCloseTo(180,1);
    expect(points.get(line.id)!.lat).toBe(3);
    expect(Math.abs(points.get(leaf.feature.id)!.lon)).toBeCloseTo(180,1);
    expect(points.get(leaf.feature.id)!.lat).toBe(12);
    expect(Math.abs(points.get(agg.id)!.lon)).toBeCloseTo(180,1);
    expect(points.get(agg.id)!.lat).toBe(20.5);
    expect(points.get(ordinary.feature.id)).toEqual({lon:-9,lat:12});
  });

  it('集約の子の並びや保存された周回数に依らない', () => {
    const v = createVertexStore([a,createVertex(b.id,{lon:181,lat:4}),...east.vertices,...west.vertices]);
    const got = representativePoints([west.feature,agg,east.feature,line],v,new Set([agg.id,line.id]));
    expect(Math.abs(got.get(agg.id)!.lon)).toBeCloseTo(180,1);
    expect(Math.abs(got.get(line.id)!.lon)).toBeCloseTo(180,1);
  });

  it('日付変更線を越えない長い線は中央経度を保ち、順序を逆にしても近い点の周回数を揃える', () => {
    const points = [-170,0,170].map((lon,i) => createVertex(asVertexId(`long-${i}`),{lon,lat:4}));
    const long = createLineFeature(fid('long'), createBasicAttributes('',0,1),color,points.map(v=>v.id));
    expect(representativePoints([long],createVertexStore(points),new Set([long.id])).get(long.id)).toEqual({lon:0,lat:4});
    const rev=createLineFeature(fid('rev'),createBasicAttributes('',0,1),color,[b.id,a.id]);
    const got=representativePoints([rev],createVertexStore([a,b]),new Set([rev.id])).get(rev.id);
    expect(Math.abs(got!.lon)).toBeCloseTo(180,1);
  });

  it('現在時刻一覧と Ctrl+P の同名候補に反映する', () => {
    const second = createLineFeature(fid('L2'),createBasicAttributes('同名',0,1),color,[asVertexId('c'),asVertexId('d')]);
    const cv = createVertex(asVertexId('c'),{lon:60,lat:2});
    const dv = createVertex(asVertexId('d'),{lon:62,lat:4});
    const root = {...richValidProject(),histories:[
      history('L',[{year:1000,features:[line],vertices:[a,b]}]),
      history('L2',[{year:1000,features:[second],vertices:[cv,dv]}]),
    ]};
    const {store,getRoot,getTime} = showSidebar(root,1000);
    const ledger = screen.getByTestId('ledger-scroller');
    expect(within(ledger).getByTestId('feature-list-item-L')).toHaveTextContent('180.0°');
    expect(within(ledger).getByTestId('feature-list-item-L2')).toHaveTextContent('61.0°');
    render(<JumpPalette store={store} registry={new CommandRegistry()} open onClose={() => {}} getRoot={getRoot} getTime={getTime}/>);
    fireEvent.change(screen.getByTestId('jump-palette-input'),{target:{value:'同名'}});
    expect(within(screen.getByTestId('jump-palette')).getByText(/180\.0°/)).toBeInTheDocument();
  });
});

describe('B1298 一覧の読み上げ名',()=>{
  it('現在時刻と通史の一覧の名前を絞り込み欄から区別する', () => {
    showSidebar(historicalWorld(),1600);
    const filter = screen.getByTestId('unified-list-filter');
    expect(filter).toHaveAccessibleName(LEDGER_STRINGS.filterAria);
    const tree = screen.getByRole('tree');
    expect(tree).toHaveAccessibleName('地物一覧');
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByRole('tree')).toHaveAccessibleName('地物一覧');
    expect(filter).toHaveAccessibleName(LEDGER_STRINGS.filterAria);
  });
});
