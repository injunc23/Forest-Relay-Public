const INTERVAL = 1000 / 30;
export const POSE_TIMEOUT_MS = 1500;
export const RESET_TIMEOUT_MS = 5000;

export class ControllerClient extends EventTarget {
  status = 'DISCONNECTED';
  messages = [];
  session = null;
  lastPose = null;
  metrics = { rtt: [], poseIntervals: [] };

  record(name, value) {
    const samples = this.metrics[name];
    samples.push(value);
    if (samples.length > 120) samples.shift();
  }

  recordPose(pose, received = performance.now()) {
    if (this.session === null || pose.session !== this.session || !Number.isFinite(pose.timestamp)) return;
    if (this.lastPose) {
      if (pose.timestamp <= this.lastPose.timestamp) return;
      this.record('poseIntervals', received - this.lastPose.received);
    }
    this.lastPose = { timestamp: pose.timestamp, received };
  }

  get poseHz() {
    const intervals = this.metrics.poseIntervals.slice(-20);
    const elapsed = intervals.reduce((total, interval) => total + interval, 0);
    return elapsed > 0 ? 1000 * intervals.length / elapsed : 0;
  }

  constructor(url = '/api/controller') {
    super();
    this.url = url;
    const id = crypto.getRandomValues(new Uint8Array(16));
    this.id = Array.from(id, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.dispatchEvent(new Event('status'));
  }

  async request(run, messages) {
    const timeout = messages?.some(message => message.type === 'reset') ? RESET_TIMEOUT_MS : POSE_TIMEOUT_MS;
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(timeout)]);
    const options = messages ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: this.id, messages }),
    } : {};
    const started = performance.now();
    const response = await fetch(this.url, { ...options, signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`Controller returned HTTP ${response.status}`);
    const result = await response.json();
    if (!run.signal.aborted) this.record('rtt', performance.now() - started);
    return result;
  }

  async connect() {
    if (this.run) return;
    clearTimeout(this.timer);
    const run = this.run = new AbortController();
    this.setStatus('CONNECTING');
    try {
      const { controller } = await this.request(run);
      if (this.run !== run) return;
      this.kind = controller;
      this.setStatus('CONNECTED');
    } catch {
      if (this.run === run) this.reconnect();
    }
  }

  send(packet) {
    if (this.status !== 'CONNECTED') return false;
    if (packet.type === 'stop') this.messages = this.messages.filter(message => message.session !== packet.session);
    if (this.messages.length >= 16) return false;
    this.messages.push(packet);
    if (packet.type === 'reset') {
      this.session = packet.session;
      this.lastPose = null;
      this.metrics.poseIntervals.length = 0;
    }
    if (packet.type === 'stop' && packet.session === this.session) this.session = null;
    if (!this.polling) {
      this.polling = true;
      this.timer = setTimeout(() => this.poll(this.run), 0);
    }
    return true;
  }

  async poll(run) {
    const started = performance.now();
    try {
      const replies = await this.request(run, this.messages.splice(0));
      if (this.run !== run) return;
      for (const detail of replies) {
        if (detail.type === 'pose') this.recordPose(detail);
        this.dispatchEvent(new CustomEvent('packet', { detail }));
      }
      if (this.run !== run) return;
      if (this.session !== null || this.messages.length) {
        this.timer = setTimeout(() => this.poll(run), Math.max(0, INTERVAL - (performance.now() - started)));
      } else {
        this.polling = false;
      }
    } catch {
      if (this.run === run) this.reconnect();
    }
  }

  reconnect() {
    this.disconnect();
    this.timer = setTimeout(() => this.connect(), 1000);
  }

  release() {
    const stops = this.messages.filter(message => message.type === 'stop');
    if (this.session !== null) stops.push({ type: 'stop', session: this.session });
    this.disconnect();
    if (stops.length) {
      void fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: this.id, messages: stops }),
        keepalive: true,
      }).catch(() => {});
    }
  }

  disconnect() {
    clearTimeout(this.timer);
    this.run?.abort();
    this.run = null;
    this.polling = false;
    this.session = null;
    this.messages.length = 0;
    this.lastPose = null;
    this.metrics.rtt.length = this.metrics.poseIntervals.length = 0;
    this.setStatus('DISCONNECTED');
  }
}
