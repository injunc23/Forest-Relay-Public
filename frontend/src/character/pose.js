export function headingOf([x, y, z, w]) {
  return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
}

export function makePose(position, heading, verticalSpeed = 0, gait = 0) {
  return {
    rootPosition: position,
    rootRotation: [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)],
    verticalSpeed, gait, joints: {},
  };
}
