import * as THREE from 'three';
import forestMesh from '../../../shared/forest_mesh.json' with { type: 'json' };

const walkableKinds = new Set(['ground', 'bridge', 'landing', 'log', 'rock']);

export function createCollisionMeshes(scene, river) {
  const material = (color, options) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, ...options });
  const bark = material(0x55402f, { flatShading: true });
  const wood = material(0x806344);
  const stone = [0x7d8277, 0x696f66].map(color => material(color, { flatShading: true }));
  const ground = material(0xffffff, { vertexColors: true });
  const soil = new THREE.Color(0x766b4e);
  const gravel = new THREE.Color(0x878274);
  const grass = new THREE.Color(0x566549);
  const materials = {
    ground, tree: bark, landmark: material(0x72533a, { flatShading: true }),
    gauge: material(0xbc9865), guardrail: material(0x4e3e2e), bridge: wood, landing: wood,
    log: [bark, material(0xc09a66, { flatShading: true })],
  };
  const walkable = [];
  const trunks = [];
  const bounds = new THREE.Box3();
  const center = new THREE.Vector3();
  let rock = 0;
  for (const { kind, vertices, triangles } of forestMesh.parts) {
    if (kind === 'ranger') continue;
    if (kind === 'ground') center.set(0, 0, 0);
    else bounds.setFromArray(vertices).getCenter(center);
    const positions = vertices.slice();
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] -= center.x;
      positions[i + 2] -= center.z;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (kind === 'ground') {
      const colors = [];
      for (let i = 1; i < vertices.length; i += 3) {
        const y = vertices[i];
        const color = y < river.waterLevel ? soil : y < 0 ? gravel : grass;
        color.toArray(colors, colors.length);
      }
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    }
    if (kind === 'log') {
      const barkFaces = [];
      const capFaces = [];
      for (let i = 0; i < triangles.length; i += 3) {
        const face = triangles.slice(i, i + 3);
        const [a, b, c] = face.map(index => vertices[index * 3]);
        const group = a === b && b === c ? capFaces : barkFaces;
        group.push(...face);
      }
      geometry.setIndex([...barkFaces, ...capFaces]);
      geometry.addGroup(0, barkFaces.length, 0);
      geometry.addGroup(barkFaces.length, capFaces.length, 1);
    } else {
      geometry.setIndex(triangles);
    }
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, kind === 'rock' ? stone[rock++ % stone.length] : materials[kind]);
    mesh.position.set(center.x, 0, center.z);
    mesh.castShadow = kind !== 'ground';
    mesh.receiveShadow = true;
    scene.add(mesh);
    if (walkableKinds.has(kind)) walkable.push(mesh);
    if (kind === 'landmark' || kind === 'tree') trunks.push(mesh);
  }
  return { walkable, trunks };
}
