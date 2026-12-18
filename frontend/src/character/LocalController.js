import { headingOf, makePose } from './pose.js';
import { onBridge, riverCurrent } from '../world/riverTerrain.js';

export class LocalController {
  constructor(collision, world, startPose = makePose(world.spawn, 0)) {
    this.collision = collision;
    this.world = world;
    this.resume(startPose);
  }

  resume(pose) {
    this.position = [...pose.rootPosition];
    this.heading = headingOf(pose.rootRotation);
    this.verticalSpeed = pose.verticalSpeed ?? 0;
    this.gait = pose.gait ?? 0;
    this.phase = 0;
  }

  update(dt, command) {
    // Substeps keep jumps and collisions stable at lower frame rates.
    const count = Math.max(1, Math.ceil(dt * 60));
    for (let i = 0; i < count; i++) this.step(dt / count, command, i === 0 && command.jump);
    return makePose(this.position, this.heading, this.verticalSpeed, this.gait);
  }

  step(dt, { desiredHeading, desiredSpeed }, jump) {
    if (desiredSpeed > 0) {
      const turn = desiredHeading - this.heading;
      const shortest = Math.atan2(Math.sin(turn), Math.cos(turn));
      this.heading += Math.sign(shortest) * Math.min(Math.abs(shortest), 13 * dt);
    }
    const start = this.position;
    const [x, y, z] = start;
    const { river } = this.world;
    if (jump && this.verticalSpeed <= 0 && y <= this.collision.floor(start) + 1e-6) {
      this.verticalSpeed = this.world.jumpSpeed;
    }
    const travel = desiredSpeed * dt;
    const [vx, vz] = riverCurrent(river, x, y, z);
    this.position = this.collision.move(start,
      Math.sin(desiredHeading) * travel + vx * dt, Math.cos(desiredHeading) * travel + vz * dt);
    this.position = this.collision.pushOut(this.position);
    const floor = this.collision.floor(this.position);
    const { bridge } = river;
    const followsRamp = floor < y && this.verticalSpeed <= 0 && onBridge(river, x, z) &&
      Math.abs(this.position[0] - bridge.x) <= bridge.width / 2 && y <= this.collision.floor(start) + 1e-6;
    this.verticalSpeed -= this.world.gravity * dt;
    const nextY = followsRamp ? floor : y + this.verticalSpeed * dt;
    if (nextY <= floor && this.verticalSpeed <= 0) this.verticalSpeed = 0;
    this.position[1] = Math.max(floor, nextY);
    const speed = dt > 0 ? Math.hypot(this.position[0] - x, this.position[2] - z) / dt : 0;
    this.phase = (this.phase + speed * 3.2 * dt) % (2 * Math.PI);
    const swing = nextY <= floor ? Math.sin(this.phase) * Math.min(1, speed / this.world.maxSpeed) : 0;
    this.gait += (swing - this.gait) * Math.min(1, dt * 18);
  }
}
