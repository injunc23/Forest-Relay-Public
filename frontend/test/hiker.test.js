import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { NPC } from '../src/npc/NPC.js';

function colors(npc) {
  const hex = [];
  npc.character.group.traverse(object => {
    if (object.material?.color) hex.push(object.material.color.getHex());
  });
  return hex;
}

test('hiker has an independent rig and distinct coat', () => {
  const scene = new THREE.Scene();
  const ranger = new NPC(scene, { x: 0, z: 0 });
  const hiker = new NPC(scene, { x: -3, z: -7 }, { coat: 0x91572f });
  assert.notDeepEqual(colors(hiker), colors(ranger));
  hiker.update([0, 0, 0], 1, false);
  assert.deepEqual(ranger.position, [0, 0, 0]);
});
