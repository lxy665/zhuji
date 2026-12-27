import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function moduleUrl(file, imports) {
  let source = readFileSync(new URL('../src/lib/' + file + '.ts', import.meta.url), 'utf8');
  for (const [from, to] of Object.entries(imports)) source = source.replace("'" + from + "'", JSON.stringify(to));
  const js = ts.transpileModule(source, { compilerOptions: { module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022 } }).outputText;
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
}
const date = new URL('../src/lib/date.ts', import.meta.url).href;
const planning = moduleUrl('planning', { './date': date });
const comparison = moduleUrl('planComparison', { './date': date, './planning': planning });
const { comparePlans, verifyComparedSlots } = await import(comparison);
const { buildLocalReplan, applyLocalReplan, compareLocalRevision, trainingEvidence, unstarted } = await import(
  moduleUrl('replanning', { './date': date, './planning': planning, './planComparison': comparison }),
);
const availability={weekdays:[1,2,3,4,5,6,7],start_time:'19:00',end_time:'21:00',sessions_per_week:7,
  minutes_per_session:40,minutes_per_week:280,level:'beginner',equipment:'',restrictions:''};
const task=(id,group='legs')=>({id,phase:'基础',group,equipment:[],priority:'medium',required:true,prerequisites:[],criteria:'',
  workout:{id,name:id,startTime:'19:00',durationMin:30,items:[{id:'p',action:group==='legs'?'深蹲':'划船',sets:3}]}});
const event=(work,day,status='pending',details={})=>({id:work.id,date:day,workout:work.workout,status,createdAt:'2027-01-01T12:00:00Z',...details});
const fixture=()=>{
  const tasks=[task('actual-a'),task('actual-b','pull'),task('partial'),task('missed'),task('future'),task('started'),task('far')];
  const events=[event(tasks[0],'2027-01-01','done',{actuals:{p:{sets:3}}}),
    event(tasks[1],'2027-01-01','done',{actuals:{p:{sets:2}}}),
    event(tasks[2],'2027-01-03','partial',{actuals:{p:{sets:1}}}),
    event(tasks[3],'2027-01-02','skipped'),
    event(tasks[4],'2027-01-06'),event(tasks[5],'2027-01-10','pending',{startedAt:'2027-01-03T12:00:00Z'}),
    event(tasks[6],'2027-01-21')];
  return { data:{events,planning:[{id:'goal',status:'active',pausedOn:null,messages:[],tasks,eventIds:tasks.map(t=>t.id),
    goal:{title:'本地目标',description:'',status:'active',start_date:'2026-12-28',end_date:'2027-01-31',availability}}]}, today:'2027-01-03' };
};

test('actual days separate same-day sessions, rest and partial activity from check-ins',()=>{
  const {data,today}=fixture();
  const result=trainingEvidence(data.events,data.planning,today);
  assert.equal(result.consecutive,1);
  assert.deepEqual(result.days.map(({date,sets})=>[date,sets]),[['2027-01-01',5],['2027-01-03',1]]);
  assert.equal(result.recent_sets,6);
  data.events[3].status='done';
  assert.equal(trainingEvidence(data.events,data.planning,today).consecutive,3);
});

test('guest preview contains real changes, and accept/undo freeze history and started workouts',()=>{
  const {data,today}=fixture();
  const preview=buildLocalReplan({id:'revision',goal_id:'goal',kind:'fatigue'},data,()=> 'replacement',today);
  assert.equal(preview.status,'pending');
  assert.equal(preview.last,'2027-01-17');
  assert.ok(preview.frozen.some(x=>x.id==='started'));
  const review=applyLocalReplan(data,preview,undefined,today);
  assert.deepEqual(review.events,data.events);
  const accepted=applyLocalReplan(review,preview,'accept',today);
  assert.equal(accepted.events.find(e=>e.id==='future').workout.items[0].sets,2);
  assert.equal(accepted.events.find(e=>e.id==='actual-a').actuals.p.sets,3);
  assert.equal(applyLocalReplan(accepted,preview,'accept',today),accepted);
  const undone=applyLocalReplan(accepted,preview,'undo',today);
  assert.deepEqual(undone.events.slice().sort((a,b)=>a.id.localeCompare(b.id)),data.events.slice().sort((a,b)=>a.id.localeCompare(b.id)));
  assert.deepEqual(undone.localReplans[0].actions.map(e=>e.action),['accept','undo']);
});

