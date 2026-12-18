import * as THREE from 'three';
import soma from '../../../shared/soma23.json' with { type: 'json' };

const material = color => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });

function part(parent, geometry, surface, x, y, z) {
  const mesh = new THREE.Mesh(geometry, surface);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function segment(from, to, surface, width, depth) {
  const direction = to.position.clone();
  const length = direction.length();
  const mesh = part(from, new THREE.BoxGeometry(width, length + 0.015, depth), surface,
    direction.x / 2, direction.y / 2, direction.z / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
}

const validRotation = rotation => Array.isArray(rotation) && rotation.length === 4 &&
  rotation.every(Number.isFinite) && Math.hypot(...rotation) > 1e-6;

export class Character {
  constructor({ coat = 0xbb5d37, scarf = 0xf1bf65, hat = 0x513f2e } = {}) {
    this.group = new THREE.Group();
    const jacket = material(coat);
    const accent = material(scarf);
    const skin = material(0xcf9a70);
    const cloth = material(0x344449);
    const boots = material(hat);
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.joints = {};
    for (const [name, parent, offset] of soma.joints) {
      const joint = new THREE.Group();
      joint.name = name;
      joint.position.fromArray(offset);
      if (parent) this.joints[parent].add(joint);
      else {
        joint.position.y = soma.rootHeight;
        this.body.add(joint);
      }
      this.joints[name] = joint;
    }
    const { Hips, Spine1, Spine2, Chest, Neck1, Neck2, Head } = this.joints;
    this.blendRotation = new THREE.Quaternion();
    part(Hips, new THREE.BoxGeometry(0.31, 0.17, 0.24), cloth, 0, -0.035, 0);
    segment(Hips, Spine1, jacket, 0.30, 0.24);
    segment(Spine1, Spine2, jacket, 0.32, 0.24);
    segment(Spine2, Chest, jacket, 0.34, 0.24);
    part(Chest, new THREE.BoxGeometry(0.36, 0.29, 0.27), jacket, 0, 0.13, 0);
    part(Chest, new THREE.BoxGeometry(0.26, 0.23, 0.13), boots, 0, 0.12, -0.17);
    segment(Neck1, Neck2, accent, 0.17, 0.17);
    segment(Neck2, Head, skin, 0.11, 0.12);
    part(Head, new THREE.SphereGeometry(0.125, 12, 8), skin, 0, 0.066, 0.018);
    part(Head, new THREE.CylinderGeometry(0.16, 0.16, 0.033, 12), boots, 0, 0.14, 0.02);
    part(Head, new THREE.CylinderGeometry(0.09, 0.12, 0.085, 12), jacket, 0, 0.193, 0.012);
    for (const x of [-0.065, 0.065]) {
      part(Head, new THREE.SphereGeometry(0.013, 8, 6), boots, x, 0.082, 0.126);
    }

    for (const [side, direction] of [['Right', -1], ['Left', 1]]) {
      const shoulder = this.joints[side + 'Shoulder'];
      const arm = this.joints[side + 'Arm'];
      const forearm = this.joints[side + 'ForeArm'];
      const hand = this.joints[side + 'Hand'];
      const leg = this.joints[side + 'Leg'];
      const shin = this.joints[side + 'Shin'];
      const foot = this.joints[side + 'Foot'];
      const toe = this.joints[side + 'ToeBase'];
      segment(shoulder, arm, jacket, 0.115, 0.13);
      segment(arm, forearm, jacket, 0.13, 0.13);
      segment(forearm, hand, jacket, 0.11, 0.12);
      part(hand, new THREE.BoxGeometry(0.10, 0.083, 0.09), skin, 0.029 * direction, 0, 0);
      segment(leg, shin, cloth, 0.16, 0.18);
      segment(shin, foot, cloth, 0.14, 0.15);
      part(foot, new THREE.BoxGeometry(0.15, 0.12, 0.18), boots, 0, -0.003, 0.043);
      part(toe, new THREE.BoxGeometry(0.145, 0.026, 0.13), boots, 0, 0, 0.052);
    }
  }

  applyPose(pose, sample) {
    this.group.position.fromArray(pose.rootPosition);
    this.group.quaternion.fromArray(pose.rootRotation).normalize();
    const swing = pose.gait ?? 0;
    this.body.position.y = (pose.pelvisOffset ?? 0) + Math.abs(swing) * 0.035;
    for (const joint of Object.values(this.joints)) joint.quaternion.identity();
    this.joints.RightArm.rotation.set(swing * 0.48, 0, Math.PI / 2);
    this.joints.LeftArm.rotation.set(-swing * 0.48, 0, -Math.PI / 2);
    this.joints.RightLeg.rotation.x = -swing * 0.62;
    this.joints.LeftLeg.rotation.x = swing * 0.62;
    for (const [name, joint] of Object.entries(this.joints)) {  // Applies simulator joints when available.
      const rotation = pose.joints?.[name];
      if (!validRotation(rotation)) continue;
      joint.quaternion.fromArray(rotation).normalize();
      const previous = sample?.from.joints?.[name];
      if (validRotation(previous)) {
        this.blendRotation.copy(joint.quaternion);
        joint.quaternion.fromArray(previous).normalize().slerp(this.blendRotation, sample.alpha);
      }
    }
  }
}
