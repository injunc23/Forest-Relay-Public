import test from 'node:test';
import assert from 'node:assert/strict';
import { Input } from '../src/character/Input.js';

function keyboard() {
  const target = new EventTarget();
  const input = new Input(target);
  const press = (code, eventTarget) => {
    const event = new Event('keydown', { cancelable: true });
    Object.assign(event, { code });
    Object.defineProperty(event, 'target', { value: eventTarget });
    target.dispatchEvent(event);
    return event;
  };
  return { input, press };
}

test('camera keys, held-key clearing, and native button activation', () => {
  const { input, press } = keyboard();
  const key = (code, tagName = 'CANVAS') => press(code, { tagName });
  assert.equal(key('KeyC').defaultPrevented, true);
  assert.equal(input.consume('KeyC'), true);
  key('KeyW');
  input.clear();
  assert.equal(input.movement(0, 0, 4).desiredSpeed, 0);
  assert.equal(key('Space', 'BUTTON').defaultPrevented, false);
  assert.equal(key('KeyE', 'BUTTON').defaultPrevented, true);
  assert.equal(key('Escape', 'SELECT').defaultPrevented, true);
  assert.equal(key('ArrowDown', 'SELECT').defaultPrevented, false);
});

test('IsaacLab shortcut works with the volume slider focused', () => {
  const { input, press } = keyboard();
  const key = (code, type) => press(code, { tagName: 'INPUT', type });
  assert.equal(key('KeyT', 'text').defaultPrevented, false);
  assert.equal(key('ArrowRight', 'range').defaultPrevented, false);
  assert.equal(key('KeyT', 'range').defaultPrevented, true);
  assert.equal(input.consume('KeyT'), true);
});