test('missed replacement is separate and rejection and a changed calendar leave events untouched',()=>{
  const {data,today}=fixture();
  const preview=buildLocalReplan({id:'revision',goal_id:'goal',kind:'missed',event_id:'missed'},data,()=> 'replacement',today);
  assert.equal(preview.status,'pending');
  assert.ok(preview.changes.find(change=>change.id==='replacement'&&!change.before));
  const review=applyLocalReplan(data,preview,undefined,today);
  const changed={...review,events:review.events.map(event=>event.id==='future'?{...event,startedAt:'2027-01-03T20:00:00Z'}:event)};
  assert.equal(unstarted(changed.events.find(event=>event.id==='future')),false);
  assert.throws(()=>applyLocalReplan(changed,preview,'accept',today),/已有变化/);
  const rejected=applyLocalReplan(review,preview,'reject',today);
  assert.equal(rejected.localReplans[0].status,'rejected');
  assert.deepEqual(rejected.events,data.events);
});

test('rolling preview distinguishes a future goal, the inclusive boundary and an expired deadline', () => {
  const {data} = fixture();
  const input = {id:'revision',goal_id:'goal',kind:'fatigue'};
  assert.equal(buildLocalReplan(input,data,()=> 'replacement','2026-12-13').issue,'before_window');
  assert.match(buildLocalReplan(input,data,()=> 'replacement','2026-12-13').message,/2026年12月14日/);
  assert.notEqual(buildLocalReplan(input,data,()=> 'replacement','2026-12-14').issue,'before_window');
  assert.equal(buildLocalReplan(input,data,()=> 'replacement','2027-01-31').issue,'past_deadline');
});

test('partial, changed availability and changed deadline preserve actual training on accept', () => {
  const {data,today}=fixture();
  const inputs=[
    {kind:'partial',event_id:'partial'},
    {kind:'availability',availability:{...availability,start_time:'20:00',end_time:'21:00'}},
    {kind:'deadline',deadline:'2027-02-01'},
  ];
  for (const fields of inputs) {
    const preview=buildLocalReplan({id:'revision',goal_id:'goal',...fields},data,()=> 'replacement',today);
    if (fields.kind==='partial' && preview.status==='no_change') continue;
    assert.equal(preview.status,'pending',JSON.stringify(preview));
    const accepted=applyLocalReplan(applyLocalReplan(data,preview,undefined,today),preview,'accept',today);
    assert.deepEqual(accepted.events.find(e=>e.id==='partial'),data.events.find(e=>e.id==='partial'));
    if (fields.kind==='availability') assert.equal(accepted.events.find(e=>e.id==='future').workout.startTime,'20:00');
    if (fields.kind==='deadline') assert.equal(accepted.planning[0].goal.end_date,'2027-02-01');
  }
});

test('undoing an older accepted version reverses every later accepted version together', () => {
  const {data,today}=fixture();
  const staged = (state, input) => {
    const view = buildLocalReplan({goal_id:'goal',...input},state,()=> 'replacement',today);
    assert.equal(view.status,'pending',view.message);
    return [view,applyLocalReplan(applyLocalReplan(state,view,undefined,today),view,'accept',today)];
  };
  const [first, afterFirst] = staged(data,{id:'first',kind:'availability',availability:{...availability,start_time:'20:00'}});
  const [second, afterSecond] = staged(afterFirst,{id:'second',kind:'fatigue'});
  const done = applyLocalReplan(afterSecond,first,'undo',today);
  assert.equal(done.events.find(e=>e.id==='future').workout.startTime,'19:00');
  assert.equal(done.events.find(e=>e.id==='future').workout.items[0].sets,3);
  assert.deepEqual(done.localReplans.map(revision=>revision.status),['undone','undone']);
  assert.equal(applyLocalReplan(done,first,'undo',today),done);
  const occupied = {...afterSecond,events:[...afterSecond.events,
    { ...afterSecond.events.find(e=>e.id==='future'), id:'other', workout:{...event(task('other','pull'),'2027-01-06').workout,name:'occupied'} }]};
  assert.throws(()=>applyLocalReplan(occupied,first,'undo',today),/版本 1.*occupied/);
  assert.deepEqual(occupied.localReplans.map(revision=>revision.status),['accepted','accepted']);
  assert.equal(occupied.events.find(e=>e.id==='future').workout.items[0].sets,2);
  const latestOnly=applyLocalReplan(afterSecond,second,'undo',today);
  const oldestAfter=applyLocalReplan(latestOnly,first,'undo',today);
  assert.deepEqual(oldestAfter.localReplans.map(revision=>revision.status),['undone','undone']);
});

