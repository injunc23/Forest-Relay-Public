import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Sound, riverLoudness, surfaceAt } from '../src/audio/Sound.js';
import { createCollision } from '../src/world/collision.js';
import { LocalController } from '../src/character/LocalController.js';
import { makePose } from '../src/character/pose.js';

const world = JSON.parse(readFileSync(new URL('../../shared/world.json', import.meta.url)));

test('river is loudest at the bank and silent far away; footsteps know the surface', () => {
  const { river } = world;
  assert.equal(riverLoudness(river, [0, 0, 0]), 1);
  assert.ok(riverLoudness(river, [0, 0, 6]) < 1 && riverLoudness(river, [0, 0, 6]) > 0);
  assert.equal(riverLoudness(river, [0, 0, 30]), 0);
  assert.equal(surfaceAt(world, [0, 0.56, 0]), 'wood');
  assert.equal(surfaceAt(world, [river.landing.x, river.landing.height, river.landing.z]), 'wood');
  assert.equal(surfaceAt(world, [-10, -0.2, Math.sin(-10 / 5.5) * 1.05 + Math.sin(-10 / 12) * 0.65]), 'water');
  assert.equal(surfaceAt(world, world.spawn), 'ground');
});

test('sound stays silent and safe before the first user gesture', () => {
  const sound = new Sound(world);
  sound.update(10, { rootPosition: [0, 0, 0], gait: 0.5, verticalSpeed: 3 });
  sound.play('pickup');
  sound.setMuted(true);
  assert.equal(sound.muted, true);
});

test('footsteps follow the walk cycle at 20 and 60 fps', () => {
  for (const fps of [60, 20]) {
    const local = new LocalController(createCollision(world), world, makePose([-8, 0, -8], Math.PI));
    const sound = new Sound(world);
    let steps = 0;
    Object.assign(sound, {
      ctx: { currentTime: 0 },
      river: { gain: { setTargetAtTime() {} } },
      step: () => steps++,
      tone() {},
      burst() {},
    });
    sound.wind = sound.river;
    const command = { desiredSpeed: world.maxSpeed, desiredHeading: Math.PI, jump: false };
    for (let t = 0; t < 2; t += 1 / fps) {
      sound.update(t, local.update(1 / fps, command));
    }
    assert.ok(steps >= 6 && steps <= 10, `${fps} fps gave ${steps} steps`);
  }
});

test('volume slider sets level, unmutes, and is remembered', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  try {
    const sound = new Sound(world);
    assert.equal(sound.volume, 0.8);
    sound.setMuted(true);
    assert.equal(sound.level, 0);
    sound.setVolume(0.35);
    assert.equal(sound.muted, false);
    assert.equal(sound.level, 0.35);
    sound.setVolume(7);
    assert.equal(sound.volume, 1);
    sound.setVolume('x');
    assert.equal(sound.volume, 0);
    sound.setVolume(0.5);
    assert.equal(new Sound(world).volume, 0.5, 'restored after reload');
  } finally {
    delete globalThis.localStorage;
  }
});

test('audio controls work when the browser blocks storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('Access denied', 'SecurityError'); },
  });
  try {
    const sound = new Sound(world);
    assert.equal(sound.level, 0.8);
    sound.setMuted(true);
    assert.equal(sound.level, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
