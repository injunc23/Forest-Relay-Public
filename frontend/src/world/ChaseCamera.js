import * as THREE from 'three';
import world from '../../../shared/world.json' with { type: 'json' };
import { riverCenter } from './riverTerrain.js';

const MAX_PITCH = 1.2;
const FLYOVER_SECONDS = 18;
const clampPitch = (p, mode = 'first') =>
  mode === 'first' ? Math.max(-MAX_PITCH, Math.min(MAX_PITCH, p)) : Math.max(-0.45, Math.min(1, p));

const flyPath = (() => {
  const points = [];
  for (let i = 0; i <= 12; i++) {
    const x = -26 + i * 52 / 12;
    const z = riverCenter(world.river, x) + Math.max(0, 9 - 3 * i);
    points.push(new THREE.Vector3(x, 7 - 2.5 * Math.sin(i / 12 * Math.PI), z));
  }
  return new THREE.CatmullRomCurve3(points);
})();

export class ChaseCamera {
  heading = 0;
  pitch = 0;
  mode = 'third';
  distance = 5.6;
  flyTime = 0;
  priorMode = 'third';
  idle = 0;
  manuallyAimed = false;

  constructor(camera, canvas, collision, onClick) {
    this.camera = camera;
    this.baseFov = this.firstFov = camera.fov;
    this.collision = collision;
    this.target = new THREE.Vector3(0, 1.25, 0);
    this.focus = this.target.clone();
    this.desired = new THREE.Vector3();
    this.ahead = new THREE.Vector3();
    let pointer = null;

    canvas.addEventListener('wheel', event => {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
      const amount = Math.max(-1, Math.min(1, pixels / 100));
      if (this.flyover) this.fly(0, 0, 0, 0, amount * 1.5);
      else this.zoomBy(amount);
    }, { passive: false });

    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || pointer !== null) return;
      const { pointerId: id, clientX: x, clientY: y } = event;
      pointer = { id, x, y, lastX: x, lastY: y, dragged: false };
      canvas.setPointerCapture(pointer.id);
    });
    canvas.addEventListener('pointermove', event => {
      if (event.pointerId !== pointer?.id) return;
      const delta = event.clientX - pointer.lastX;
      const dy = event.clientY - pointer.lastY;
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      pointer.dragged ||= Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= 6;
      if (!pointer.dragged) return;
      if (this.flyover) {
        this.fly(0, 0, -delta * 0.006, 0);
        return;
      }
      this.heading -= delta * 0.006;
      this.heading = Math.atan2(Math.sin(this.heading), Math.cos(this.heading));
      this.pitch = clampPitch(this.pitch + (this.mode === 'first' ? -dy : dy) * 0.004, this.mode);
      this.manuallyAimed = true;
    });
    canvas.addEventListener('pointerup', event => {
      if (event.pointerId !== pointer?.id) return;
      const clicked = !pointer.dragged && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 6;
      pointer = null;
      if (clicked && !this.flyover) onClick?.(event);
    });
    canvas.addEventListener('lostpointercapture', event => {
      if (event.pointerId === pointer?.id) pointer = null;
    });
  }

  get flyover() { return this.mode === 'flyover'; }

  setMode(mode) {
    if (!['first', 'third', 'flyover'].includes(mode) || mode === this.mode) return;
    if (mode === 'flyover') {
      this.priorMode = this.mode;
      this.flyTime = 0;
      this.free = null;
    }
    this.mode = mode;
    this.updateLens();
  }

  exitFlyover() {
    if (this.flyover) this.setMode(this.priorMode);
  }

  zoomBy(amount) {
    if (this.flyover || !Number.isFinite(amount)) return;
    if (this.mode === 'first') {
      this.firstFov = Math.max(25, Math.min(this.baseFov, this.firstFov + amount * 5));
    } else {
      const from = amount < 0 ? Math.min(this.distance, this.shown ?? this.distance) : this.distance;
      this.distance = Math.max(2, Math.min(12, from + amount));
    }
    this.updateLens();
  }

  updateLens() {
    this.camera.fov = this.mode === 'first' ? this.firstFov : this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  fly(forward, right, turn, dt, climb = 0) {
    if (!this.flyover) return;
    if (!this.free) {
      const look = this.camera.getWorldDirection(new THREE.Vector3());
      this.free = { position: this.camera.position.clone(), yaw: Math.atan2(look.x, look.z) };
      this.free.position.y = Math.max(this.free.position.y, 8);
    }
    const { position } = this.free;
    const speed = 4 + position.y * 0.8;
    this.free.yaw += turn;
    const { yaw } = this.free;
    position.x += (Math.sin(yaw) * forward - Math.cos(yaw) * right) * speed * dt;
    position.z += (Math.cos(yaw) * forward + Math.sin(yaw) * right) * speed * dt;
    position.x = Math.max(-32, Math.min(32, position.x));
    position.z = Math.max(-32, Math.min(32, position.z));
    position.y = Math.max(4, Math.min(24, position.y + climb));
  }

  keyboardLook(yawDelta = 0, pitchDelta = 0) {
    if (this.flyover) return;
    this.heading = Math.atan2(Math.sin(this.heading + yawDelta), Math.cos(this.heading + yawDelta));
    this.pitch = clampPitch(this.pitch + pitchDelta, this.mode);
    this.manuallyAimed = true;
  }

  update(position, facing, moving, dt) {
    if (this.flyover && this.free) {
      this.camera.position.copy(this.free.position);
      this.ahead.set(Math.sin(this.free.yaw), -1.2, Math.cos(this.free.yaw)).add(this.free.position);
      this.camera.lookAt(this.ahead);
      return;
    }
    if (this.flyover) {
      this.flyTime += dt;
      if (this.flyTime >= FLYOVER_SECONDS) this.exitFlyover();
      else {
        const u = this.flyTime / FLYOVER_SECONDS;
        flyPath.getPointAt(u, this.camera.position);
        flyPath.getPointAt(Math.min(1, u + 0.04), this.ahead);
        this.ahead.y -= 3;
        this.camera.lookAt(this.ahead);
        return;
      }
    }
    this.idle = moving ? 0 : this.idle + dt;
    // Follow the player's facing only at rest to avoid steering feedback
    if (moving) this.manuallyAimed = false;
    if (this.idle > 0.85 && !this.manuallyAimed) {
      const turn = facing - this.heading;
      this.heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-3 * dt));
    }
    if (this.mode === 'first') {
      this.focus.set(position[0], position[1] + 1.55, position[2]);
      this.target.copy(this.focus);
      const c = Math.cos(this.pitch);
      this.camera.position.copy(this.focus);
      this.camera.lookAt(this.focus.x + Math.sin(this.heading) * c, this.focus.y + Math.sin(this.pitch),
        this.focus.z + Math.cos(this.heading) * c);
      return;
    }
    this.pitch = clampPitch(this.pitch, 'third');
    this.target.set(position[0], position[1] + 1.27, position[2]);
    this.focus.lerp(this.target, 1 - Math.exp(-9 * dt));
    const cp = Math.cos(this.pitch);
    this.desired.set(-Math.sin(this.heading) * this.distance * cp,
      this.distance * (3.15 / 5.6 + Math.sin(this.pitch)), -Math.cos(this.heading) * this.distance * cp).add(this.focus);
    // Delay the pullback so grazing a rock edge doesn't shake view.
    const allowed = this.distance * this.collision.cameraFraction(this.focus, this.desired);
    const shown = this.shown ?? allowed;
    this.clearFor = allowed < shown - 0.01 ? 0 : (this.clearFor ?? 1) + dt;
    const rate = allowed < shown ? 25 : this.clearFor > 0.3 ? 4 : 0;
    this.shown = shown + (allowed - shown) * (1 - Math.exp(-rate * dt));
    this.camera.position.lerpVectors(this.focus, this.desired, this.shown / this.distance);
    this.crowded = this.camera.position.distanceTo(this.focus) < 0.6;
    if (this.crowded) {
      this.ahead.set(Math.sin(this.heading), 0, Math.cos(this.heading)).add(this.camera.position);
      this.camera.lookAt(this.ahead);
    } else this.camera.lookAt(this.focus);
  }
}
