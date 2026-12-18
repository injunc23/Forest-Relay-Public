import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { ChaseCamera } from '../src/world/ChaseCamera.js';
import { createCollision } from '../src/world/collision.js';

const make = () => {
  const handlers = {};
  const canvas = { addEventListener: (n, f) => { handlers[n] = f; }, setPointerCapture() {} };
  const clicks = [];
  const camera = new THREE.PerspectiveCamera();
  const rig = new ChaseCamera(camera, canvas, { cameraFraction: () => 1 }, e => clicks.push(e));
  return { rig, camera, handlers, clicks };
};
const ev = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y });

test('defaults to third person', () => assert.equal(make().rig.mode, 'third'));

test('zoom changes bounded chase distance and preserves collisions', () => {
  const { rig, camera } = make();
  assert.equal(rig.distance, 5.6);
  rig.update([0, 0, 0], 0, false, 1);
  const initial = camera.position.distanceTo(rig.focus);
  rig.zoomBy(-1);
  rig.update([0, 0, 0], 0, false, 1);
  assert.ok(camera.position.distanceTo(rig.focus) < initial);
  rig.zoomBy(-100); assert.equal(rig.distance, 2);
  rig.zoomBy(100); assert.equal(rig.distance, 12);
  rig.collision.cameraFraction = () => 0.5;
  for (let i = 0; i < 5; i++) rig.update([0, 0, 0], 0, false, 1);
  assert.ok(Math.abs(camera.position.distanceTo(rig.focus) - rig.desired.distanceTo(rig.focus) / 2) < 1e-6);
});

test('trees never block zoom; trees in the line of sight are reported for fading', () => {
  const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));
  const collision = createCollision(world);
  const camera = new THREE.PerspectiveCamera(57, 1, 0.08, 100);
  const rig = new ChaseCamera(camera, { addEventListener() {}, setPointerCapture() {} }, collision);
  const defaultDistance = rig.distance;
  const settle = p => { for (let i = 0; i < 120; i++) rig.update(p, 0, false, 1 / 60); };
  for (const [index, tree] of world.trees.slice(0, 6).entries()) {
    let p = [tree.x, 0, tree.z + tree.radius + 3];
    for (let i = 0; i < 300; i++) p = collision.move(p, 0, -0.02); // back against the trunk
    rig.heading = 0; rig.manuallyAimed = true; rig.distance = defaultDistance;
    for (const step of [0, 3, 6, -4]) {
      if (step) rig.zoomBy(step);
      settle(p);
      const want = rig.desired.distanceTo(rig.focus), got = camera.position.distanceTo(rig.focus);
      assert.ok(Math.abs(got - want) < 0.05, `tree ${index} limited zoom ${rig.distance} to ${got.toFixed(2)} m`);
      assert.ok(collision.treesBetween(camera.position, rig.focus).has(index), `tree ${index} not reported for fading`);
      assert.equal(rig.crowded, false);
    }
  }
  // A clear view reports nothing, so no tree stays faded.
  const open = [0, 0, -5.7];
  rig.heading = Math.PI; rig.distance = defaultDistance; settle(open);
  assert.equal(collision.treesBetween(camera.position, rig.focus).size, 0);
});

test('rocks still stop the camera so it never shows the inside of solid ground objects', () => {
  const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));
  const collision = createCollision(world);
  const rock = world.rocks[0];
  const focus = new THREE.Vector3(rock.x, 0.5, rock.z + rock.depth / 2 + 1);
  const desired = new THREE.Vector3(rock.x, 0.5, rock.z - rock.depth / 2 - 2);
  assert.ok(collision.cameraFraction(focus, desired) < 0.5);
});

test('zoom responds immediately while a tree blocks the camera, then eases out when clear', () => {
  const { rig, camera } = make();
  const settle = (frames = 90) => { for (let i = 0; i < frames; i++) rig.update([0, 0, 0], 0, false, 1 / 60); };
  const gap = () => camera.position.distanceTo(rig.focus);
  const obstacle = (from, to) => Math.min(1, 4 / from.distanceTo(to)); // something 4 m behind
  rig.collision.cameraFraction = obstacle;
  settle(); // already pressed against the obstacle before scrolling
  for (let i = 0; i < 10; i++) { rig.zoomBy(1); settle(5); } // scroll out while blocked
  assert.equal(rig.distance, 12, 'zoom-out clicks still count while blocked');
  assert.ok(Math.abs(gap() - 4) < 0.01, 'obstacle limits the camera');
  rig.collision.cameraFraction = () => 1; // walk clear
  settle(1);
  assert.ok(gap() < 5, 'camera eases out instead of jumping');
  settle();
  assert.ok(Math.abs(gap() - rig.desired.distanceTo(rig.focus)) < 0.05, 'camera reaches the zoomed-out distance');
  rig.collision.cameraFraction = obstacle; // blocked again, setting still at maximum
  settle();
  rig.zoomBy(-1); settle();
  assert.ok(gap() < 3.1, 'first zoom-in click moves the camera');
});

