import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelController } from '../src/character/ModelController.js';
import { makePose } from '../src/character/pose.js';

function fakeClient() {
  const client = new EventTarget();
  client.kind = 'gpc_learned';
  client.send = () => true;
  return client;
}

test('new or rejected goals cannot retain an old destination marker', () => {
  const model = new ModelController(fakeClient());
  model.start(makePose([0, 0, 0], 0));

  model.setGoal(1, 1);
  model.receive({ type: 'goal', session: 1, sequence: 1, position: [1, 0, 1] });
  assert.deepEqual(model.goal, [1, 0, 1]);

  model.setGoal(2, 2);
  assert.equal(model.goal, null);
  model.receive({ type: 'goal', session: 1, sequence: 1, position: [1, 0, 1] });
  assert.equal(model.goal, null, 'a stale acknowledgement is ignored');

  model.receive({ type: 'goal', session: 1, sequence: 2, message: 'Blocked' });
  assert.equal(model.goal, null);
  assert.equal(model.goalError, 'Blocked');
});

test('a slow physics reset has extra time to deliver its first pose', () => {
  let now = 0;
  const model = new ModelController(fakeClient(), () => now);
  const pose = makePose([0, 0, 0], 0);
  model.start(pose, 'physics');
  now = 2;
  assert.equal(model.expired, false);
  model.receive({ ...pose, type: 'pose', session: 1, timestamp: 0, controller: 'gpc_learned' });
  now = 3.6;
  assert.equal(model.expired, true);
  model.start(pose, 'physics');
  now = 9;
  assert.equal(model.expired, true);
});
