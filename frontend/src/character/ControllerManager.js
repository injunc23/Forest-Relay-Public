export class ControllerManager {
  constructor(local, model, client, initialPose, notify) {
    Object.assign(this, { local, model, pose: initialPose, notify });
    client.addEventListener('status', () => {
      if (client.status === 'DISCONNECTED' && model.active) {
        this.useLocal('Controller stopped. Keyboard movement resumed.');
      }
    });
  }

  get mode() {
    return this.model.active ? this.model.mode : 'LOCAL';
  }

  useLocal(message) {
    this.pose = this.model.latest;
    this.model.stop();
    this.local.resume(this.pose);
    if (message) this.notify(message);
  }

  togglePhysics() {
    if (this.model.active) {
      this.useLocal();
      return;
    }
    if (!this.model.start(this.pose, 'physics')) this.notify('IsaacLab is unavailable.');
  }

  update(dt, command) {
    if (this.model.active) {
      if (this.model.error) {
        this.useLocal(this.model.error);
      } else if (this.model.expired) {
        this.useLocal('The simulation paused. Keyboard movement resumed.');
      } else {
        this.pose = this.model.update(dt, command);
        return this.pose;
      }
    }
    this.pose = this.local.update(dt, command);
    return this.pose;
  }

  renderSample() {
    return this.model.active ? this.model.renderSample() : null;
  }
}
