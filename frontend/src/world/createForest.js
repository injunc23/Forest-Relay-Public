import * as THREE from 'three';
import { createCollisionMeshes } from './createCollisionMeshes.js';
import { createRiver } from './createRiver.js';
import { onBridge, onLanding, terrainHeight } from './riverTerrain.js';

export function createForest(scene, world) {
  const mat = (color, options) => new THREE.MeshStandardMaterial({ color, roughness: 1, ...options });
  function mesh(geometry, surface, x, y, z, shadow = true) {
    const item = new THREE.Mesh(geometry, surface);
    item.position.set(x, y, z);
    item.castShadow = shadow;
    item.receiveShadow = true;
    scene.add(item);
    return item;
  }

  const river = createRiver(scene, world.river);
  const { walkable, trunks } = createCollisionMeshes(scene, world.river);

  const trail = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.006, -6),
    new THREE.Vector3(0, 0.006, 1),
    new THREE.Vector3(0.35, 0.006, 4.8),
    new THREE.Vector3(-1.5, 0.006, 8.3),
    new THREE.Vector3(-5.5, 0.006, 12.15),
  ]);
  const trailVertices = [];
  const trailIndices = [];
  let previousDry = false;
  for (let i = 0; i <= 55; i++) {
    const t = i / 55;
    const p = trail.getPoint(t);
    const direction = trail.getTangent(t);
    const width = 0.73 + Math.sin(i * 1.3) * 0.085 + Math.sin(i * 0.29) * 0.12;
    for (const side of [-1, 1]) {
      const x = p.x + direction.z * width * side;
      const z = p.z - direction.x * width * side;
      trailVertices.push(x, terrainHeight(world.river, x, z) + 0.012, z);
    }
    const dry = !onBridge(world.river, p.x, p.z) && terrainHeight(world.river, p.x, p.z) > -0.01;
    if (i > 0 && dry && previousDry) {
      const j = (i - 1) * 2;
      trailIndices.push(j, j + 2, j + 1, j + 1, j + 2, j + 3);
    }
    previousDry = dry;
  }
  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute('position', new THREE.Float32BufferAttribute(trailVertices, 3));
  trailGeometry.setIndex(trailIndices);
  trailGeometry.computeVertexNormals();
  mesh(trailGeometry, mat(0xa59068), 0, 0, 0, false);

  const greens = [0x253f33, 0x315444, 0x3e6350, 0x547257, 0x3b5a40].map(color => mat(color, { flatShading: true }));
  const canopyGeo = new THREE.ConeGeometry(1, 1, 7);
  const trees = world.trees.map(({ x, z, height }, i) => {
    const parts = [trunks[i]];
    for (let layer = 0; layer < 3; layer++) {
      const branch = mesh(canopyGeo, greens[(i + layer) % greens.length], x, height * (0.54 + layer * 0.14), z);
      const width = height * (0.3 - layer * 0.062);
      branch.scale.set(width, height * (0.42 - layer * 0.043), width);
      branch.rotation.y = i * 2.14 + layer * 0.6;
      parts.push(branch);
    }
    return parts;
  });
  // Use separate materials so one faded tree makes the others opaque
  const faded = new Map();
  function fadeTrees(indices) {
    for (const [i, original] of faded) if (!indices.has(i)) {
      trees[i].forEach((part, k) => { part.material.dispose(); part.material = original[k]; });
      faded.delete(i);
    }
    for (const i of indices) if (!faded.has(i)) {
      faded.set(i, trees[i].map(part => part.material));
      trees[i].forEach(part => {
        part.material = part.material.clone();
        Object.assign(part.material, { transparent: true, opacity: 0.25, depthWrite: false });
      });
    }
  }

  let seed = 41;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const tuft = new THREE.InstancedMesh(new THREE.ConeGeometry(0.14, 0.38, 4), mat(0xffffff), 520);
  const dummy = new THREE.Object3D();
  const grassColors = [0x61774c, 0x758557, 0x445c42, 0x88926a].map(color => new THREE.Color(color));
  const trailSamples = trail.getPoints(32);
  for (let i = 0; i < tuft.count;) {
    const x = (random() - 0.5) * 64;
    const z = (random() - 0.5) * 65;
    if (terrainHeight(world.river, x, z) < -0.01 || onBridge(world.river, x, z) ||
        onLanding(world.river, x, z, 0.25)) continue;
    if (trailSamples.some(p => Math.hypot(x - p.x, z - p.z) < 0.98)) continue;
    const size = 0.6 + random() * 1.1;
    dummy.position.set(x, size * 0.10, z);
    dummy.rotation.set(0, random() * Math.PI, 0.25);
    dummy.scale.set(size, size, size);
    dummy.updateMatrix();
    tuft.setMatrixAt(i, dummy.matrix);
    tuft.setColorAt(i++, grassColors[Math.floor(random() * grassColors.length)]);
  }
  tuft.receiveShadow = true;
  scene.add(tuft);

  const { x, z } = world.relic;
  mesh(new THREE.CylinderGeometry(0.31, 0.39, 0.15, 6), mat(0x696f66), x, 0.075, z);
  const relic = mesh(new THREE.OctahedronGeometry(0.27), mat(0xffcf79, {
    emissive: 0xe5a945, emissiveIntensity: 0.65, flatShading: true,
  }), x, 0.75, z, false);
  relic.scale.y = 1.45;
  const glow = new THREE.PointLight(0xffbb68, 3, 4);
  glow.position.set(x, 0.75, z);
  scene.add(glow);

  return {
    walkable,
    river,
    fadeTrees,
    update(time, collected) {
      relic.visible = glow.visible = !collected;
      relic.position.y = 0.68 + Math.sin(time * 2.5) * 0.12;
      relic.rotation.y = time * 1.05;
    },
  };
}
