import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ObjectiveNavigation } from '../src/npc/ObjectiveNavigation.js';
import { createCollision } from '../src/world/collision.js';
import { LocalController } from '../src/character/LocalController.js';
import { makePose } from '../src/character/pose.js';
import { Quest } from '../src/npc/Quest.js';

const gauge = { name: 'Gauge', position: [1, 0, 0] };

test('scripted navigation stops, cancels on input, fails stalls and never advances a quest', () => {
  const nav = new ObjectiveNavigation({ route: () => [[1, 0, 0]] }, 4);
  nav.start(gauge, 'LOCAL', [0, 0, 0]);
  assert.equal(nav.update([0, 0, 0], 0.1, 'LOCAL').desiredSpeed, 4);
  nav.update([1, 0, 0], 0.6, 'LOCAL');
  assert.equal(nav.state, 'arrived');

  nav.start(gauge, 'LOCAL', [0, 0, 0]);
  assert.equal(nav.update([0, 0, 0], 0.1, 'LOCAL', { goalError: 'Old GPU error' }).desiredSpeed, 4);
  nav.cancel();
  assert.equal(nav.update([0, 0, 0], 1, 'LOCAL'), null);

  nav.start(gauge, 'LOCAL', [0, 0, 0]);
  nav.update([0, 0, 0], 4, 'LOCAL');
  assert.equal(nav.state, 'failed');
});

test('model rejection, pending ack, arrival and handoff are explicit', () => {
  const nav = new ObjectiveNavigation({}, 4);
  const model = { setGoal: () => true, goal: null };
  nav.start(gauge, 'GPC_LEARNED', [0, 0, 0], model);
  assert.equal(nav.state, 'pending');
  nav.update([0, 0, 0], 0.1, 'GPC_LEARNED', model);
  assert.equal(nav.state, 'pending');
  model.goal = [1, 0, 0];
  nav.update([1, 0, 0], 0.6, 'GPC_LEARNED', model);
  assert.equal(nav.state, 'arrived');

  nav.start(gauge, 'GPC_LEARNED', [0, 0, 0], model);
  nav.update([0, 0, 0], 0.1, 'LOCAL', model);
  assert.equal(nav.state, 'cancelled');

  model.setGoal = () => false;
  nav.start(gauge, 'GPC_LEARNED', [0, 0, 0], model);
  assert.equal(nav.state, 'failed');
});

test('scripted route replans after the character is shoved off course and still arrives', () => {
  const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));
  const collision = createCollision(world);
  const quest = new Quest(world);
  quest.stage = 'survey';
  quest.surveyed.add('upstream');
  const local = new LocalController(collision, world, makePose(world.spawn, 0));
  const nav = new ObjectiveNavigation(collision, world.maxSpeed);
  nav.start(quest.destination(collision), 'LOCAL', local.position);

  const dt = 1 / 60;
  let shoved = false;
  for (let t = 0; t < 60 && nav.active; t += dt) {
    if (!shoved && t >= 1.5 - 1e-9) {
      local.position = collision.move(local.position, -3, 2);
      shoved = true;
    }
    const command = nav.update(local.position, dt, 'LOCAL');
    if (command) local.update(dt, command);
  }
  assert.equal(nav.state, 'arrived');
  assert.equal(quest.target(local.position, null), 'downstream');
});
