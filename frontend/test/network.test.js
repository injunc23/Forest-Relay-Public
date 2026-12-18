import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { makePose } from '../src/character/pose.js';
import { ControllerManager } from '../src/character/ControllerManager.js';
import { LocalController } from '../src/character/LocalController.js';
import { ModelController } from '../src/character/ModelController.js';
import { ControllerClient } from '../src/character/ControllerClient.js';
import { createCollision } from '../src/world/collision.js';

const url = process.env.CONTROLLER_HTTP_TEST_URL;
const isaaclabUrl = process.env.ISAACLAB_HTTP_TEST_URL;
const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));
const idle = { move: { forward: 0, right: 0 }, desiredSpeed: 0, desiredHeading: 0, jump: false };
const forward = { ...idle, move: { forward: 1, right: 0 }, desiredSpeed: world.maxSpeed };

async function until(condition, label, attempts = 200) {
  for (let i = 0; i < attempts; i++) {
    if (condition()) return;
    await delay(15);
  }
  assert.fail(label);
}

test('frontend controller hands off to Python and resumes locally after disconnect', { skip: !url }, async t => {
  const client = new ControllerClient(url);
  t.after(() => client.disconnect());
  const model = new ModelController(client);
  const start = makePose(world.spawn, 0);
  const local = new LocalController(createCollision(world), world, start);
  const notices = [];
  const game = new ControllerManager(local, model, client, start, message => notices.push(message));

  assert.equal(model.start(game.pose), false);
  assert.equal(game.mode, 'LOCAL');
  game.update(1 / 60, forward);
  const handoff = game.pose.rootPosition[2];
  assert.ok(handoff > start.rootPosition[2]);

  client.connect();
  await until(() => client.status === 'CONNECTED', 'Python controller is unavailable');
  assert.ok(model.start(game.pose));
  assert.equal(game.mode, 'SYNTHETIC');
  await until(() => model.lastSequence === 0, 'Python did not acknowledge the reset');
  assert.ok(Math.abs(model.latest.rootPosition[2] - handoff) < 1e-6);

  await until(() => {
    game.update(1 / 60, forward);
    return game.pose.rootPosition[2] > handoff + 1.2 && model.lastSequence > 0;
  }, 'Python did not advance the frontend player');
  assert.ok(client.poseHz > 20 && client.poseHz < 40, `Unexpected rate: ${client.poseHz}`);
  game.update(1 / 60, { ...idle, jump: true });
  await until(() => {
    game.update(1 / 60, idle);
    return game.pose.rootPosition[1] > 0.3;
  }, 'Simulation jump was not applied');

  game.useLocal();
  assert.equal(game.mode, 'LOCAL');
  assert.ok(game.pose.rootPosition[1] > 0.3);
  assert.ok(model.start(game.pose));
  assert.equal(game.mode, 'SYNTHETIC');
  await until(() => model.lastSequence === 0, 'Second handoff was not acknowledged');

  client.disconnect();
  await until(() => game.mode === 'LOCAL', 'Disconnect did not restore keyboard play');
  assert.match(notices.at(-1), /Keyboard movement resumed/);
  const before = game.pose.rootPosition[2];
  game.update(1 / 60, forward);
  assert.ok(game.pose.rootPosition[2] > before);
});

test('IsaacLab waits for a click, accepts a new waypoint, and stops', { skip: !isaaclabUrl }, async t => {
  const client = new ControllerClient(isaaclabUrl);
  t.after(() => client.disconnect());
  const model = new ModelController(client);
  const start = makePose(world.spawn, 0);
  const local = new LocalController(createCollision(world), world, start);
  const notices = [];
  const game = new ControllerManager(local, model, client, start, message => notices.push(message));

  client.connect();
  await until(() => client.status === 'CONNECTED', 'IsaacLab controller is unavailable');
  const kind = client.kind;
  assert.equal(kind, 'gpc_learned');
  game.togglePhysics();
  await until(() => model.sample?.pose.controller === kind, 'IsaacLab reset was not acknowledged');
  await delay(250);
  assert.ok(model.latest.rootPosition.every((value, i) => Math.abs(value - start.rootPosition[i]) < 1e-5));
  assert.equal(Object.keys(model.latest.joints).length, 23);

  assert.ok(model.setGoal(0, -4.1));
  await until(() => model.goal?.[2] === -4.1, 'IsaacLab did not acknowledge the first waypoint');
  await until(() => Math.hypot(model.latest.rootPosition[0], model.latest.rootPosition[2] - start.rootPosition[2]) > 0.15,
    'IsaacLab did not start walking', 1200);
  assert.ok(model.setGoal(-2, -5.2));
  await until(() => model.goal?.[0] === -2, 'IsaacLab did not acknowledge the replacement waypoint');
  const arrival = model.latest.rootPosition;
  game.togglePhysics();
  assert.equal(game.mode, 'LOCAL');
  assert.deepEqual(game.pose.rootPosition, arrival);
  assert.deepEqual(notices, []);
});
