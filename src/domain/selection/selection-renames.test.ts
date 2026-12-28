import { describe, expect, it } from 'vitest';
import { asVertexId } from '../ids';
import { timePointYear, timePointYearMonthDay } from '../time/time-point';
import { createVertexStore } from '../vertex';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory, squareLeaf } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/serialize';
import { pruneSelectionRenames } from './selection-renames';

const owner=squareLeaf('A','A',0,0);
const from=owner.vertices[0]!.id, to=asVertexId('detached');
const at=timePointYear(1000);
const rename={ownerFeatureId:owner.feature.id,at,from,to};
const snap={at,from:to,to:from};
const base:DomainProject={
  settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,
  histories:[singleAnchorHistory('A',[owner.feature],createVertexStore(owner.vertices))],
  selectionRenames:[rename],snapMarks:[snap],
  uiSettings: DEFAULT_UI_SETTINGS,
};
describe('B465: 選択用の書き置きの保守的な後始末',()=>{
  it('同じ年に打ち消した枝を切っても形・吸着の書き置きは同じ',()=>{
    const next=pruneSelectionRenames(base);
    expect(next.selectionRenames).toEqual([]);
    expect(next.histories).toBe(base.histories);
    expect(next.snapMarks).toBe(base.snapMarks);
    expect(pruneSelectionRenames(next)).toBe(next);
  });
  it('別の年の後追いのための記録や、先の年に付け替えた枝は残す',()=>{
    for(const root of [
      {...base,snapMarks:[{...snap,at:timePointYear(1200)}]},
      {...base,snapMarks:[snap,{at:timePointYear(1300),from:to,to:asVertexId('elsewhere')}]},
      {...base,snapMarks:[]},
    ]){
      expect(pruneSelectionRenames(root).selectionRenames).toContainEqual(rename);
    }
  });
  it('どの年かの体・引用が残る場合は、他の持ち主の錨であっても残す',()=>{
    const other=squareLeaf('B','B',30,0);
    const root={...base,histories:[...base.histories,
      singleAnchorHistory('B',[other.feature],createVertexStore([...other.vertices,{...owner.vertices[0]!,id:to}]))]};
    expect(pruneSelectionRenames(root)).toBe(root);
  });
  it('重複の暦上同日だけまとめる。異なる日を同じにはしない',()=>{
    const same={...rename,at:timePointYearMonthDay(1000,1,1)};
    const later={...rename,at:timePointYearMonthDay(1000,1,2)};
    const root={...base,selectionRenames:[rename,same,later],snapMarks:[]};
    expect(pruneSelectionRenames(root).selectionRenames).toEqual([rename,later]);
  });
});
