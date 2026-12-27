import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/src/lib/') && /^\.\/\w+$/.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});
const { planningDraft, planningJson } = await import('../src/lib/ai.ts');
const { goalFromProfile, scheduleLocally } = await import('../src/lib/planning.ts');
hooks.deregister();

const config = { apiKey: 'sample-key', baseUrl: 'https://example.com', model: 'sample-model' };
const messages = [{ role: 'user', content: '请按确认条件安排训练' }];
const goal = goalFromProfile({
  title: '力量', start_date: '2027-01-04', end_date: '2027-03-21', count: 32,
  weekdays: [1, 3, 5], from: '19:00', to: '20:00', minutes: 40, sessions: 3,
  equipment: ['哑铃'], restrictions: [], level: 'beginner',
});
const workout = {
  phase: '适应', name: '下肢', minutes: 30, equipment: ['哑铃'], group: 'legs', required: true,
  priority: 'medium', prerequisites: [], criteria: '完成',
  items: [{ action: '哑铃深蹲', mode: 'reps', sets: 2, reps: 10, targetSec: 40, restSec: 60 }],
};
const message = content => Response.json({ choices: [{ message: { role: 'assistant', content } }] });
const draft = (...tasks) => message('```json\n' + JSON.stringify({ tasks }) + '\n```');

function useResponses(t, ...responses) {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'example.com');
    assert.equal(init.headers.Authorization, 'Bearer sample-key');
    const reply = responses[bodies.length];
    bodies.push(JSON.parse(init.body));
    assert.ok(reply, 'Unexpected extra request');
    return reply;
  });
  return bodies;
}
const nextId = () => { let index = 0; return () => 'task-' + ++index; };

test('guest preview retries a truncated response and accepts a fenced draft', async t => {
  const bodies = useResponses(t, message('{"tasks":['), draft(workout));
  const tasks = await planningDraft(config, messages, goal, 4, nextId());
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].tools, undefined);
  assert.equal(bodies[1].response_format.type, 'json_object');
  assert.equal(tasks.length, 4);
  assert.equal(scheduleLocally({goal, tasks, busy: []}).slots.length, 4);
});

test('guest preview retries without JSON mode and expands templates locally', async t => {
  const bodies = useResponses(t, new Response('response_format json_object is not supported', { status: 400 }),
    draft(workout, { ...workout, name: '推练', group: 'push', prerequisites: [0] }));
  const tasks = await planningDraft(config, messages, goal, 32, nextId());
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].response_format, undefined);
  assert.match(bodies[1].messages.at(-1).content, /1 到 3 种不同的必排训练模板/);
  assert.doesNotMatch(bodies[1].messages.at(-1).content, /32/);
  assert.equal(tasks.length, 32);
  assert.deepEqual(tasks[31].prerequisites, [tasks[30].id]);
  assert.equal(scheduleLocally({goal, tasks, busy: []}).slots.length, 32);
});

test('guest preview rejects invalid fields and unavailable equipment after one retry', async t => {
  const bodies = useResponses(t, draft({ ...workout, items: [{ ...workout.items[0], sets: 21 }] }),
    draft({ ...workout, equipment: ['杠铃'] }));
  await assert.rejects(planningDraft(config, messages, goal, 1, nextId()), /已保留确认的条件/);
  assert.equal(bodies.length, 2);
});

test('guest interview can use a provider that rejects JSON mode', async t => {
  const bodies = useResponses(t, new Response('response_format is not supported', { status: 422 }),
    message('{"profile":{"title":"力量"}}'));
  assert.equal((await planningJson(config, messages)).profile.title, '力量');
  assert.equal(bodies[1].response_format, undefined);
});

test('guest preview reserves DeepSeek output for the actual draft', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'api.deepseek.com');
    assert.deepEqual(JSON.parse(init.body).thinking, { type: 'disabled' });
    return draft(workout);
  });
  const tasks = await planningDraft({ ...config, baseUrl: 'https://api.deepseek.com' }, messages, goal, 1, nextId());
  assert.equal(tasks.length, 1);
});
