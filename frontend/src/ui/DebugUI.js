import { headingOf } from '../character/pose.js';

const METRIC_LABELS = { rtt: 'HTTP round trip', poseIntervals: 'Pose delivery interval' };
const CONTROLLER_NAMES = {
  LOCAL: 'Keyboard',
  SYNTHETIC: 'Synthetic',
  GPC_LEARNED: 'IsaacLab learned',
};

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[middle]) / 2;
  return `median ${median.toFixed(1)} ms, max ${sorted.at(-1).toFixed(1)} ms (n=${samples.length})`;
}

export class DebugUI {
  constructor(element) {
    this.element = element;
    this.refreshAt = 0;
  }

  update(time, { mode, model, pose, command, displayGap }) {
    if (time < this.refreshAt) return;
    this.refreshAt = time + 0.125;
    const position = pose.rootPosition.map(value => value.toFixed(2)).join(', ');
    const poseHz = model.active ? model.client.poseHz : 0;
    const physics = model.acceptsGoals;
    const joints = Object.keys(pose.joints ?? {}).length;
    const previous = model.previous?.pose;
    const speed = physics && previous
      ? Math.hypot(pose.rootPosition[0] - previous.rootPosition[0], pose.rootPosition[2] - previous.rootPosition[2]) /
        (pose.timestamp - previous.timestamp)
      : command.desiredSpeed;
    const heading = physics ? headingOf(pose.rootRotation) : command.desiredHeading;
    const angle = Math.atan2(Math.sin(heading), Math.cos(heading));
    this.element.textContent = [
      `Controller: ${CONTROLLER_NAMES[mode]}`,
      `Last sequence: ${model.lastSequence ?? '—'}`,
      `Fresh pose delivery: ${poseHz ? `${poseHz.toFixed(1)} Hz` : '—'}`,
      `Position:   ${position}`,
      `Speed:      ${speed.toFixed(1)} m/s`,
      `Heading:    ${angle.toFixed(2)} rad`,
      ...(joints ? [`Body rotations: ${joints}`] : []),
      ...Object.entries(model.client?.metrics ?? {})
        .filter(([, samples]) => samples.length)
        .map(([name, samples]) => `${METRIC_LABELS[name]}: ${summarize(samples)}`),
      ...(Number.isFinite(displayGap) ? [`Authoritative/display gap: ${displayGap.toFixed(3)} m`] : []),
    ].join('\n');
  }
}
