import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { headingOf, makePose } from '../src/character/pose.js';
import { LocalController } from '../src/character/LocalController.js';
import { Input } from '../src/character/Input.js';
import { Quest } from '../src/npc/Quest.js';
import { createCollision } from '../src/world/collision.js';
import { createForest } from '../src/world/createForest.js';
import { createRiver } from '../src/world/createRiver.js';
import { walkableSurface } from '../src/world/obstacleSurfaces.js';
import { driftwoodPosition, inRiver, riverCenter, terrainHeight } from '../src/world/riverTerrain.js';

const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));
const collision = createCollision(world);

test('river gauges block walking while remaining within reading distance', () => {
  const quest = new Quest(world);
  quest.stage = 'survey';
  for (const gauge of world.river.gauges) {
    const side = Math.sign(gauge.z);
    let position = [gauge.x, 0, gauge.z + side * 1.3];
    for (let i = 0; i < 40; i++) position = collision.move(position, 0, -side * 0.04);
    const distance = Math.abs(position[2] - gauge.z);
    assert.ok(distance >= world.playerRadius + world.river.gaugeCollision.depth / 2 - 1e-6);
    assert.ok(distance < 0.47);
    assert.equal(quest.target(position), gauge.id);
  }
});

test('gauge reading marks face the dry bank on both sides of the river', () => {
  const scene = new THREE.Scene();
  const { river } = world;
  createRiver(scene, river);
  scene.updateMatrixWorld(true);
  const marks = scene.children.filter(child => child.geometry?.type === 'PlaneGeometry');
  for (const gauge of river.gauges) {
    const side = Math.sign(gauge.z - riverCenter(river, gauge.x));
    const gaugeMarks = marks.filter(mark => mark.position.x === gauge.x);
    assert.equal(gaugeMarks.length, 3, gauge.id);
    for (const mark of gaugeMarks) {
      assert.ok(side * (mark.position.z - gauge.z) > river.gaugeCollision.depth / 2);
      for (const approach of [-side, side]) {
        const origin = mark.position.clone().add(new THREE.Vector3(0, 0, approach));
        const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -approach));
        assert.equal(ray.intersectObject(mark).length > 0, approach === side, gauge.id);
      }
    }
  }
});

const idle = { desiredSpeed: 0, desiredHeading: 0, jump: false };
const forward = { ...idle, desiredSpeed: world.maxSpeed };

function tick(controller, command, count) {
  let pose;
  for (let i = 0; i < count; i++) pose = controller.update(1 / 60, command);
  return pose;
}

test('keyboard movement follows the camera, and jump is consumed once', () => {
  const target = new EventTarget();
  const input = new Input(target);
  for (const code of ['KeyD', 'Space']) {
    target.dispatchEvent(Object.assign(new Event('keydown'), { code }));
  }
  const command = input.movement(Math.PI / 2, 0, world.maxSpeed);
  assert.equal(command.desiredHeading, 0);
  assert.equal(command.desiredSpeed, world.maxSpeed);
  assert.equal(command.jump, true);
  assert.equal(input.movement(0, 0, world.maxSpeed).jump, false);
  target.dispatchEvent(new Event('blur'));
  assert.equal(input.movement(0, 0, world.maxSpeed).desiredSpeed, 0);
});

test('local controller walks, turns and jumps, then lands', () => {
  const controller = new LocalController(collision, world);
  const right = tick(controller, { ...forward, desiredHeading: Math.PI / 2 }, 18);
  assert.ok(right.rootPosition[0] > 1.2);
  assert.ok(Math.abs(headingOf(right.rootRotation) - Math.PI / 2) < 1e-6);
  tick(controller, { ...idle, jump: true }, 1);
  assert.ok(tick(controller, idle, 20).rootPosition[1] > 1);
  assert.equal(tick(controller, idle, 45).rootPosition[1], 0);
});

test('rocks and logs block walking, but a timed jump clears a low log', () => {
  const log = world.barriers[0];
  const start = makePose([log.x, 0, log.z - 1.6], 0);
  const walker = new LocalController(collision, world, start);
  assert.ok(tick(walker, forward, 60).rootPosition[2] < log.z - log.depth / 2);
  const jumper = new LocalController(collision, world, start);
  tick(jumper, { ...forward, jump: true }, 1);
  assert.ok(tick(jumper, forward, 55).rootPosition[2] > log.z + log.depth / 2);
  const rock = world.rocks[0];
  const approach = new LocalController(collision, world, makePose([rock.x, 0, rock.z + 2], Math.PI));
  assert.ok(tick(approach, { ...forward, desiredHeading: Math.PI }, 90).rootPosition[2] > rock.z + rock.depth / 2);
  const landmark = world.trees[0];
  const treeApproach = new LocalController(collision, world, makePose([landmark.x, 0, landmark.z - 2], 0));
  assert.ok(tick(treeApproach, forward, 90).rootPosition[2] < landmark.z - landmark.radius);
});

