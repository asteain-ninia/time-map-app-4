// B485: actual affiliation trial + board, no guessed record counts.
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import type { DomainProject } from '../../domain/persistence/serialize';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { parentExisting } from '../../domain/affiliation/decision';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { buildEmptyProject } from '../file-ops/save-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { presentPreviewTrial } from './preview-decision';
import { affiliationRecordPresentation } from './record-preview';
import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';
import { useReparentTool } from './useReparentTool';
import { REPARENT_STRINGS } from './strings';

const calendar=getCalendar('gregorian');
const a=leafTile('a',0,0,10,10,'agg'), b=leafTile('b',20,0,10,10,'agg'), lone=leafTile('lone',40,0,10,10);
const other=leafTile('other',60,0,10,10);
const old:DomainProject={...buildEmptyProject(),histories:[
  history('agg',[{year:1000,features:[aggregate('agg')],vertices:[]}]),
  history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
  history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
  history('lone',[{year:1000,features:[lone.feature],vertices:lone.vertices}]),
  history('other',[{year:1000,features:[other.feature],vertices:other.vertices}]),
]};
const future=leafTile('future',-40,0,10,10,'gone');
const absent={...old,histories:[...old.histories,
  history('gone',[{year:1000,features:[aggregate('gone')],vertices:[]}]),
  history('future',[{year:1300,features:[future.feature],vertices:future.vertices}]),
]};
const cases=[
  {label:'既存の集約',world:old,year:1200,target:fid('lone'),placement:fid('agg'),name:'agg-agg',recorded:false},
  {label:'面の置き場',world:old,year:1200,target:fid('a'),placement:fid('lone'),name:'leaf-lone',recorded:true},
  {label:'元の上位領域そのもの',world:old,year:1200,target:fid('a'),placement:fid('agg'),name:'agg-agg',recorded:false},
  {label:'その年に存在しない集約',world:absent,year:1200,target:fid('lone'),placement:fid('gone'),name:'agg-gone',recorded:false},
];
const recordLines=(): string[]=>Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'),li=>li.textContent??'')
  .filter(line=>/年の記録を(作成|変更)します/.test(line));

describe('B485: 確定の試しから作る名前入力前の置き場の予告',()=>{
  it.each(cases)('$label',async({world,year,target,placement,name,recorded})=>{
    const at=timePointYear(year), live=createLiveAffiliationBinding({getRoot:()=>world});
    const {result}=renderHook(()=>useReparentTool<DomainProject>({
      resolveFeatures:()=>featuresAt(world,at),
      resolveRecordedFeatures:()=>recordedFeaturesAt(world,at),
      resolveStore:()=>verticesAt(world,at),
      resolveReservedIds:()=>collectRawIds(world),anchorTime:()=>at,startProcess:live.startProcess,
      readPreviewRoot:()=>world,onCommitted:()=>{throw new Error('まだ確定しない');},
    }));
    act(()=>result.current.start());
    act(()=>result.current.pick(target));
    render(<ReparentOptionsDialog
      at={at}
      features={featuresAt(world,at)} recordedFeatures={recordedFeaturesAt(world,at)}
      plan={result.current.plan} initialChoice={REPARENT_CHOICE.Create} initialParentId={null}
      eligibility={()=>null} message={null} committing={false}
      recordPreview={(decision,options)=>{
        return presentPreviewTrial(result.current.previewTrialWith(decision,options),
          trial=>affiliationRecordPresentation(world,trial,calendar));
      }}
      onConfirm={()=>{throw new Error('まだ確定しない');}} onCancel={()=>{}}
    />);
    fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    fireEvent.click(screen.getByTestId(`reparent-create-terminal-pick-item-${placement}`));
    await waitFor(()=>expect(recordLines().join('\n')).toContain('新しい上位領域'));
    const before=recordLines().filter(line=>line.includes(`${year}年`)).join('\n');
    // 集約地物の置き場は、下位領域が増えても記録が変わらないので予告に出ない。1 枚の面の置き場は集約地物に変わる。
    expect(before.split(`「${name}」`).length-1).toBe(recorded?1:0);
    expect(before).toContain('新しい上位領域');
    expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent('__B466_PREVIEW_');
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'),{target:{value:'南部州'}});
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    expect(recordLines().join('\n')).toContain('「南部州」');
    expect(recordLines().join('\n').includes(`「${name}」`)).toBe(recorded);
    expect(recordLines().join('\n')).not.toContain('新しい上位領域');
    fireEvent.click(screen.getByTestId('reparent-create-terminal-top'));
    await waitFor(()=>expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent(REPARENT_STRINGS.previewRecordsChecking));
    expect(recordLines().join('\n')).not.toContain(`「${name}」`);
  });
});

