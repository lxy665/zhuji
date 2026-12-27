import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acknowledge, emptyWorkspace, importEvents, mergePage, replaceEvents, resolveEntry, visibleEvents,
} from '../src/lib/cloudState.ts';

const sample = {
  id: 'ev_legacy', date: '2026-12-05', status: 'partial',
  createdAt: '2026-12-05T03:10:00Z',
  workout: { id: 'wk_legacy', name: '离线训练', startTime: '9:10', durationMin: 20, items: [
    { id: 'act_legacy', action: '深蹲', mode: 'reps', sets: 3, reps: 10, targetSec: 40, restSec: 30 },
  ] },
  actuals: { act_legacy: { sets: 1, reps: 8 } },
};
const key = 'event:ev_legacy';
const counter = () => { let n = 0; return () => 'm:' + (++n); };
const boot = (state) => JSON.parse(JSON.stringify(state));
const record = (op, version, event = op.event) => ({ key, version, event, cloudId: 'stable-cloud-id' });

test('pending write keeps its id across restarts and edits during upload', () => {
  const id = counter();
  let ws = boot(replaceEvents(emptyWorkspace(), [sample], id));
  const sent = ws.entries[key].pending;
  assert.equal(sent.event.workout.startTime, '09:10');
  ws = replaceEvents(ws, [{ ...sample, status: 'done' }], id);
  assert.equal(ws.entries[key].pending.mutationId, sent.mutationId);
  ws = acknowledge(boot(ws), sent, record(sent, 1), false, id);
  assert.equal(ws.entries[key].remote.cloudId, 'stable-cloud-id');
  assert.equal(ws.entries[key].pending.expectedVersion, 1);
  assert.notEqual(ws.entries[key].pending.mutationId, sent.mutationId);
  assert.equal(visibleEvents(ws)[0].status, 'done');
});

test('version conflict preserves local actuals and supports either resolution', () => {
  const id = counter();
  let ws = replaceEvents(emptyWorkspace(), [sample], id);
  const sent = ws.entries[key].pending;
  const server = record(sent, 4, { ...sent.event, actuals: { act_legacy: { sets: 2, reps: 10 } } });
  ws = acknowledge(ws, sent, server, true, id);
  assert.equal(visibleEvents(ws)[0].actuals.act_legacy.sets, 1);
  assert.equal(ws.entries[key].remote.event.actuals.act_legacy.sets, 2);
  assert.equal(resolveEntry(ws, key, true, id).entries[key].pending.expectedVersion, 4);
  assert.equal(visibleEvents(resolveEntry(ws, key, false, id))[0].actuals.act_legacy.sets, 2);
  assert.equal(visibleEvents(mergePage(resolveEntry(ws, key, false, id), [record(sent, 5, null)], 99)).length, 0);
});

test('legacy import is durable, confirmed by the server, and isolated', () => {
  const id = counter();
  const accountB = emptyWorkspace();
  let accountA = boot(importEvents(accountB, [sample], id));
  const sent = accountA.entries[key].pending;
  assert.deepEqual(accountA.importing, [key]);
  assert.equal(accountA.imported.length, 0);
  assert.equal(visibleEvents(accountB).length, 0);
  accountA = importEvents(accountA, [sample], id);
  assert.equal(accountA.entries[key].pending.mutationId, sent.mutationId);
  accountA = acknowledge(accountA, sent, record(sent, 3), true, id);
  assert.deepEqual(accountA.imported, [key]);
  assert.equal(accountA.importing.length, 0);
  assert.equal(Object.keys(importEvents(accountA, [sample], id).entries).length, 1);
});

test('pull retains newer local changes and orders deletion behind creation', () => {
  const id = counter();
  let ws = replaceEvents(emptyWorkspace(), [sample], id);
  const first = ws.entries[key].pending;
  ws = replaceEvents(ws, [], id);
  assert.equal(visibleEvents(ws).length, 0);
  ws = acknowledge(ws, first, record(first, 1), false, id);
  const deletion = ws.entries[key].pending;
  assert.equal(deletion.event, null);
  assert.equal(deletion.expectedVersion, 1);
  ws = mergePage(ws, [record(first, 1)], 1);
  assert.equal(visibleEvents(ws).length, 0);
  ws = acknowledge(ws, deletion, record(first, 2, null), false, id);
  assert.equal(visibleEvents(ws).length, 0);
  assert.equal(ws.entries[key].pending, undefined);
});
