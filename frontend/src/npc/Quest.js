const near = ([x, y, z], target, distance) =>
  Math.abs(y) < 1.4 && Math.hypot(x - target.x, z - target.z) <= distance;

const GAUGE_RANGE = 1.65;

export class Quest {
  stage = 'meet';
  surveyed = new Set();

  constructor(world) {
    this.world = world;
  }

  get collected() {
    return this.stage !== 'meet' && this.stage !== 'find';
  }

  get rangerHasTask() {
    return ['meet', 'return', 'surveyReturn', 'recoverReturn'].includes(this.stage);
  }

  get objective() {
    return {
      meet: 'Follow the trail to the ranger.',
      find: 'Find the amber seed beside the large pine.',
      return: 'Bring the amber seed back to the ranger.',
      survey: `Read both river gauges (${this.surveyed.size}/2).`,
      surveyReturn: 'Report the gauge readings to the ranger.',
      recover: 'Retrieve the field pouch from the drifting log. Watch from the south-bank landing.',
      recoverReturn: 'Bring the field pouch back to the ranger.',
      done: 'All three ranger tasks complete.',
    }[this.stage];
  }

  destination(collision) {
    let target = this.world.ranger, name = 'Ranger', range = 1.4;
    if (this.stage === 'done') return null;
    if (this.stage === 'find') { target = this.world.relic; name = 'Amber seed'; range = 1; }
    if (this.stage === 'survey') {
      target = this.world.river.gauges.find(g => !this.surveyed.has(g.id));
      if (!target) return null;
      name = target.name; range = 1;
    }
    if (this.stage === 'recover') { target = this.world.river.landing; name = 'Pouch lookout (wait for the log)'; range = 0; }
    for (const distance of [range, 0.7, 1.3]) {
      for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const position = [target.x + Math.sin(angle) * distance, 0, target.z + Math.cos(angle) * distance];
        if (collision.canStand(position)) { position[1] = collision.floor(position); return { name, position }; }
      }
    }
    return null;
  }

  target(position, log) {
    if (this.stage === 'find' && near(position, this.world.relic, 1.7)) return 'seed';
    if (this.stage === 'survey') {
      const gauge = this.world.river.gauges.find(item => !this.surveyed.has(item.id) && near(position, item, GAUGE_RANGE));
      if (gauge) return gauge.id;
    }
    if (this.stage === 'recover' && log && near(position, log, 2.65)) return 'pouch';
    if (near(position, this.world.ranger, 2.25)) return 'ranger';
    return null;
  }

  prompt(target) {
    const gauge = this.world.river.gauges.find(({ id }) => id === target);
    if (gauge) return `Read the ${gauge.name.toLowerCase()}`;
    return { seed: 'Pick up the amber seed', pouch: 'Retrieve the field pouch', ranger: 'Talk to the ranger' }[target];
  }

  interact(target) {
    if (target === 'seed' && this.stage === 'find') {
      this.stage = 'return';
      return 'Amber seed collected. Bring it back to the ranger.';
    }
    if (this.stage === 'survey' && !this.surveyed.has(target) && this.world.river.gauges.some(({ id }) => id === target)) {
      this.surveyed.add(target);
      if (this.surveyed.size === this.world.river.gauges.length) this.stage = 'surveyReturn';
      return `Gauge reading recorded. ${this.objective}`;
    }
    if (target === 'pouch' && this.stage === 'recover') {
      this.stage = 'recoverReturn';
      return 'Field pouch recovered. Bring it back to the ranger.';
    }
    if (target !== 'ranger') return null;
    switch (this.stage) {
      case 'meet':
        this.stage = 'find';
        return 'Can you find the amber seed near the large pine? Cross the footbridge and follow the trail. It glows by the roots.';
      case 'return':
        this.stage = 'survey';
        this.surveyed.clear();
        return 'You found it! Now read the river gauges. The upstream gauge is on this bank, west of the bridge. The downstream gauge is across the river to the east.';
      case 'surveyReturn':
        this.stage = 'recover';
        return 'My field pouch is on the drifting log. Wait at the south-bank landing, east of the bridge, and grab it when the log passes within reach.';
      case 'recoverReturn':
        this.stage = 'done';
        return 'You got the pouch back. Now I have my notes, the river readings, and a seed for the new grove. Thanks for the help.';
      case 'done':
        return 'The fieldwork is done. The forest is yours to explore.';
      default:
        return this.objective;
    }
  }
}