test('walkable obstacle heights match the rendered meshes and stop at their edges', () => {
  const scene = new THREE.Scene();
  const { walkable } = createForest(scene, world);
  scene.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  for (const obstacle of [...world.barriers, ...world.rocks]) {
    for (const dx of [0, 0.27, 0.49, 0.52]) {
      for (const dz of [0, 0.27, 0.49, 0.52]) {
        const x = obstacle.x + dx * obstacle.width;
        const z = obstacle.z + dz * obstacle.depth;
        ray.ray.origin.set(x, 10, z);
        const rendered = Math.max(0, ray.intersectObjects(walkable, false)[0].point.y);
        const support = walkableSurface(world, x, z);
        assert.ok(Math.abs(rendered - support) < 1e-6, `Surface mismatch at ${x}, ${z}`);
        assert.equal(collision.floor([x, 10, z]), support);
      }
    }
  }
  const bridge = world.river.bridge;
  const edge = bridge.length / 2;
  for (const z of [bridge.z, bridge.z - edge, bridge.z + edge,
    bridge.z - edge - bridge.rampLength * 0.5, bridge.z + edge + bridge.rampLength * 0.5]) {
    ray.ray.origin.set(bridge.x, 10, z);
    const rendered = ray.intersectObjects(walkable, false)[0].point.y;
    assert.ok(Math.abs(rendered - terrainHeight(world.river, bridge.x, z)) < 1e-6);
  }
  const landing = world.river.landing;
  ray.ray.origin.set(landing.x, 10, landing.z);
  assert.ok(Math.abs(ray.intersectObjects(walkable, false)[0].point.y - landing.height) < 1e-6);
  const walker = new LocalController(collision, world, makePose([landing.x, 0, landing.z - 1], 0));
  const pose = tick(walker, forward, 14);
  assert.ok(Math.abs(pose.rootPosition[2] - landing.z) < landing.depth / 2);
  assert.equal(pose.rootPosition[1], landing.height);
});

test('a walker can enter, drift downstream through a bend, and walk out', () => {
  const x = 6;
  const bank = riverCenter(world.river, x) - world.river.halfWidth;
  const walker = new LocalController(collision, world, makePose([x, 0, bank - 1], 0));
  const entered = tick(walker, forward, 38).rootPosition;
  assert.ok(inRiver(world.river, entered[0], entered[2]));
  assert.ok(entered[1] < world.river.waterLevel);
  const resumed = new LocalController(collision, world, makePose(entered, 0));
  assert.deepEqual(resumed.position, entered);
  const drifted = tick(resumed, idle, 90).rootPosition;
  assert.ok(drifted[0] - entered[0] > 3.5);
  const bankOffset = ([x, , z]) => z - riverCenter(world.river, x);
  assert.ok(Math.abs(bankOffset(drifted) - bankOffset(entered)) < 0.03);
  const shore = tick(resumed, forward, 65).rootPosition;
  assert.ok(!inRiver(world.river, shore[0], shore[2]));
  assert.equal(shore[1], 0);
  assert.deepEqual(tick(resumed, idle, 30).rootPosition, shore);
});

test('the footbridge carries the player across above the current', () => {

  const crossing = new LocalController(collision, world);
  const onDeck = tick(crossing, forward, 81).rootPosition;
  assert.ok(Math.abs(onDeck[1] - world.river.bridge.height) < 1e-6);
  assert.deepEqual(tick(crossing, idle, 60).rootPosition, onDeck);
  assert.ok(tick(crossing, forward, 75).rootPosition[2] > world.river.bridge.length / 2);
});

test('keyboard movement keeps its full pace and gait down either bridge ramp', () => {
  const { river } = world;
  const { bridge } = river;
  const dt = 1 / 60;
  for (const direction of [-1, 1]) {
    const heading = direction === 1 ? 0 : Math.PI;
    const command = { ...forward, desiredHeading: heading };
    const deckZ = bridge.z - direction * bridge.length / 4;
    const rampZ = bridge.z + direction * (bridge.length / 2 - 0.1);
    const deck = new LocalController(collision, world, makePose([bridge.x, bridge.height, deckZ], heading));
    const descent = new LocalController(collision, world, makePose([bridge.x, bridge.height, rampZ], heading));
    for (let frame = 1; frame <= 36; frame++) {
      const flatPose = deck.update(dt, command);
      const rampPose = descent.update(dt, command);
      const [x, y, z] = rampPose.rootPosition;
      assert.ok(Math.abs(z - rampZ - direction * world.maxSpeed * frame * dt) < 1e-6);
      assert.equal(y, terrainHeight(river, x, z));
      assert.equal(rampPose.verticalSpeed, 0);
      assert.ok(Math.abs(rampPose.gait - flatPose.gait) < 1e-6);
    }
    assert.ok(Math.abs(descent.position[2] - bridge.z) > bridge.length / 2 + bridge.rampLength);
  }
});

