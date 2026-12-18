import * as THREE from 'three';
import { Character } from '../character/Character.js';
import { makePose } from '../character/pose.js';

export class NPC {
  constructor(scene, { x, z }, appearance = {}) {
    this.position = [x, 0, z];
    this.character = new Character({ coat: 0x3f6659, scarf: 0xf4d177, hat: 0x283b33, ...appearance });
    scene.add(this.character.group);

    const marker = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.125),
      new THREE.MeshStandardMaterial({ color: 0xffd279, emissive: 0xa56219 }),
    );
    marker.position.y = 2.23;
    this.character.group.add(marker);
    this.marker = marker;
  }

  update(player, time, showMarker) {
    const dx = player[0] - this.position[0];
    const dz = player[2] - this.position[2];
    this.character.applyPose(makePose(this.position, Math.atan2(dx, dz)));
    this.marker.visible = showMarker;
    this.marker.rotation.y = time * 1.2;
    this.marker.position.y = 2.23 + Math.sin(time * 2.4) * 0.12;
  }
}