describe('B663: 重なりの解決で止まる確定の予告',()=>{
  it('試しの確定が重なりで止まるときは、確認できなかったとは表示せず、重なりの解決へ進むことを表示する',async()=>{
    // p（1 枚の面）と、その中の y はもとから重なっている。x を p の下へ移すと、p の直轄領と y の重なりで止まる。
    const p=leafTile('p',0,0,40,40), x=leafTile('x',-10,0,10,30), y=leafTile('y',20,0,20,40);
    const world:DomainProject={...buildEmptyProject(),histories:[
      history('p',[{year:1000,features:[p.feature],vertices:p.vertices}]),
      history('x',[{year:1000,features:[x.feature],vertices:x.vertices}]),
      history('y',[{year:1000,features:[y.feature],vertices:y.vertices}]),
    ]};
    const at=timePointYear(1150), live=createLiveAffiliationBinding({getRoot:()=>world});
    const {result}=renderHook(()=>useReparentTool<DomainProject>({
      resolveFeatures:()=>featuresAt(world,at),
      resolveRecordedFeatures:()=>recordedFeaturesAt(world,at),
      resolveStore:()=>verticesAt(world,at),
      resolveReservedIds:()=>collectRawIds(world),anchorTime:()=>at,startProcess:live.startProcess,
      readPreviewRoot:()=>world,onCommitted:()=>{throw new Error('まだ確定しない');},
    }));
    act(()=>result.current.start());
    act(()=>result.current.pick(fid('x')));
    render(<ReparentOptionsDialog
      at={at}
      features={featuresAt(world,at)} recordedFeatures={recordedFeaturesAt(world,at)}
      plan={result.current.plan} initialChoice={REPARENT_CHOICE.Existing} initialParentId={fid('p')}
      eligibility={()=>null} message={null} committing={false}
      recordPreview={(decision,options)=>presentPreviewTrial(result.current.previewTrialWith(decision,options),
        trial=>affiliationRecordPresentation(world,trial,calendar))}
      onConfirm={()=>{throw new Error('まだ確定しない');}} onCancel={()=>{}}
    />);
    const preview=screen.getByTestId('reparent-preview');
    await waitFor(()=>expect(preview).toHaveTextContent(REPARENT_STRINGS.previewRecordsNeedOverlapResolution));
    expect(preview).not.toHaveTextContent(REPARENT_STRINGS.previewRecordsUnavailable);
    expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled();
  });
});

describe('同じ粒度・年月日の別 TimePoint で所属変更の試しを失わない', () => {
  function setup(freshEachRead: boolean) {
    let at: TimePoint = timePointYear(1200);
    const live = createLiveAffiliationBinding({ getRoot: () => old });
    const startProcess = vi.fn(live.startProcess);
    const onCommitted = vi.fn();
    const { result } = renderHook(() => useReparentTool<DomainProject>({
      resolveFeatures: () => featuresAt(old, at),
      resolveRecordedFeatures: () => recordedFeaturesAt(old, at),
      resolveStore: () => verticesAt(old, at),
      resolveReservedIds: () => collectRawIds(old),
      anchorTime: () => freshEachRead ? { ...at } : at,
      startProcess,
      readPreviewRoot: () => old,
      onCommitted,
    }));
    act(() => { result.current.start(); result.current.pick(fid('lone')); });
    return { result, startProcess, onCommitted, setTime: (time: TimePoint) => { at = time; } };
  }
  const decision = parentExisting(fid('agg'));

  it('同じ粒度・年月日を毎回作る入口でも実際の試しを取得して確定できる', () => {
    const h = setup(true);
    const trial = h.result.current.previewTrialWith(decision);
    expect(trial).not.toBeNull();
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    act(() => { expect(h.result.current.confirmWith(decision)).toBe(true); });
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
    expect(h.onCommitted.mock.calls[0]?.[0]).toBe(trial && 'result' in trial ? trial.result : undefined);
    if (trial !== null && 'result' in trial) {
      expect(featuresAt(trial.result.state, timePointYear(1200)).find(f => f.id === fid('lone'))?.parentId).toBe(fid('agg'));
    }
  });

  it('同じ粒度・年月日の別値へ置き換えた後でも同じ試しだけを確定する', () => {
    const h = setup(false);
    const trial = h.result.current.previewTrialWith(decision);
    expect(trial).not.toBeNull();
    h.setTime(timePointYear(1200));
    act(() => { expect(h.result.current.confirmWith(decision)).toBe(true); });
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    expect(h.onCommitted).toHaveBeenCalledTimes(1);
  });

  it.each([timePointYear(1201), timePointYearMonthDay(1200, 1, 1)])('年または粒度が変われば以前の試しを確定しない (%j)', (next) => {
    const h = setup(false);
    expect(h.result.current.previewTrialWith(decision)).not.toBeNull();
    h.setTime(next);
    act(() => { expect(h.result.current.confirmWith(decision)).toBe(false); });
    expect(h.onCommitted).not.toHaveBeenCalled();
    expect(h.startProcess).toHaveBeenCalledTimes(1);
  });
});