test('local fatigue advice uses same-muscle actual volume and spacing without counting check-ins', () => {
  const today = '2027-01-10';
  const before = '2027-01-02';
  const compare = (history, kind = 'fatigue') => {
    const future = task('future');
    future.workout.items[0].sets = 4;
    const sessions = history.map(([day, sets, group], index) => {
      const exercise = task('past-' + index, group);
      return { exercise, entry: event(exercise, day, index === history.length - 1 ? 'partial' : 'done', {
        actuals: { p: { sets } },
      }) };
    });
    const data = { events: [event(future, '2027-01-12'), ...sessions.map(row => row.entry)],
      planning: [{ id:'goal', status:'active', messages:[], tasks:[future, ...sessions.map(row => row.exercise)],
        eventIds:[future.id, ...sessions.map(row => row.exercise.id)], goal:{ title:'训练目标', description:'',
          status:'active', start_date:'2027-01-01', end_date:'2027-01-24', availability } }],
      checkInStreak: 30 };
    return buildLocalReplan({ id:'v', goal_id:'goal', kind, event_id:sessions.at(-1)?.exercise.id }, data, () => 'new', today);
  };
  const baseline = [[before, 6, 'legs']];
  const adjacent = [...baseline, ['2027-01-08', 5, 'legs'], ['2027-01-09', 5, 'legs']];
  const easy = compare([...baseline, ['2027-01-08', 2, 'legs'], ['2027-01-09', 2, 'legs']]);
  assert.equal(easy.changes[0].after.sets, 3);
  const heavy = compare(adjacent);
  assert.equal(heavy.changes[0].after.sets, 2);
  assert.match(heavy.reason, /实做 10 组，前 7 天为 6 组/);
  assert.equal(compare(adjacent, 'partial').changes[0].after.sets, 3);
  assert.equal(compare([...baseline, ['2027-01-07', 5, 'legs'], ['2027-01-09', 5, 'legs']], 'partial').status, 'no_change');
  const sameDay = compare([...baseline, ['2027-01-09', 5, 'legs'], ['2027-01-09', 5, 'legs']], 'partial');
  assert.equal(sameDay.evidence.days.length, 2);
  assert.equal(sameDay.evidence.recent_sets, 10);
  assert.equal(sameDay.status, 'no_change');
  assert.equal(compare(adjacent.slice(1), 'partial').status, 'no_change');
  assert.equal(compare([...baseline, ['2027-01-08', 5, 'legs'], ['2027-01-09', 25, 'pull']], 'partial').status, 'no_change');
});

test('guest compares fixed-start plans without changing the task set, and falls back on timeout', async () => {
  const tasks = Array.from({length:6}, (_, i)=>task('compare-'+i,'cardio'));
  const spec = { goal:{start_date:'2027-01-04',end_date:'2027-01-17',availability:{...availability,sessions_per_week:4}},
    tasks, busy:[], fixed_start:true };
  const baseline = tasks.map((item,i)=>({id:item.id,date:['04','05','06','07','11','12'].map(day=>'2027-01-'+day)[i],minute:1140}));
  const report = await comparePlans(spec, baseline, [5,6]);
  assert.ok(report.candidates.length > 1);
  assert.ok(report.candidates.some(candidate=>candidate.metrics.spread < report.candidates[0].metrics.spread));
  for (const candidate of report.candidates) {
    assert.equal(candidate.slots.length,6);
    assert.ok(verifyComparedSlots(spec, baseline, candidate.slots));
  }
  assert.equal((await comparePlans(spec, baseline, [], 0)).status, 'fallback');
  await assert.rejects(comparePlans(spec, [{...baseline[0],minute:1200},...baseline.slice(1)]), /重新预览/);
});

test('guest comparison is read-only until the chosen candidate is accepted', async () => {
  const {data,today} = fixture();
  const row = buildLocalReplan({id:'option',goal_id:'goal',kind:'fatigue'},data,()=> 'replacement',today);
  const review = applyLocalReplan(data,row,undefined,today);
  const day = dayKey => new Date(dayKey+'T12:00:00Z').getUTCDay() || 7;
  const preferences = [1,2,3,4,5,6,7].filter(value=>value!==day(row.baseline[0].date));
  const report = await compareLocalRevision(row,review,preferences,today);
  const chosen = report.candidates.find(item=>item.id!=='default');
  assert.ok(chosen?.actionable);
  assert.deepEqual(review.events,data.events);
  const stale = {...review,events:[...review.events,{...data.events[0],id:'concurrent'}]};
  assert.throws(()=>applyLocalReplan(stale,row,'accept',today,chosen), /变化|重新比较/);
  const accepted = applyLocalReplan(review,row,'accept',today,chosen);
  assert.equal(accepted.events.find(event=>event.id===chosen.slots[0].id).date,chosen.slots[0].date);
  assert.equal(applyLocalReplan(accepted,row,'accept',today,chosen),accepted);
  const undone = applyLocalReplan(accepted,row,'undo',today);
  assert.deepEqual(undone.events.slice().sort((a,b)=>a.id.localeCompare(b.id)),data.events.slice().sort((a,b)=>a.id.localeCompare(b.id)));
});
