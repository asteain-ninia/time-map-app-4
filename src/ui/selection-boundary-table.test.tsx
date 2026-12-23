import { describe, expect, it } from 'vitest';
import { asVertexId } from '../domain/ids';
import { buildBoundaryTable, link, type Links } from './selection-boundary-table';

const ids=(...names:string[])=>new Set(names.map(asVertexId));
function graph(...edges:([string,string])[]):Links{
  const links:Links=new Map();
  for(const [a,b] of edges)link(links,asVertexId(a),asVertexId(b));
  return links;
}
describe('B465 錨の境の1対1の証明',()=>{
  it('境の中でだけ使われた中間番号を通り、前後の一組を互いに逆引きする',()=>{
    const table=buildBoundaryTable(ids('a','keep'),ids('c','keep'),graph(['a','b'],['b','c']));
    expect(table.forward).toEqual(new Map([[asVertexId('a'),asVertexId('c')]]));
    expect(table.backward).toEqual(new Map([[asVertexId('c'),asVertexId('a')]]));
    expect(table.uncertain.size).toBe(0);
  });
  it.each([
    [ids('a','b'),ids('c')],
    [ids('a'),ids('b','c')],
  ])('鎖でつながっても同じ断面に別の角があれば一対一ではない', (old,next)=>{
    const table=buildBoundaryTable(old,next,graph(['a','b'],['b','c']));
    expect(table.forward.size).toBe(0);
    expect(table.backward.size).toBe(0);
    expect(table.uncertain).toEqual(new Set([...old,...next]));
  });
  it.each([
    graph(['a','b'],['b','c'],['a','x']),
    graph(['a','b'],['b','c'],['x','c']),
    graph(['a','b'],['b','c'],['c','a']),
    graph(['c','b'],['b','a']),
  ])('前後が1つずつでも分岐・合流・循環・逆向きだけなら証明しない',(links)=>{
    const table=buildBoundaryTable(ids('a'),ids('c'),links);
    expect(table.forward.size).toBe(0);
    expect(table.backward.size).toBe(0);
    expect(table.uncertain).toEqual(ids('a','c'));
  });
  it('同じ番号を引く別の地物だけの吸着は持ち主の既存の角を横取りしない',()=>{
    const table=buildBoundaryTable(ids('a'),ids('a'),graph(['foreign','a']));
    expect(table.forward.size).toBe(0);
    expect(table.uncertain.size).toBe(0);
  });
});
