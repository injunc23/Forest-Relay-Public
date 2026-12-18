const ARRIVAL_RADIUS = 0.3;
const SETTLE_SECONDS = 0.5;
const STALL_REPLAN_SECONDS = 0.75;
const STALL_FAIL_SECONDS = 3;
const ROUTE_TIMEOUT_SECONDS = 90;
const ACK_TIMEOUT_SECONDS = 5;
const MAX_REPLANS = 8;

const flatDistance = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export class ObjectiveNavigation {
  state = 'idle';
  message = '';

  constructor(collision, speed) {
    this.collision = collision;
    this.speed = speed;
  }

  get active() {
    return this.state === 'pending' || this.state === 'moving';
  }

  cancel(message = 'Route cancelled.') {
    this.state = 'cancelled';
    this.message = message;
    this.path = null;
  }

  fail(message) {
    this.state = 'failed';
    this.message = message;
    this.path = null;
  }

  start(goal, mode, position, model) {
    this.goal = goal;
    this.mode = mode;
    this.elapsed = 0;
    this.stalled = 0;
    this.settled = 0;
    this.last = [...position];
    this.index = 0;
    this.replans = 0;
    this.recheck = 0;
    if (!goal) {
      this.fail('No destination for this task.');
    } else if (mode === 'LOCAL') {
      this.path = this.collision.route(position, goal.position);
      if (!this.path) {
        this.fail('No dry route. Try moving closer on foot.');
        return;
      }
      this.state = 'moving';
      this.message = `Walking to ${goal.name}.`;
    } else if (!model || model.acceptsGoals === false || mode !== 'GPC_LEARNED') {
      this.fail('Switch to keyboard control to use the scripted route.');
    } else if (model.setGoal(goal.position[0], goal.position[2])) {
      this.state = 'pending';
      this.message = 'Waiting for IsaacLab.';
    } else {
      this.fail('The controller could not accept the destination.');
    }
  }

  update(position, dt, mode, model) {
    if (!this.active) return null;
    if (mode !== this.mode) {
      this.cancel('Control mode changed; route cancelled.');
      return null;
    }
    this.elapsed += dt;
    if (mode !== 'LOCAL' && model?.goalError) {
      this.fail(model.goalError);
      return null;
    }
    if (this.state === 'pending') {
      if (!model.goal || flatDistance(model.goal, this.goal.position) >= ARRIVAL_RADIUS) {
        if (this.elapsed > ACK_TIMEOUT_SECONDS) this.fail('The simulator did not accept the destination.');
        return null;
      }
      this.state = 'moving';
      this.message = `Walking to ${this.goal.name}.`;
    }

    const distance = flatDistance(position, this.goal.position);
    this.settled = distance < ARRIVAL_RADIUS ? this.settled + dt : 0;
    if (this.settled >= SETTLE_SECONDS) {
      this.state = 'arrived';
      this.message = `Reached ${this.goal.name}.`;
      return null;
    }

    const wasStalled = this.stalled;
    this.stalled += dt;
    if (flatDistance(position, this.last) > 0.08) {
      this.last = [...position];
      this.stalled = 0;
    }
    const stuck = wasStalled <= STALL_REPLAN_SECONDS && this.stalled > STALL_REPLAN_SECONDS;
    this.recheck += dt;
    if (mode === 'LOCAL' && (stuck || this.recheck > 0.5)) {
      this.recheck = 0;
      const next = this.path[this.index];
      if ((stuck || !this.collision.segment(position, next, 0)) && this.replans < MAX_REPLANS) {
        const path = this.collision.route(position, this.goal.position);
        if (path) {
          this.path = path;
          this.index = 0;
          this.replans++;
        }
      }
    }
    if ((this.stalled > STALL_FAIL_SECONDS && distance >= ARRIVAL_RADIUS) || this.elapsed > ROUTE_TIMEOUT_SECONDS) {
      this.fail('Route stalled or timed out. Try another route or move manually.');
      return null;
    }
    if (mode !== 'LOCAL') return null;

    // Check the next leg before cutting corners near the bridge rails
    const near = (point, radius) => flatDistance(position, point) < radius;
    while (this.index < this.path.length - 1 && (near(this.path[this.index], 0.12) ||
      (near(this.path[this.index], 0.6) && this.collision.segment(position, this.path[this.index + 1], 0)))) {
      this.index++;
    }
    const target = this.path[this.index];
    const isLast = this.index === this.path.length - 1;
    return {
      desiredHeading: Math.atan2(target[0] - position[0], target[2] - position[2]),
      desiredSpeed: isLast ? Math.min(this.speed, flatDistance(target, position) * 4) : this.speed,
      jump: false,
    };
  }
}
