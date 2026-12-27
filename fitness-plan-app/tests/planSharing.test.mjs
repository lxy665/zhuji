import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const date = new URL('../src/lib/date.ts', import.meta.url).href;
function compiled(file, imports) {
  let source = readFileSync(new URL('../src/lib/' + file + '.ts', import.meta.url), 'utf8');
  for (const [key, url] of Object.entries(imports)) source = source.replace("'" + key + "'", JSON.stringify(url));
  const js = ts.transpileModule(source, { compilerOptions: { module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022 } }).outputText;
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
}
const planning = compiled('planning', { './date': date });
const { copiedCalendarEvents, makeCalendarShare, projectShare, readCalendarShare, shareLink, shareToken } =
  await import(compiled('planSharing', { './date':date, './planning':planning }));
const id = 'b92aa4f7-e9ab-4505-87a7-de3693efe530';
const event = (date, startTime = '19:00', suffix = date) => ({
  id:suffix, date, status:'done', actuals:{movement:{sets:1}}, startedAt:'private-start',
  workout:{id:'old',name:'训练 ' + suffix,startTime,durationMin:35,
    items:[{id:'movement',action:'快走',mode:'reps',sets:3,reps:8,targetSec:40,restSec:60,weightKg:12.5,note:'私人备注'}]},
});

test('calendar file keeps inclusive range, offsets and planned values without source identifiers or actuals', () => {
  const source = [event('2027-01-01'), event('2027-01-02'), event('2027-01-04'), event('2027-01-05')];
  const plan = makeCalendarShare(source, '2027-01-02', '2027-01-04', id);
  assert.deepEqual(plan.sessions.map(session => session.offset), [0,2]);
  assert.equal(plan.sessions[0].items[0].weightKg,12.5);
  const encoded = JSON.stringify(plan);
  assert.doesNotMatch(encoded,/私人备注|actuals|private-start|movement/);
  assert.deepEqual(readCalendarShare(encoded),plan);
  assert.throws(()=>makeCalendarShare([], '2027-01-02','2027-01-04',id),/没有训练/);
  assert.throws(()=>readCalendarShare('{"events":[]}'),/缺少/);
});

test('calendar conflict preview can move one slot, leaving existing records untouched', () => {
  const source = [event('2027-01-02'), event('2027-01-04')];
  const plan = makeCalendarShare(source, '2027-01-02', '2027-01-04', id);
  const current = [event('2027-02-04','19:15','已有训练')];
  const blocked = projectShare(plan,{start:'2027-02-02'},current,[]);
  assert.match(blocked.conflicts[0],/已有训练.*时间重叠/);
  const clear = projectShare(plan,{start:'2027-02-02',overrides:{1:{date:'2027-02-05'}}},current,[]);
  assert.equal(clear.conflicts.length,0);
  let key = 0;
  const copied = copiedCalendarEvents(clear.slots,()=>String(++key));
  assert.deepEqual(copied.map(event=>[event.date,event.status]),[['2027-02-02','pending'],['2027-02-05','pending']]);
  assert.equal(new Set(copied.flatMap(event=>[event.id,event.workout.id,...event.workout.items.map(i=>i.id)])).size,6);
  assert.equal(current[0].status,'done');
});

test('share code parser accepts the branded link and raw code', () => {
  const key = 'A'.repeat(43);
  assert.equal(shareToken(shareLink(key)),key);
  assert.equal(shareToken(key),key);
  assert.equal(shareToken('https://example.com/share-plan?token='+key),undefined);
});
