// 自動配色は点と線に許可を記録せず、直接の書き込み処理からも配色しない。
import { describe, expect, it } from 'vitest';
import { createColorInfo } from '../attributes';
import { carriedAttributesOf, changedCarriedAttributes, CARRIED_ATTRIBUTE } from './carry-forward';
import { withColorValues } from '../feature';
import { richValidProject } from '../persistence/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { colorWriteSpans, rewriteFeatureColorAtTime, rewriteFeatureColorsAtTime } from './recolor-at-time';

const CAL=getCalendar('gregorian');
const YEAR=timePointYear(0);
const color=createColorInfo(true,'#090807','#060504','#030201');
const project=richValidProject();

describe('B586: 点と線に自動配色を書かない',()=>{
  it.each(['point','line'] as const)('%s: 直接の配色案でも記録が変わらず、書く区間にも数えない',kind=>{
    const own=project.histories.find(h=>h.series.entries[0]?.anchor.snapshot.features.some(f=>f.kind===kind));
    if(!own)throw new Error('材料の地物がない');
    const ids=new Set([own.featureId]);
    expect.soft(rewriteFeatureColorAtTime(project.histories,own.featureId,color,YEAR,CAL,ids)).toBe(project.histories);
    expect.soft(colorWriteSpans(project.histories,ids,YEAR,CAL,ids).size).toBe(0);
  });
  it.each(['point','line'] as const)('%s: 手動色を履歴へ引き継ぐ値にも許可が入らない',kind=>{
    const f=project.histories.flatMap(h=>h.series.entries.flatMap(e=>e.anchor.snapshot.features))
      .find(f=>f.kind===kind);
    if(!f)throw new Error('材料に地物がない');
    const before=carriedAttributesOf(f);
    expect('autoColorEnabled' in before).toBe(false);
    const changed=withColorValues(f,{...f.color,autoColorEnabled:true,fillColor:'#010203',selectedColor:'#030201'});
    expect('autoColorEnabled' in changed.color).toBe(false);
    expect(changedCarriedAttributes(before,carriedAttributesOf(changed))).toEqual([
      CARRIED_ATTRIBUTE.FillColor,CARRIED_ATTRIBUTE.SelectedColor,
    ]);
  });
  it('同時に面を書き換えるときも点と線は元の記録のまま',()=>{
    const ids=project.histories.filter(h=>h.series.entries[0]?.anchor.snapshot.features.some(f=>f.kind==='point'||f.kind==='line'));
    const area=project.histories.find(h=>h.series.entries[0]?.anchor.snapshot.features.some(f=>f.kind==='leaf'))!;
    const only=rewriteFeatureColorAtTime(project.histories,area.featureId,color,YEAR,CAL);
    expect(only).not.toBe(project.histories);
    const batch=rewriteFeatureColorsAtTime(project.histories,[...ids,area].map(h=>({featureId:h.featureId,color})),YEAR,CAL);
    expect(batch).toEqual(only);
    for(const own of ids)expect(batch.find(h=>h.featureId===own.featureId)).toBe(own);
  });
});
