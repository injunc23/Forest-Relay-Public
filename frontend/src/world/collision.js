import { walkableSurface } from './obstacleSurfaces.js';
import { riverCenter, terrainHeight } from './riverTerrain.js';

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function overlaps(x, z, radius, solid) {
  const dx = Math.abs(x - solid.x);
  const dz = Math.abs(z - solid.z);
  if (solid.radius !== undefined) return Math.hypot(dx, dz) < radius + solid.radius;
  return Math.hypot(Math.max(0, dx - solid.width / 2), Math.max(0, dz - solid.depth / 2)) < radius;
}

export function createCollision(world) {
  const { bridge, guardrail } = world.river;
  const fixed = [...world.trees.map(tree => ({ ...tree, height: tree.height * 0.54 })),
    { ...world.ranger, radius: 0.37, height: 1.65 },
    { ...world.relic, radius: 0.39, height: 0.15 },
    ...world.river.gauges.map(gauge => ({ ...gauge, ...world.river.gaugeCollision })),
    ...[-1, 1].map(side => ({
      x: bridge.x + side * (bridge.width / 2 - guardrail.inset),
      z: bridge.z,
      width: guardrail.width,
      depth: bridge.length * guardrail.lengthFraction,
      height: bridge.height + guardrail.height,
    }))];
  const solids = [...fixed, ...world.rocks, ...world.barriers];
  const { playerRadius: radius, bounds } = world;

  // The moving log blocks horizontal movement below its crest.
  const log = world.river.driftwood;
  const logTop = world.river.waterLevel + log.heightAboveWater + log.radius * 1.12;
  let drift = null;
  function setDriftwood(point) {
    const slope = (riverCenter(world.river, point.x + 0.1) - riverCenter(world.river, point.x - 0.1)) / 0.2;
    const n = Math.hypot(1, slope);
    drift = { x: point.x, z: point.z, ux: 1 / n, uz: slope / n };
  }
  function driftGap(x, z) {
    if (!drift) return { gap: Infinity };
    const t = clamp((x - drift.x) * drift.ux + (z - drift.z) * drift.uz, -log.length / 2, log.length / 2);
    const ox = x - drift.x - drift.ux * t;
    const oz = z - drift.z - drift.uz * t;
    const d = Math.hypot(ox, oz);
    const gap = d - log.radius * 1.12 - radius;
    return d > 1e-6 ? { gap, nx: ox / d, nz: oz / d } : { gap, nx: -drift.uz, nz: drift.ux };
  }

  function move(position, dx, dz) {
    const [x, y, z] = position;
    const start = y < logTop ? driftGap(x, z).gap : Infinity;
    function blocked(nx, nz) {
      const top = walkableSurface(world, nx, nz);
      const gap = y < logTop ? driftGap(nx, nz).gap : Infinity;
      return terrainHeight(world.river, nx, nz) > y + 0.20 ||
        (top > 0 && y < top - 1e-6) ||
        fixed.some(s => y < s.height - 1e-6 && overlaps(nx, nz, radius, s)) ||
        (gap < 0 && gap < start); // Moving out of the log is always allowed.
    }
    const nx = clamp(x + dx, -bounds + radius, bounds - radius);
    const nz = clamp(z + dz, -bounds + radius, bounds - radius);
    const safeX = blocked(nx, z) ? x : nx;
    return [safeX, y, blocked(safeX, nz) ? z : nz];
  }

  function pushOut(position) {
    if (position[1] >= logTop) return position;
    const { gap, nx, nz } = driftGap(position[0], position[2]);
    return gap < 0 ? move(position, nx * (0.01 - gap), nz * (0.01 - gap)) : position;
  }

  function floor([x, y, z]) {
    const top = walkableSurface(world, x, z);
    return fixed.reduce((height, s) =>
      s.height <= y + 1e-6 && overlaps(x, z, radius, s) ? Math.max(height, s.height) : height,
      top > 0 && top <= y + 1e-6 ? top : terrainHeight(world.river, x, z));
  }

  // Three stacked cones per tree.
  const inCanopy = (trees, x, y, z, pad) => trees.some(tree => {
    const h = tree.height, d = Math.hypot(x - tree.x, z - tree.z);
    if (d > h * 0.3 + pad) return false;
    for (let layer = 0; layer < 3; layer++) {
      const half = h * (0.42 - layer * 0.043) / 2, base = h * (0.54 + layer * 0.14) - half;
      const t = (y - base) / (2 * half);
      if (t >= -pad / (2 * half) && t <= 1 && d < h * (0.3 - layer * 0.062) * (1 - Math.max(0, t)) + pad) return true;
    }
    return false;
  });

  const cameraSolids = solids.slice(world.trees.length);
  const inTree = (tree, x, y, z, pad) => Math.hypot(x - tree.x, z - tree.z) < tree.radius + pad && y < tree.height * 0.54 ||
    inCanopy([tree], x, y, z, pad);
  const samples = (from, to, visit) => {
    const steps = Math.max(24, Math.ceil(from.distanceTo(to) / 0.1));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (visit(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t, i, steps)) return;
    }
  };

  // Keep the chase camera out of rocks, logs, rails and gauges. Trees only fade instead.
  function cameraFraction(from, to) {
    let fraction = 1;
    samples(from, to, (x, y, z, i, steps) => {
      if (i && cameraSolids.some(s => y < s.height && overlaps(x, z, 0.22, s))) {
        fraction = (i - 1) / steps;
        return true;
      }
    });
    return fraction;
  }

  function treesBetween(from, to) {
    const hit = new Set();
    samples(from, to, (x, y, z) => {
      world.trees.forEach((tree, index) => {
        if (inTree(tree, x, y, z, 0.35)) hit.add(index);
      });
    });
    return hit;
  }

  function canStand(position, clearance = 0.08) {
    if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return false;
    const [x, , z] = position;
    return Math.abs(x) <= bounds - radius && Math.abs(z) <= bounds - radius &&
      terrainHeight(world.river, x, z) >= 0 && !solids.some(s => overlaps(x, z, radius + clearance, s));
  }

  function segment(a, b, clearance = 0.08) {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.1);
    let p = [...a];
    for (let i = 1; i <= steps; i++) {
      const next = [a[0] + (b[0] - a[0]) * i / steps, 0, a[2] + (b[2] - a[2]) * i / steps];
      next[1] = terrainHeight(world.river, next[0], next[2]);
      if (!canStand(next, clearance)) return false;
      const moved = move(p, next[0] - p[0], next[2] - p[2]);
      if (Math.hypot(moved[0] - next[0], moved[2] - next[2]) > 0.001) return false;
      p = next;
    }
    return true;
  }

  // Search a 0.5 m grid for a dry walking route.
  function route(start, end) {
    if (!canStand(start, 0) || !canStand(end)) return null;
    const point = (x, z) => [x / 2, terrainHeight(world.river, x / 2, z / 2), z / 2];
    const key = (x, z) => `${x},${z}`;
    const sx = Math.round(start[0] * 2), sz = Math.round(start[2] * 2);
    const queue = [], parents = new Map();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const next = point(sx + dx, sz + dz);
        if (!canStand(next) || !segment(start, next, 0)) continue;
        queue.push([sx + dx, sz + dz]);
        parents.set(key(sx + dx, sz + dz), null);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const [x, z] = queue[i], p = point(x, z), id = key(x, z);
      if (Math.hypot(p[0] - end[0], p[2] - end[2]) < 0.8 && segment(p, end)) {
        const path = [[...end]];
        for (let k = id; k !== null; k = parents.get(k)) {
          const [px, pz] = k.split(',').map(Number);
          path.push(point(px, pz));
        }
        path.push([...start]);
        path.reverse();
        const smooth = [];
        for (let a = 0; a < path.length - 1;) {
          let b = a + 1;
          while (b + 1 < path.length && segment(path[a], path[b + 1])) b++;
          smooth.push(path[b]);
          a = b;
        }
        return smooth;
      }
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, nz = z + dz, nextId = key(nx, nz);
        if (parents.has(nextId) || !segment(p, point(nx, nz))) continue;
        parents.set(nextId, id);
        queue.push([nx, nz]);
      }
    }
    return null;
  }

  return { move, pushOut, setDriftwood, floor, cameraFraction, treesBetween, canStand, segment, route };
}
