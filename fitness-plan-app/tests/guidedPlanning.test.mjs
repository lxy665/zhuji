import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const date = new URL('../src/lib/date.ts', import.meta.url);
const script = readFileSync(new URL('../src/lib/planning.ts', import.meta.url), 'utf8').replace("'./date'", JSON.stringify(date.href));
const {outputText}=ts.transpileModule(script,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {goalPhases,editPhase,insertionSchedule,goalOnToday,shiftAfterPause,progress,goalFromProfile,scheduleLocally,guestHasData,readCadenceReply,readProfile,trainingConditionQuestions,estimateTrainingCount,calendarCapacity,asksForTrainingAdvice,trainingAdvice,scheduleFailureReason}=await import('data:text/javascript;base64,'+Buffer.from(outputText).toString('base64'));
test('today shows only current goals, including both boundaries and pauses', () => {
  const goal = { start_date: '2026-12-31', end_date: '2027-01-02' };
  for (const status of ['active', 'paused']) {
    const item = { status, goal };
    assert.deepEqual(['2026-12-30', goal.start_date, '2027-01-01', goal.end_date, '2027-01-03']
      .map(day => goalOnToday(item, day)), [false, true, true, true, false]);
  }
  for (const status of ['draft', 'ended']) assert.equal(goalOnToday({ status, goal }, goal.start_date), false);
  assert.equal(goalOnToday({ status: 'active', goal: null }, goal.start_date), false);
});
const build=(id,date,startTime,status='pending')=>({id,date,status,workout:{name:id,startTime,durationMin:30,items:[]}});
test('recovery shifts by calendar days and detects morning/evening collisions',()=>{
  const goal={status:'paused',pausedOn:'2026-12-05',eventIds:['done','next','later']};
  const events=[build('done','2026-12-04','19:00','done'),build('next','2026-12-06','19:00'),
    build('later','2026-12-07','19:00'),build('morning','2026-12-09','08:00')];
  const recovered=shiftAfterPause(goal,events,'2026-12-08');
  assert.equal(recovered.days,3);
  assert.deepEqual(recovered.moved.map(e=>e.date),['2026-12-09','2026-12-10']);
  assert.equal(recovered.conflicts[0].existing[0].id,'morning');
  assert.deepEqual(progress(goal,events),{done:1,total:3});
});
test('local scheduler respects available weekdays, equipment and dependencies',()=>{
  const goal=goalFromProfile({title:'力量',start_date:'2027-01-04',end_date:'2027-01-08',
    count:2,weekdays:[1,3],from:'19:00',to:'20:00',minutes:40,sessions:2,equipment:['哑铃'],restrictions:[],level:'beginner'});
  const first={id:'first',workout:{durationMin:30,items:[{action:'哑铃深蹲'}]},group:'legs',equipment:['哑铃'],required:true,prerequisites:[]};
  const second={...first,id:'second',prerequisites:['first']};
  assert.deepEqual(scheduleLocally({goal,tasks:[first,second],busy:[]}).slots.map(x=>x.date),['2027-01-04','2027-01-06']);
  assert.equal(scheduleLocally({goal,tasks:[first,second],busy:[{date:'2027-01-06',minute:1140,duration:40}]}).status,'INFEASIBLE');
  assert.equal(scheduleLocally({goal,tasks:[first,{...second,required:false}],busy:[{date:'2027-01-06',minute:1140,duration:40}]}).unscheduled[0].id,'second');
});
test('short terms and text numeric model replies stop the weekly question', () => {
  assert.deepEqual(readCadenceReply('三次', '一周想最多练几次？'), { sessions: 3 });
  assert.deepEqual(readCadenceReply('每周三次', ''), { sessions: 3 });
  assert.deepEqual(readCadenceReply('每周 ３ 次，周一、三、五', ''), { sessions: 3, weekdays: [1, 3, 5] });
  assert.deepEqual(readCadenceReply('每周两天，星期二和星期日', ''), { sessions: 2, weekdays: [2, 7] });
  assert.deepEqual(readCadenceReply('周一到周五', '哪些日子有空？'), { weekdays: [1, 2, 3, 4, 5] });
  assert.deepEqual(readCadenceReply('周三不能练', ''), {});
  const info = readProfile({ title: '力量', start_date: '2027-01-01', end_date: '2027-01-13' }, { sessions_per_week: '三次', count: 80 });
  assert.equal(info.sessions, 3);
  assert.equal(info.count, undefined);
  assert.deepEqual(trainingConditionQuestions(info), ['一周哪些日子有空？', '最早能在几点开始？']);
  assert.match(trainingConditionQuestions({ ...info, weekdays: [1, 2] })[0], /只有 2 个/);
});

test('total follows actual weekdays and weekly quotas across partial weeks', () => {
  const info = { start_date: '2027-01-01', end_date: '2027-01-13', sessions: 2, weekdays: [1, 3, 5] };
  assert.equal(estimateTrainingCount(info), 5);
  assert.equal(estimateTrainingCount(info, '2027-01-05', ['2027-01-04']), 3);
  assert.equal(estimateTrainingCount({ ...info, sessions: 4 }), undefined);
  assert.equal(estimateTrainingCount({ ...info, start_date: '2027-01-02', end_date: '2027-01-03' }), 0);
  assert.equal(estimateTrainingCount({ ...info, start_date: '2027-01-04', end_date: '2027-03-28', sessions: 3 }), 36);
});

test('generated defaults and the initial assistant greeting cannot enable guest overwrite',()=>{
  const guest={events:[],chat:[],templates:[],suggestions:[],library:[{id:'a',action:'深蹲'}],
    settings:{body:{},remindersEnabled:false,reminderMinutes:15},planning:[{status:'draft',messages:[{role:'assistant'}]}]};
  const defaults={...guest,library:[{id:'b',action:'深蹲'}]};
  assert.equal(guestHasData(guest,defaults),false);
  assert.equal(guestHasData({...guest,events:[build('new','2026-12-01','10:00')]},defaults),true);
});

test('calendar capacity catches an existing event consuming the weekly quota before requesting a draft', () => {
  const goal = goalFromProfile({ title:'力量', start_date:'2027-01-04',end_date:'2027-01-10',
    weekdays:[1,3,5],sessions:2,from:'19:00',to:'20:00',minutes:30,
    equipment:[],restrictions:[],level:'beginner' });
  assert.equal(calendarCapacity(goal, []), 2);
  assert.equal(calendarCapacity(goal, [{ date:'2027-01-05', minute:1140, duration:30 }]), 1);
});

test('an adjacent-day plan finds an alternating workout order and rejects identical muscle groups early', () => {
  const goal = goalFromProfile({ title:'力量', start_date:'2027-01-04',end_date:'2027-01-06',
    weekdays:[1,2,3],sessions:3,from:'19:00',to:'20:00',minutes:30,
    equipment:[],restrictions:[],level:'beginner' });
  const seed = { workout:{durationMin:30,items:[{action:'徒手训练'}]},equipment:[],required:true,prerequisites:[] };
  const tasks=['legs','legs','pull'].map((group,i)=>({...seed,group,id:String(i)}));
  let result=scheduleLocally({goal,tasks,busy:[]});
  assert.equal(result.valid,true);
  assert.deepEqual(result.slots.map(slot=>tasks.find(task=>task.id===slot.id).group),['legs','pull','legs']);
  result=scheduleLocally({goal,tasks:tasks.map(task=>({...task,group:'legs'})),busy:[]});
  assert.equal(result.status,'INFEASIBLE');
});

test('optional prerequisites still appear before required dependent workouts', () => {
  const goal = goalFromProfile({ title:'基础', start_date:'2027-01-04',end_date:'2027-01-06',
    weekdays:[1,2,3],sessions:2,from:'19:00',to:'20:00',minutes:30,
    equipment:[],restrictions:[],level:'beginner' });
  const seed = { group:'mobility',workout:{durationMin:25,items:[{action:'全身活动'}]},equipment:[],prerequisites:[] };
  const tasks=[{...seed,id:'main',required:true,prerequisites:['prep']},{...seed,id:'prep',required:false}];
  const result=scheduleLocally({goal,tasks,busy:[]});
  assert.deepEqual(result.slots.map(slot=>slot.id),['prep','main']);
});

test('a cadence conflict reacts to an added day or a shorter weekly goal, and advice stays advisory', () => {
  const profile = {sessions:2, weekdays:[2]};
  const [question] = trainingConditionQuestions(profile);
  assert.deepEqual(readCadenceReply('加上周五', question, profile), {weekdays:[2,5]});
  assert.deepEqual(readCadenceReply('周五', question, profile), {weekdays:[2,5]});
  assert.deepEqual(readCadenceReply('改成周五', question, profile), {weekdays:[5]});
  assert.deepEqual(readCadenceReply('那就练一次吧', question, profile), {sessions:1});
  assert.ok(asksForTrainingAdvice('你建议怎么办？'));
  assert.ok(asksForTrainingAdvice('你有什么建议'));
  assert.ok(!asksForTrainingAdvice('我想把周五改成周三'));
  assert.match(trainingAdvice(profile, undefined, undefined), /每周 1 次/);
  assert.match(trainingAdvice(profile, 9, 8), /每周 1 次/);
  assert.match(trainingAdvice({...profile, weekdays:[2,5]}, 9, 8), /8 场/);
  assert.deepEqual(profile, {sessions:2, weekdays:[2]});
});

test('January 2027 has nine Tuesday-Friday slots before the existing weekly commitment', () => {
  const profile = {title:'力量', start_date:'2027-01-01', end_date:'2027-01-31', weekdays:[2,5],
    sessions:2, from:'19:00', to:'20:00', minutes:60, equipment:[], restrictions:[], level:'beginner'};
  const goal = goalFromProfile(profile);
  const busy = [{date:'2027-01-04',minute:1140,duration:60}];
  assert.equal(estimateTrainingCount(profile), 9);
  assert.equal(calendarCapacity(goal, busy), 8);
  const tasks = Array.from({length:8}, (_, i) => ({id:String(i), group:'cardio', equipment:[], required:true,
    prerequisites:[], workout:{durationMin:60,items:[{action:'有氧训练'}]}}));
  const solved = scheduleLocally({goal,tasks,busy});
  assert.equal(solved.valid, true);
  assert.equal(solved.slots.length, 8);
});

test('schedule explanations identify recovery pressure and recognize the screenshot advice message', () => {
  assert.equal(asksForTrainingAdvice('那你建议怎么做'), true);
  const goal = goalFromProfile({title:'力量',start_date:'2027-01-04',end_date:'2027-01-06',
    weekdays:[1,2,3],sessions:3,from:'19:00',to:'20:00',minutes:30,equipment:[],restrictions:[],level:'beginner'});
  const tasks = [1,2,3].map(i=>({id:String(i), group:'legs', required:true, equipment:[], prerequisites:[],
    workout:{name:'腿臀力量 '+i,durationMin:30,items:[{action:'徒手深蹲'}]}}));
  assert.match(scheduleFailureReason({goal,tasks,busy:[]},'INFEASIBLE'), /3 场腿臀训练.*2 场/);
  assert.match(scheduleFailureReason({goal,tasks:[{...tasks[0],equipment:['杠铃']}],busy:[]},'INFEASIBLE'), /器材/);
  assert.match(scheduleFailureReason({goal,tasks,busy:[]},'MODEL_INVALID'), /先修关系/);
});

test('manual phases may be empty and renaming retains task IDs and dependencies', () => {
  const original={tasks:[{id:'t',phase:'力量',prerequisites:['a']}]};
  const withEmpty=editPhase(original,undefined,'恢复','k');
  assert.deepEqual(goalPhases(withEmpty).map(p=>p.title),['力量','恢复']);
  assert.throws(()=>editPhase(withEmpty,'k','力量',''));
  const renamed=editPhase(withEmpty,'力量','强化','');
  assert.equal(renamed.tasks[0].phase,'强化');
  assert.equal(original.tasks[0].phase,'力量');
  assert.deepEqual(renamed.tasks[0].prerequisites,['a']);
  assert.equal(renamed.tasks[0].id,'t');
});
test('manual and automatic insertion keep old dates fixed and enforce recovery, time and prerequisites', () => {
  const goal=goalFromProfile({title:'力量',start_date:'2027-01-04',end_date:'2027-01-29',
    weekdays:[1,3,5],from:'19:00',to:'21:00',minutes:45,sessions:3,equipment:[],restrictions:[],level:'beginner'},'active',true);
  const task={id:'new',phase:'初期',group:'legs',equipment:[],required:true,prerequisites:['a'],
    workout:{name:'练腿',durationMin:30,startTime:'20:15',items:[{action:'深蹲'}]}};
  const target={goal,status:'active',eventIds:['a'],tasks:[{...task,id:'a',prerequisites:[]}]};
  const events=[build('a','2027-01-04','19:00')];
  const plan=day=>insertionSchedule(target,task,events,[target],'2027-01-04',day);
  assert.equal(scheduleLocally(plan()).slots[0].date,'2027-01-06');
  assert.deepEqual(scheduleLocally(plan('2027-01-08')).slots,[{id:'new',date:'2027-01-08',minute:1215}]);
  assert.throws(()=>plan('2027-01-04'));
  assert.throws(()=>plan('2027-01-05'));
  assert.throws(()=>plan('2027-02-03'));
  assert.equal(events[0].date,'2027-01-04');
  events.push(build('b','2027-01-08','20:15'));
  assert.equal(scheduleLocally(plan('2027-01-08')).valid,false);
  assert.deepEqual(task.prerequisites,['a']);
});
