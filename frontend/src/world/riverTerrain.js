export function riverCenter(river, x) {
  return river.waves.reduce((z, [amplitude, scale]) => z + amplitude * Math.sin(x / scale), 0);
}

// The channel speed applies to the character.
export function riverCurrent(river, x, y, z) {
  if (y >= river.waterLevel || !inRiver(river, x, z)) return [0, 0];
  const immersion = Math.min(1, (river.waterLevel - y) / (river.waterLevel + river.depth));
  const slope = river.waves.reduce((sum, [a, scale]) => sum + a / scale * Math.cos(x / scale), 0);
  const vx = river.currentSpeed * immersion / Math.hypot(1, slope);
  return [vx, vx * slope];
}

export function onBridge(river, x, z) {
  const bridge = river.bridge;
  return Math.abs(x - bridge.x) <= bridge.width / 2 &&
    Math.abs(z - bridge.z) <= bridge.length / 2 + bridge.rampLength;
}

export function inRiver(river, x, z) {
  return !onBridge(river, x, z) && !onLanding(river, x, z) &&
    Math.abs(z - riverCenter(river, x)) < river.halfWidth;
}

export function onLanding(river, x, z, margin = 0) {
  const { landing } = river;
  return Math.abs(x - landing.x) <= landing.width / 2 + margin &&
    Math.abs(z - landing.z) <= landing.depth / 2 + margin;
}

export function terrainHeight(river, x, z) {
  if (onLanding(river, x, z)) return river.landing.height;
  if (onBridge(river, x, z)) {
    const bridge = river.bridge;
    const ramp = Math.max(0, Math.abs(z - bridge.z) - bridge.length / 2);
    return bridge.height * (1 - ramp / bridge.rampLength);
  }
  const { halfWidth, bankWidth, waterLevel, depth } = river;
  const acrossBank = (Math.abs(z - riverCenter(river, x)) - halfWidth) / bankWidth;
  if (acrossBank >= 1) return 0;
  if (acrossBank >= 0) return waterLevel * (1 - acrossBank);
  return waterLevel + (waterLevel + depth) * Math.max(-1, acrossBank);
}

export function driftwoodPosition(river, time) {
  const { start, end, speed, initialOffset, swayAmplitude, swayFrequency } = river.driftwood;
  const length = end - start;
  const offset = (time * speed + initialOffset) % length;
  const x = start + (offset < 0 ? offset + length : offset);
  return { x, z: riverCenter(river, x) + Math.sin(x * swayFrequency) * swayAmplitude };
}