test('jumping and stepping off the side of a bridge ramp still leave the surface', () => {
  const { river } = world;
  const { bridge } = river;
  const z = bridge.z + (bridge.length + bridge.rampLength) / 2;
  const y = terrainHeight(river, bridge.x, z);
  const jumper = new LocalController(collision, world, makePose([bridge.x, y, z], 0));
  const airborne = jumper.update(1 / 60, { ...forward, jump: true });
  assert.ok(airborne.rootPosition[1] > y);
  assert.ok(airborne.verticalSpeed > 0);

  const edge = bridge.x + bridge.width / 2;
  const walker = new LocalController(collision, world, makePose([edge - 0.01, y, z], Math.PI / 2));
  const falling = walker.update(1 / 60, { ...forward, desiredHeading: Math.PI / 2 });
  assert.ok(falling.rootPosition[0] > edge);
  assert.ok(falling.rootPosition[1] > terrainHeight(river, falling.rootPosition[0], z));
  assert.ok(falling.verticalSpeed < 0);
});

test('bridge guardrails stop sideways walking on the deck', () => {
  const { bridge, guardrail } = world.river;
  const innerEdge = bridge.width / 2 - guardrail.inset - guardrail.width / 2;
  for (const side of [-1, 1]) {
    const heading = side * Math.PI / 2;
    const start = makePose([bridge.x, bridge.height, bridge.z], heading);
    const walker = new LocalController(collision, world, start);
    const [x, y, z] = tick(walker, { ...forward, desiredHeading: heading }, 60).rootPosition;
    assert.ok(Math.abs(x - bridge.x) <= innerEdge - world.playerRadius + 1e-6);
    assert.ok(Math.abs(x - bridge.x) > 1);
    assert.equal(y, bridge.height);
    assert.ok(Math.abs(z - bridge.z) < 1e-6);
  }
});

test('the visible log follows the browser clock and matches the collision position', () => {
  const scene = new THREE.Scene();
  const { river } = world;
  const water = createRiver(scene, river);
  const log = scene.children.find(group => group.children.some(part =>
    part.geometry?.type === 'CylinderGeometry' && part.geometry.parameters.height === river.driftwood.length));
  const quest = new Quest(world);
  const point = water.update(10, quest);
  assert.deepEqual(point, driftwoodPosition(river, 10));
  assert.deepEqual({ x: log.position.x, z: log.position.z }, point);
  const collisionPoint = driftwoodPosition(river, 10.25);
  const local = water.update(10.25, quest);
  assert.deepEqual(local, collisionPoint);
  assert.deepEqual({ x: log.position.x, z: log.position.z }, collisionPoint);
  assert.ok(Math.abs(local.x - (point.x + 0.25 * river.driftwood.speed)) < 1e-6);
});

test('the ranger gates the seed, gauge survey, and drifting log recovery', () => {
  const quest = new Quest(world);
  const at = ({ x, z }) => [x, 0, z];
  assert.equal(quest.target(world.spawn), null);
  assert.equal(quest.target(at(world.relic)), null);
  assert.match(quest.interact(quest.target(at(world.ranger))), /amber seed/);
  assert.equal(quest.target(at(world.relic)), 'seed');
  quest.interact('seed');
  assert.equal(quest.collected, true);
  assert.match(quest.interact(quest.target(at(world.ranger))), /You found it/);
  assert.equal(quest.stage, 'survey');
  assert.equal(quest.interact('pouch'), null);
  const [upstream, downstream] = world.river.gauges;
  quest.interact(quest.target(at(downstream)));
  assert.equal(quest.target(at(downstream)), null);
  assert.match(quest.objective, /1\/2/);
  quest.interact(quest.target(at(upstream)));
  assert.equal(quest.stage, 'surveyReturn');
  quest.interact(quest.target(at(world.ranger)));
  assert.equal(quest.stage, 'recover');
  const landing = world.river.landing;
  assert.equal(quest.target(at(landing), driftwoodPosition(world.river, 0)), null);
  const { start, initialOffset, speed } = world.river.driftwood;
  const arrival = (landing.x - start - initialOffset) / speed;
  const log = driftwoodPosition(world.river, arrival);
  assert.ok(driftwoodPosition(world.river, arrival + 0.5).x > log.x);
  assert.equal(quest.target(at(landing), log), 'pouch');
  quest.interact(quest.target(at(landing), log));
  assert.equal(quest.stage, 'recoverReturn');
  quest.interact(quest.target(at(world.ranger)));
  assert.equal(quest.stage, 'done');
});
