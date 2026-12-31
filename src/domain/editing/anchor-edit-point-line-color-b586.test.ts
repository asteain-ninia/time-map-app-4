// 保存形式では歴史の錨によって地物の種類が異なる記録も読める。色を写しても、写し先にはその種類の色だけを持たせる。
import { describe, expect, it } from 'vitest';

import { createColorInfo, pointLineColorOf } from '../attributes';
import { createEditProposal } from '../consistency/index';
import { fid, history, leafTile } from '../deletion/fixtures';
import { withColor } from '../feature';
import { lineFeature, pointFeature, richValidProject } from '../persistence/fixtures';
import { parseManifest, PARSE_OUTCOME, serialize } from '../persistence/index';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { applyAnchorEdit } from './apply-anchor-edit';
import { ANCHOR_EDIT_SOURCE } from './anchor-edit';

const CAL=getCalendar('gregorian'), id='changed-kind';
const areaColor=createColorInfo(true,'#112233','#445566','#778899',0.4,0.8);
const pointColor=pointLineColorOf(createColorInfo(false,'#123456','#abcdef','#000000',0.3,0.7));
const tile=leafTile(id,0,0,10,10);
const area={feature:withColor(tile.feature,areaColor),vertices:tile.vertices};

function made(kind:'point'|'line'){
  if(kind==='point'){
    const p=pointFeature(id,'点',10,20);
    return {feature:withColor(p.feature,pointColor),vertices:[p.vertex]};
  }
  const l=lineFeature(id,'線');
  return {feature:withColor(l.feature,pointColor),vertices:l.vertices};
}
describe('B586: 隣の歴史の錨から色を写す',()=>{
  it.each(['point','line'] as const)('%s: 面の色を写しても面だけの欄は持たない。面へ写すときは面の欄を維持する',kind=>{
    const other=made(kind);
    for(const [source,target] of [[area,other],[other,area]] as const){
      const h=history(id,[{year:1000,features:[source.feature],vertices:source.vertices},{year:1200,features:[target.feature],vertices:target.vertices}]);
      const root={...richValidProject(),histories:[h]};
      expect(parseManifest(serialize(root)).outcome).toBe(PARSE_OUTCOME.Ok);
      const result=applyAnchorEdit(root,createEditProposal(fid(id),timePointYear(1200),{
        anchorId:h.series.entries[1]!.anchor.id,choices:{color:ANCHOR_EDIT_SOURCE.Older},mintTime:0,
      }),CAL);
      const entries=result.histories[0]!.series.entries;
      expect(entries[0]).toEqual(h.series.entries[0]);
      const copied=entries[1]!.anchor.snapshot.features[0]!;
      expect(copied.kind).toBe(target.feature.kind);
      expect(copied.color).toEqual(target===area
        ? {...pointColor,autoColorEnabled:areaColor.autoColorEnabled,borderColor:areaColor.borderColor}
        : pointLineColorOf(areaColor));
      expect(parseManifest(serialize(result)).outcome).toBe(PARSE_OUTCOME.Ok);
    }
  });
  it.each(['point','line'] as const)('%s: 共通の4つの値が同じなら、持たない欄の違いだけで色を写さない',kind=>{
    const other=made(kind);
    const same={...other,feature:withColor(other.feature,pointLineColorOf(areaColor))};
    for(const [source,target] of [[area,same],[same,area]] as const){
      const h=history(id,[{year:1000,features:[source.feature],vertices:source.vertices},{year:1200,features:[target.feature],vertices:target.vertices}]);
      const root={...richValidProject(),histories:[h]};
      expect(applyAnchorEdit(root,createEditProposal(fid(id),timePointYear(1200),{
        anchorId:h.series.entries[1]!.anchor.id,choices:{color:ANCHOR_EDIT_SOURCE.Older},mintTime:0,
      }),CAL)).toBe(root);
    }
  });

});
