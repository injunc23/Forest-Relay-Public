import * as THREE from 'three';
import { driftwoodPosition, riverCenter } from './riverTerrain.js';

function riverStrip(river, bands, extent) {
  const positions = [];
  const uv = [];
  const indices = [];
  const columns = extent * 4 + 1;
  for (let column = 0; column < columns; column++) {
    const x = -extent + column / 2;
    const center = riverCenter(river, x);
    for (const [row, [offset, height]] of bands.entries()) {
      positions.push(x, height, center + offset);
      uv.push(column / (columns - 1), row / (bands.length - 1));
      if (column < columns - 1 && row < bands.length - 1) {
        const i = column * bands.length + row;
        indices.push(i, i + 1, i + bands.length, i + bands.length, i + 1, i + bands.length + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function waterMaterial(currentSpeed) {
  return new THREE.ShaderMaterial({
    fog: true,
    transparent: true,
    depthWrite: false,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      time: { value: 0 },
      currentSpeed: { value: currentSpeed },
      deep: { value: new THREE.Color(0x32676a) },
      shallow: { value: new THREE.Color(0x729789) },
      glint: { value: new THREE.Color(0xa9cec1) },
    }]),
    vertexShader: `
      varying vec2 worldXZ;
      varying float across;
      #include <fog_pars_vertex>
      void main() {
        worldXZ = position.xz;
        across = uv.y;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform float time, currentSpeed;
      uniform vec3 deep, shallow, glint;
      varying vec2 worldXZ;
      varying float across;
      #include <fog_pars_fragment>
      void main() {
        float bank = min(across, 1.0 - across);
        vec3 color = mix(shallow, deep, smoothstep(0.015, 0.26, bank));
        vec2 p = worldXZ - vec2(time * currentSpeed, 0.0);
        float ripple = sin(p.x * 2.2 + p.y * 12.0 + 1.5 * sin(p.y * 3.0));
        float glints = smoothstep(0.93, 1.0, ripple) *
          smoothstep(0.28, 0.97, sin(p.x * 0.81 - p.y * 2.8));
        float foam = (1.0 - smoothstep(0.007, 0.025, bank)) *
          smoothstep(-0.25, 0.85, sin(p.x * 4.2 + across * 15.0));
        gl_FragColor = vec4(mix(color, glint, glints * 0.21 + foam * 0.49), 0.89);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
  });
}

export function createRiver(scene, river) {
  const { halfWidth: width, waterLevel, driftwood, landing, gaugeCollision } = river;
  const material = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, ...extra });
  function mesh(geometry, surface, x, y, z, parent = scene) {
    const item = new THREE.Mesh(geometry, surface);
    item.position.set(x, y, z);
    item.castShadow = true;
    item.receiveShadow = true;
    parent.add(item);
    return item;
  }
  const water = mesh(riverStrip(river, [[-width, waterLevel], [width, waterLevel]], 80),
    waterMaterial(river.currentSpeed), 0, 0, 0);
  water.castShadow = false;
  water.receiveShadow = false;

  const wood = material(0x806344);
  const darkWood = material(0x4e3e2e);
  const cutWood = material(0xbc9865);
  const drift = new THREE.Group();
  scene.add(drift);
  const log = mesh(new THREE.CylinderGeometry(driftwood.radius, driftwood.radius, driftwood.length, 10),
    [darkWood, cutWood, cutWood], 0, 0, 0, drift);
  log.rotation.z = Math.PI / 2;
  const branch = mesh(new THREE.CylinderGeometry(0.075, 0.095, 0.42, 6), wood, -0.46, 0.16, 0, drift);
  branch.rotation.z = -0.6;
  const pouch = new THREE.Group();
  drift.add(pouch);
  mesh(new THREE.BoxGeometry(0.31, 0.22, 0.24), material(0xa56741), 0, 0.33, 0, pouch);
  mesh(new THREE.BoxGeometry(0.065, 0.234, 0.25), cutWood, 0, 0.34, 0, pouch);

  const markerGeometry = new THREE.OctahedronGeometry(0.15);
  const markerSurface = material(0xffd57a, { emissive: 0x9c631d });
  const pouchMarker = mesh(markerGeometry, markerSurface, 0, 0.76, 0, pouch);
  const gauges = new Map();
  for (const gauge of river.gauges) {
    const bankSide = gauge.z < riverCenter(river, gauge.x) ? -1 : 1;
    const faceZ = gauge.z + bankSide * (gaugeCollision.depth / 2 + 0.004);
    for (const tick of [-1, 0, 1]) {
      const mark = mesh(new THREE.PlaneGeometry(0.18 - 0.04 * Math.abs(tick), 0.018), darkWood,
        gauge.x, gaugeCollision.height - 0.15 + tick * 0.065, faceZ);
      mark.rotation.y = bankSide < 0 ? Math.PI : 0;
      mark.castShadow = false;
    }
    gauges.set(gauge.id, mesh(markerGeometry, markerSurface, gauge.x, 1.17, gauge.z));
  }
  const landingMarker = mesh(markerGeometry, markerSurface, landing.x, landing.height + 1.1, landing.z);

  return {
    update(time, quest) {
      const { x, z } = driftwoodPosition(river, time);
      const slope = riverCenter(river, x + 0.1) - riverCenter(river, x - 0.1);
      drift.position.set(x, waterLevel + driftwood.heightAboveWater + Math.sin(time * 2.2) * 0.018, z);
      drift.rotation.set(Math.sin(time * 2) * 0.09, -Math.atan2(slope, 0.2), Math.sin(time * 1.3) * 0.04);
      water.material.uniforms.time.value = time;
      pouch.visible = landingMarker.visible = quest.stage === 'recover';
      pouchMarker.rotation.y = time * 1.6;
      landingMarker.rotation.y = time * 1.6;
      for (const [id, marker] of gauges) {
        marker.visible = quest.stage === 'survey' && !quest.surveyed.has(id);
        marker.rotation.y = time * 1.6;
        marker.position.y = 1.17 + Math.sin(time * 2.1) * 0.07;
      }
      return { x, z };
    },
  };
}
