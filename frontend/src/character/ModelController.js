import { POSE_TIMEOUT_MS, RESET_TIMEOUT_MS } from './ControllerClient.js';

const INTERVAL = 1 / 30;
const MODES = {
  gpc_learned: 'GPC_LEARNED',
};
const finiteVector = (value, size) => Array.isArray(value) && value.length === size && value.every(Number.isFinite);

export class ModelController {
  session = 0;
  sequence = 0;
  active = false;
  mode = 'SYNTHETIC';

  constructor(client, now = () => performance.now() / 1000) {
    this.client = client;
    this.now = now;
    client.addEventListener('packet', ({ detail }) => this.receive(detail));
  }

  start(pose, mode = 'default') {
    const { rootPosition, rootRotation, verticalSpeed } = pose;
    const session = this.session + 1;
    if (!this.client.send({ type: 'reset', session, mode, rootPosition, rootRotation, verticalSpeed })) return false;
    this.session = session;
    this.active = true;
    this.mode = MODES[this.client.kind] ?? 'SYNTHETIC';
    this.latest = { ...pose, gait: 0 };
    this.sample = this.previous = null;
    this.lastPoseAt = this.now();
    this.sendAt = 0;
    this.jumpPending = false;
    this.error = null;
    this.goal = null;
    this.goalError = null;
    this.goalSequence = 0;
    return true;
  }

  stop() {
    this.active = false;
    this.goal = null;
    this.client.send({ type: 'stop', session: this.session });
  }

  get acceptsGoals() {
    return this.active && this.mode === 'GPC_LEARNED';
  }

  get lastSequence() {
    return this.sample?.pose.sequence ?? null;
  }

  setGoal(x, z) {
    if (!this.acceptsGoals) return false;
    const sequence = this.goalSequence + 1;
    if (!this.client.send({ type: 'goal', session: this.session, sequence, position: [x, z] })) return false;
    this.goalSequence = sequence;
    this.goal = null;
    this.goalError = null;
    return true;
  }

  receive(message) {
    if (!this.active || !message) return;
    if (message.type === 'error' && (message.session == null || message.session === this.session)) {
      this.error = message.message || 'Controller rejected the session.';
      return;
    }
    if (message.type === 'goal' && message.session === this.session && message.sequence === this.goalSequence) {
      if (finiteVector(message.position, 3)) this.goal = message.position;
      else this.goalError = message.message || 'Choose another destination.';
      return;
    }
    if (message.type !== 'pose' || message.session !== this.session ||
        !finiteVector(message.rootPosition, 3) || !finiteVector(message.rootRotation, 4) ||
        Math.hypot(...message.rootRotation) < 1e-6 || !Number.isFinite(message.timestamp) ||
        (this.sample && message.timestamp <= this.sample.pose.timestamp)) return;
    const now = this.now();
    this.mode = MODES[message.controller] ?? 'SYNTHETIC';
    this.lastPoseAt = now;
    this.previous = this.sample;
    this.sample = { pose: message, received: now };
    this.latest = message;
    if (message.goalError) {
      this.goal = null;
      this.goalError = message.goalError;
    }
  }

  update(_dt, command) {
    if (this.acceptsGoals) return this.latest;
    this.jumpPending ||= command.jump;
    const now = this.now();
    if (now >= this.sendAt - 0.002) {
      const heading = Math.atan2(Math.sin(command.desiredHeading), Math.cos(command.desiredHeading));
      if (this.client.send({ type: 'control', ...command, session: this.session, sequence: ++this.sequence,
        desiredHeading: heading, jump: this.jumpPending })) {
        this.jumpPending = false;
        this.sendAt = Math.max(this.sendAt + INTERVAL, now + INTERVAL / 2);
      }
    }
    return this.latest;
  }

  get expired() {
    const timeout = this.sample ? POSE_TIMEOUT_MS : RESET_TIMEOUT_MS;
    return (this.now() - this.lastPoseAt) * 1000 > timeout;
  }

  renderSample() {
    if (!this.sample || !this.previous) return null;
    const seconds = Math.max(INTERVAL, this.sample.received - this.previous.received);
    const alpha = Math.max(0, Math.min(1, (this.now() - this.sample.received) / seconds));
    return { from: this.previous.pose, to: this.sample.pose, alpha };
  }
}
