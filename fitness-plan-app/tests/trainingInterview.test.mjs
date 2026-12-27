import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(path, replacements = {}) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [specifier, target] of Object.entries(replacements)) {
    source = source.replace("'" + specifier + "'", JSON.stringify(target));
  }
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return 'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64');
}

const date = new URL('../src/lib/date.ts', import.meta.url).href;
const planning = moduleUrl('../src/lib/planning.ts', { './date': date });
const { readTrainingReply, mergeTrainingReply } = await import(moduleUrl('../src/lib/planningInterview.ts', {
  './date': date, './planning': planning,
}));
const { goalFromProfile, trainingConditionQuestions, effectiveTrainingProfile, scheduleLocally } = await import(planning);
const today = '2026-12-11';
const turn = (previous, text, question = '', model = {}) => mergeTrainingReply(
  previous, readTrainingReply(text, previous, question, today), model, text, question,
);

test('the screenshot answers record all dates, weekdays, goal and fixed start without any model fields', () => {
  const a = turn({}, '我想明年一月份练胸，背，肩三个部位，每周三次，放在周一周三周五的晚上九点半');
  assert.equal(a.title, '胸背肩训练');
  assert.equal(a.start_date, '2027-01-01');
  assert.equal(a.end_date, '2027-01-31');
  assert.deepEqual(a.weekdays, [1, 3, 5]);
  assert.equal(a.sessions, 3);
  assert.equal(a.from, '21:30');
  assert.equal(a.fixedStart, true);
  assert.match(trainingConditionQuestions(a)[0], /多少分钟/);
  const b = turn(a, '想要把这三个地方练出薄肌，一月一号开始', '你最想达成什么目标？ 你想从哪一天开始？',
    { title: '错误草案', weekdays: [7], start_date: '2028-01-01' });
  assert.match(b.title, /胸背肩.*薄肌/);
  assert.equal(b.start_date, '2027-01-01');
  assert.deepEqual(b.weekdays, [1, 3, 5]);
  assert.deepEqual(trainingConditionQuestions(b), ['每次最多能练多少分钟？', '目前是入门、进阶还是高级？']);
});

test('one reply records level, duration, equipment and restrictions before they are asked', () => {
  const a = turn({}, '目标是增强体能，明年一月，每周三次，周一周三周五，晚上八点开始，每次45分钟，我是新手，我有哑铃和弹力带，不能做深蹲', '你最想达成什么目标？');
  assert.equal(a.minutes, 45);
  assert.equal(a.level, 'beginner');
  assert.deepEqual(a.equipment, ['哑铃','弹力带']);
  assert.deepEqual(a.restrictions, ['深蹲']);
  assert.deepEqual(a.weekdays, [1,3,5]);
  assert.equal(a.sessions, 3);
  assert.equal(a.from, '20:00');
  assert.equal(effectiveTrainingProfile(a).to, '20:45');
  assert.equal(goalFromProfile(a).availability.start_time, '20:00');
  assert.deepEqual(trainingConditionQuestions(a), []);
});

test('a concise answer can include additional conditions in the same message', () => {
  const a = turn({}, '45分钟，我是新手，只有哑铃，不能做深蹲', '每次最多能练多少分钟？');
  assert.equal(a.minutes, 45);
  assert.equal(a.level, 'beginner');
  assert.deepEqual(a.equipment, ['哑铃']);
  assert.deepEqual(a.restrictions, ['深蹲']);
  assert.equal(turn({}, '半小时，我是新手', '每次最多能练多少分钟？').minutes, 30);
});

test('a duration answered before the start stays recorded and resolves when a start date is provided', () => {
  const a = turn({}, '想增肌，先练四周');
  assert.equal(a.durationWeeks, 4);
  assert.ok(!trainingConditionQuestions(a).some(q => q.includes('持续几周')));
  const b = turn(a, '明天开始', '你想从哪一天开始？');
  assert.equal(effectiveTrainingProfile(b).end_date, '2027-01-08');
});

test('ambiguous time offers choices, while the rest of the same reply is retained', () => {
  const a = turn({}, '每周三次，周一周三周五，放在九点半，每次30分钟');
  assert.deepEqual(a.weekdays, [1, 3, 5]);
  assert.equal(a.minutes, 30);
  assert.equal(a.from, undefined);
  assert.equal(a.clarification.field, 'from');
  assert.deepEqual(a.clarification.options, ['上午9点30分开始', '晚上9点30分开始']);
  const b = turn(a, a.clarification.options[1], a.clarification.question);
  assert.equal(b.from, '21:30');
  assert.equal(b.fixedStart, true);
  assert.equal(b.clarification, undefined);
  const custom = turn(a, '20:45开始', a.clarification.question);
  assert.equal(custom.from, '20:45');
  assert.equal(custom.clarification, undefined);
});

test('unclear repeated replies offer targeted choices and model values need current evidence', () => {
  const question = '你最想达成什么目标？';
  const a = turn({ sessions: 3 }, '想要状态好点', question, { title: '力量举训练', sessions: 7 });
  assert.equal(a.sessions, 3);
  assert.equal(a.title, undefined);
  assert.ok(a.clarification.options.includes('增肌'));
  const b = turn(a, '我希望备战十公里', question,
    { title: '备战十公里', sessions: 5, evidence: { title: '备战十公里', sessions: '每周五次' } });
  assert.equal(b.title, '备战十公里');
  assert.equal(b.sessions, 3);
  assert.equal(b.clarification, undefined);
});

test('fixed start does not slide later around a conflicting workout', () => {
  const a = turn({}, '目标是增强体能，2027-01-04开始，2027-01-10结束，每周一次，周一，晚上八点开始，每次30分钟，新手，无器材，无限制');
  const goal = goalFromProfile({ ...a, end_date:'2027-01-04', weekdays:[1,2], sessions:2,
    minutes:40, to:'21:00', fixedStart:true });
  const task = { id:'t', group:'cardio', equipment:[], required:true, prerequisites:[],
    workout:{ durationMin:20, items:[{ action:'原地快走' }] } };
  const spec = { goal, tasks:[task], busy:[{ date:'2027-01-04', minute:1200, duration:20 }] };
  assert.equal(scheduleLocally(spec, true).valid, false);
  assert.equal(scheduleLocally(spec).slots[0].minute, 1220);
});
