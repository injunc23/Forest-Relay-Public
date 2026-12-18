import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Quest } from '../src/npc/Quest.js';
import { createCollision } from '../src/world/collision.js';
import { LocalController } from '../src/character/LocalController.js';
import { makePose } from '../src/character/pose.js';

const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));

function questAt(stage, ...surveyed) {
  const quest = new Quest(world);
  quest.stage = stage;
  for (const id of surveyed) quest.surveyed.add(id);
  return quest;
}

test('quest exposes safe standing destinations without advancing tasks', () => {
  const quest = new Quest(world);
  const collision = createCollision(world);
  for (const stage of ['meet', 'find', 'return', 'survey', 'surveyReturn', 'recover', 'recoverReturn']) {
    quest.stage = stage;
    const goal = quest.destination(collision);
    assert.ok(goal && collision.canStand(goal.position), stage);
    assert.equal(quest.stage, stage);
    if (stage === 'survey') assert.equal(quest.target(goal.position, null), 'upstream');
  }
  quest.stage = 'survey';
  quest.surveyed.add('upstream');
  assert.equal(quest.target(quest.destination(collision).position, null), 'downstream');
  quest.stage = 'done';
  assert.equal(quest.destination(collision), null);
});

test('dry routes cross the bridge and real movement reaches reading range', () => {
  const collision = createCollision(world);
  const quest = questAt('survey', 'upstream');
  const end = quest.destination(collision).position;
  const route = collision.route(world.spawn, end);
  assert.ok(route.length > 0);

  const along = route.flatMap((p, i) => {
    const a = route[i - 1] ?? world.spawn;
    return Array.from({ length: 21 }, (_, k) => [a[0] + (p[0] - a[0]) * k / 20, 0, a[2] + (p[2] - a[2]) * k / 20]);
  });
  const halfDeck = world.river.bridge.width / 2 - world.playerRadius;
  assert.ok(along.some(p => Math.abs(p[0]) < halfDeck && Math.abs(p[2]) < 1), 'route crosses bridge');
  assert.ok(route.length < 12, 'grid staircase is smoothed into a few straight legs');

  const local = new LocalController(collision, world, makePose(world.spawn, 0));
  let i = 0;
  for (let tick = 0; tick < 6000 && i < route.length; tick++) {
    const p = local.position;
    const g = route[i];
    const distance = Math.hypot(g[0] - p[0], g[2] - p[2]);
    if (distance < 0.18) {
      i++;
      continue;
    }
    local.update(1 / 60, {
      desiredHeading: Math.atan2(g[0] - p[0], g[2] - p[2]),
      desiredSpeed: Math.min(world.maxSpeed, distance * 8),
      jump: false,
    });
  }
  assert.equal(i, route.length, 'route must be traversable, not just graph-connected');
  assert.equal(quest.target(local.position, null), 'downstream');

  assert.equal(collision.route(world.spawn, [NaN, 0, 0]), null);
  const gauge = world.river.gauges[0];
  assert.equal(collision.canStand([gauge.x, 0, gauge.z]), false);
  assert.equal(collision.route(world.spawn, [gauge.x, 0, gauge.z]), null);
});

test('route can leave an off-grid ranger arrival beside bridge rails', () => {
  const collision = createCollision(world);
  assert.ok(collision.route([2.10, 0, -2.72], questAt('find').destination(collision).position));
});

test('routes escape normal collider contact without accepting invalid starts', () => {
  const collision = createCollision(world);
  const tree = world.trees[0];
  let p = [tree.x + tree.radius + world.playerRadius + 1, 0, tree.z];
  for (let i = 0; i < 60; i++) p = collision.move(p, -0.025, 0);
  assert.equal(collision.canStand(p), false, 'contact is inside planning clearance');
  assert.ok(collision.route(p, new Quest(world).destination(collision).position), 'can retreat from contact');
  assert.equal(collision.route([NaN, 0, 0], world.spawn), null);
  assert.equal(collision.route([tree.x, 0, tree.z], world.spawn), null);
});

test('pickups give feedback and duplicate gauge interactions do not advance', () => {
  const quest = questAt('find');
  assert.match(quest.interact('seed'), /seed/i);
  quest.stage = 'survey';
  quest.interact('upstream');
  quest.interact('upstream');
  assert.equal(quest.stage, 'survey');
  assert.equal(quest.surveyed.size, 1);
  quest.stage = 'recover';
  assert.match(quest.interact('pouch'), /pouch/i);
});

test('relic stone blocks walking but stays in seed-pickup range', () => {
  const collision = createCollision(world);
  const { relic } = world;
  assert.equal(collision.canStand([relic.x, 0, relic.z]), false);
  assert.equal(collision.route(world.spawn, [relic.x, 0, relic.z]), null);
  const goal = questAt('find').destination(collision);
  assert.ok(goal && collision.canStand(goal.position), 'seed destination stays standable');
  assert.ok(Math.hypot(goal.position[0] - relic.x, goal.position[2] - relic.z) <= 1.7,
    'seed destination stays in pickup range');
});

test('drifting log is a moving solid: blocks walking, pushes the player aside, can be jumped', () => {
  const collision = createCollision(world);
  const { driftwood, waterLevel, waves } = world.river;
  const x = -12;
  const at = { x, z: waves.reduce((z, [a, s]) => z + a * Math.sin(x / s), 0) };
  collision.setDriftwood(at);

  const y = waterLevel - 0.1;
  let p = [at.x, y, at.z - 1.2];
  for (let i = 0; i < 60; i++) p = collision.move(p, 0, 0.03);
  assert.ok(at.z - p[2] >= driftwood.radius + world.playerRadius - 0.01, 'walking straight at the log stops at its side');

  const inside = collision.pushOut([at.x + 0.3, y, at.z + 0.05]);
  assert.ok(Math.abs(inside[2] - at.z) > driftwood.radius, 'log drifting onto the player shoves them out');

  const over = collision.move([at.x, 0.5, at.z - 0.6], 0, 1.2);
  assert.ok(over[2] > at.z, 'a jump clears the log');

  const destination = questAt('survey', 'upstream').destination(collision);
  assert.ok(collision.route(world.spawn, destination.position), 'dry routes still plan with the log present');
});