test('wheel zoom changes first-person lens, ignores browser zoom and flyover, and restores lens', () => {
  const { rig, camera, handlers } = make();
  rig.setMode('first');
  const initial = camera.fov;
  let prevented = false;
  handlers.wheel({ deltaY: -100, deltaMode: 0, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.ok(camera.fov < initial);
  const zoomed = camera.fov;
  handlers.wheel({ deltaY: 100, ctrlKey: true, preventDefault() { assert.fail('browser zoom intercepted'); } });
  assert.equal(camera.fov, zoomed);
  rig.zoomBy(-100); assert.equal(camera.fov, 25);
  rig.zoomBy(100); assert.equal(camera.fov, initial);
  rig.zoomBy(-1);
  const saved = camera.fov;
  rig.setMode('third'); assert.equal(camera.fov, initial);
  rig.setMode('first'); assert.equal(camera.fov, saved);
  rig.setMode('flyover'); assert.equal(camera.fov, initial);
  rig.zoomBy(-1); assert.equal(camera.fov, initial);
  rig.exitFlyover(); assert.equal(camera.fov, saved);
});

test('first person sits at root+1.55 looking along heading', () => {
  const { rig, camera } = make();
  rig.setMode('first');
  rig.heading = Math.PI / 2;
  const pos = [3, 1, 4];
  rig.update(pos, 0, true, 0.016);
  assert.ok(Math.abs(camera.position.y - 2.55) < 1e-9 && camera.position.x === 3 && camera.position.z === 4);
  const d = camera.getWorldDirection(new THREE.Vector3());
  assert.ok(Math.abs(d.x - 1) < 1e-6 && Math.abs(d.z) < 1e-6);
  assert.deepEqual(pos, [3, 1, 4]);
});

test('flyover saves/restores mode, ends after 18s, ignores clicks', () => {
  const { rig, handlers, clicks } = make();
  rig.setMode('first');
  rig.setMode('flyover');
  assert.ok(rig.flyover);
  handlers.pointerdown(ev(0, 0)); handlers.pointerup(ev(0, 0));
  assert.equal(clicks.length, 0);
  const pos = [0, 0, 0];
  for (let i = 0; i < 17; i++) rig.update(pos, 0, false, 1);
  assert.ok(rig.flyover);
  rig.update(pos, 0, false, 1);
  assert.equal(rig.mode, 'first');
  rig.setMode('flyover'); rig.exitFlyover();
  assert.equal(rig.mode, 'first');
  assert.deepEqual(pos, [0, 0, 0]);
});

test('vertical drag orbits the third-person camera and stays above the player', () => {
  const { rig, camera, handlers, clicks } = make();
  for (let i = 0; i < 5; i++) rig.update([0, 0, 0], 0, false, 1);
  const height = camera.position.y;
  handlers.pointerdown(ev(0, 0)); handlers.pointermove(ev(0, 60)); handlers.pointerup(ev(0, 60));
  rig.update([0, 0, 0], 0, false, 1);
  assert.ok(camera.position.y > height, 'dragging down raises the camera');
  handlers.pointerdown(ev(0, 0)); handlers.pointermove(ev(0, -5000)); handlers.pointerup(ev(0, -5000));
  rig.update([0, 0, 0], 0, false, 1);
  assert.ok(camera.position.y > rig.focus.y, 'camera never orbits below the player');
  rig.keyboardLook(0, -50); rig.update([0, 0, 0], 0, false, 1);
  assert.ok(camera.position.y > rig.focus.y, 'arrow keys share the same limit');
  assert.equal(clicks.length, 0, 'drags are not clicks');
});

test('pitch clamps; drag pitches in first person; click works otherwise', () => {
  const { rig, handlers, clicks } = make();
  rig.keyboardLook(0, 10);
  assert.ok(rig.pitch < 1.3 && rig.pitch > 0);
  rig.keyboardLook(0, -50);
  assert.ok(rig.pitch > -1.3);
  rig.setMode('first'); rig.pitch = 0;
  handlers.pointerdown(ev(0, 0)); handlers.pointermove(ev(0, 20)); handlers.pointerup(ev(0, 20));
  assert.ok(rig.pitch < 0);
  handlers.pointerdown(ev(5, 5)); handlers.pointerup(ev(5, 5));
  assert.equal(clicks.length, 1);
});

test('WASD takes over the flyover as a free bird’s-eye camera that stays until exit', () => {
  const { rig, camera, handlers } = make();
  rig.setMode('flyover');
  rig.update([0, 0, 0], 0, false, 2);
  rig.fly(1, 0, 0, 0.5);
  assert.ok(rig.free, 'first input switches to free flight');
  const start = rig.free.position.clone(), yaw = rig.free.yaw;
  rig.fly(1, 0, 0, 1); rig.update([0, 0, 0], 0, false, 1);
  const moved = camera.position.clone().sub(start);
  assert.ok(Math.abs(Math.atan2(moved.x, moved.z) - yaw) < 1e-6 && moved.length() > 1, 'W flies forward along the view');
  assert.ok(camera.getWorldDirection(new THREE.Vector3()).y < -0.5, 'looks down at the forest');
  for (let i = 0; i < 30; i++) rig.update([0, 0, 0], 0, false, 1);
  assert.ok(rig.flyover, 'free flight has no 18 s limit');
  handlers.wheel({ deltaY: 100, deltaMode: 0, preventDefault() {} });
  assert.ok(rig.free.position.y > start.y, 'wheel raises the camera');
  rig.fly(1, 1, 0, 1000, 1000);
  assert.ok(Math.abs(rig.free.position.x) <= 32 && Math.abs(rig.free.position.z) <= 32 && rig.free.position.y <= 24, 'stays over the map');
  rig.exitFlyover(); assert.equal(rig.mode, 'third');
  rig.setMode('flyover'); assert.equal(rig.free, null, 'next flyover starts on the scripted path again');
});
