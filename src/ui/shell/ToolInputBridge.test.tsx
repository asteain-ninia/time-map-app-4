// B453: 道具を通さず、共通の受け口とカメラの口をつなぐ。
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MapCameraInput } from '../map/index';
import { ToolInputBridge, useToolCameraPassthrough } from './ToolInputBridge';

function camera() {
  return {
    wheel: vi.fn<MapCameraInput['wheel']>(),
    pointerDown: vi.fn<MapCameraInput['pointerDown']>(),
    pointerMove: vi.fn<MapCameraInput['pointerMove']>(),
    pointerUp: vi.fn<MapCameraInput['pointerUp']>(),
    pointerCancel: vi.fn<MapCameraInput['pointerCancel']>(),
  };
}

function Bridge({ input, locked, down, move, leave }: {
  input: MapCameraInput;
  locked?: boolean | undefined;
  down: (e: {clientX:number;clientY:number;button?:number;ctrlKey?:boolean}) => void;
  move?: ((e: {clientX:number;clientY:number;ctrlKey?:boolean}) => void) | undefined;
  leave?: (()=>void) | undefined;
}): JSX.Element {
  const ports=useToolCameraPassthrough(input);
  return <ToolInputBridge className="probe-bridge" testId="probe"
    {...(locked===undefined?{}:{locked})} onMapPointerDown={down}
    {...(move===undefined?{}:{onMapPointerMove:move})}
    {...(leave===undefined?{}:{onMapPointerLeave:leave})} {...ports}/>;
}

// jsdom は PointerEvent を MouseEvent で代用する。pointerId は実際の DOM event に載せる。
function pointer(type: string, init: MouseEventInit, id: number): PointerEvent {
  const e=new PointerEvent(type,{bubbles:true,cancelable:true,...init});
  Object.defineProperty(e,'pointerId',{value:id});
  return e;
}
describe('B453: ToolInputBridge と useToolCameraPassthrough',()=>{
  it('左はカメラに押し込まず、両方の口に座標と押されたボタンの区別を正しく渡す',()=>{
    const input=camera(),down=vi.fn(),move=vi.fn(),leave=vi.fn();
    render(<Bridge input={input} down={down} move={move} leave={leave} locked={false}/>);
    const el=screen.getByTestId('probe');
    expect(el).toHaveClass('probe-bridge');
    expect(el).toHaveAttribute('data-locked','false');
    fireEvent(el,pointer('pointerdown',{button:0,clientX:0,clientY:-4,ctrlKey:true},9));
    expect(down).toHaveBeenCalledOnce();
    expect(down).toHaveBeenLastCalledWith({clientX:0,clientY:-4,button:0,ctrlKey:true});
    expect(input.pointerDown).not.toHaveBeenCalled();
    // 中・右ボタンの種別はツール側でも判別可能。座標と capture の対象をカメラに渡す。
    const capture=vi.fn();
    input.pointerDown.mockImplementation(e=>capture(e.currentTarget,e.pointerId));
    for(const button of [1,2]){
      const e=pointer('pointerdown',{button,clientX:17,clientY:24},7);
      fireEvent(el,e);
      expect(input.pointerDown).toHaveBeenLastCalledWith(e,17,24);
      expect(capture).toHaveBeenLastCalledWith(el,7);
      expect(down).toHaveBeenLastCalledWith({button,clientX:17,clientY:24,ctrlKey:false});
    }
    const moving=pointer('pointermove',{buttons:4,clientX:-8,clientY:12,ctrlKey:true},7);
    fireEvent(el,moving);
    expect(input.pointerMove).toHaveBeenCalledWith(moving,-8,12);
    expect(move).toHaveBeenCalledWith({clientX:-8,clientY:12,ctrlKey:true});
    const up=pointer('pointerup',{button:1,clientX:-8,clientY:12},7);
    fireEvent(el,up);
    expect(input.pointerUp).toHaveBeenCalledWith(up,-8,12);
    fireEvent(el,pointer('pointercancel',{},7));
    expect(input.pointerCancel).toHaveBeenCalledWith(7);
    fireEvent.pointerLeave(el);
    expect(leave).toHaveBeenCalledOnce();
  });
  it('車輪は preventDefault して単位・符号をそのまま渡し、再描画で重複登録せず後片付けする',()=>{
    const first=camera(),second=camera(),down=vi.fn();
    const h=render(<Bridge input={first} down={down}/>);
    const el=screen.getByTestId('probe');
    expect(el).not.toHaveAttribute('data-locked');
    const wheel=(deltaY:number,deltaMode:number)=>{
      const e=new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:0,clientY:9,deltaY,deltaMode});
      fireEvent(el,e);
      expect(e.defaultPrevented).toBe(true);
    };
    wheel(-1,1);
    expect(first.wheel).toHaveBeenCalledWith(0,9,-1,1);
    h.rerender(<Bridge input={second} down={down} locked/>);
    expect(el).toHaveAttribute('data-locked','true');
    wheel(0,0);
    wheel(2,2);
    expect(first.wheel).toHaveBeenCalledOnce();
    expect(second.wheel.mock.calls).toEqual([[0,9,0,0],[0,9,2,2]]);
    const e=pointer('pointerdown',{button:1},3);
    fireEvent(el,e);
    expect(first.pointerDown).not.toHaveBeenCalled();
    expect(second.pointerDown).toHaveBeenCalledOnce();
    h.unmount();
    const detached=new WheelEvent('wheel',{cancelable:true,deltaY:4});
    el.dispatchEvent(detached);
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel']){
      el.dispatchEvent(pointer(type,{button:1},3));
    }
    expect(second.pointerMove).not.toHaveBeenCalled();
    expect(second.pointerUp).not.toHaveBeenCalled();
    expect(second.pointerCancel).not.toHaveBeenCalled();
    expect(detached.defaultPrevented).toBe(false);
    expect(second.wheel).toHaveBeenCalledTimes(2);
    expect(second.pointerDown).toHaveBeenCalledOnce();
  });
});
