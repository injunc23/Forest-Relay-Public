const PING_INTERVAL_MS = 1000;
export const POSE_TIMEOUT_MS = 1500;
export const RESET_TIMEOUT_MS = 5000;

export class ControllerClient extends EventTarget {
  status = 'DISCONNECTED';
  socket = null;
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
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.dispatchEvent(new Event('status'));
  }

  connect() {
    if (this.socket) return;
    clearTimeout(this.timer);
    this.setStatus('CONNECTING');
    const address = new URL(this.url, globalThis.location?.href);
    address.protocol = address.protocol.replace('http', 'ws');
    const socket = this.socket = new WebSocket(address);
    socket.onmessage = ({ data }) => {
      if (this.socket === socket) this.receive(JSON.parse(data));
    };
    socket.onclose = () => {
      if (this.socket === socket) this.reconnect();
    };
  }

  receive(message) {
    if (message.type === 'controller') {
      this.kind = message.controller;
      this.setStatus('CONNECTED');
      this.ping();
    } else if (message.type === 'pong') {
      this.record('rtt', performance.now() - this.pingedAt);
      this.timer = setTimeout(() => this.ping(), PING_INTERVAL_MS);
    } else {
      if (message.type === 'pose') this.recordPose(message);
      this.dispatchEvent(new CustomEvent('packet', { detail: message }));
    }
  }

  ping() {
    clearTimeout(this.timer);
    this.pingedAt = performance.now();
    this.socket.send(JSON.stringify({ type: 'ping' }));
  }

  send(packet) {
    if (this.status !== 'CONNECTED' || this.socket.readyState !== WebSocket.OPEN) return false;
    if (packet.type === 'reset') {
      this.session = packet.session;
      this.lastPose = null;
      this.metrics.poseIntervals.length = 0;
    }
    if (packet.type === 'stop' && packet.session === this.session) this.session = null;
    this.socket.send(JSON.stringify(packet));
    return true;
  }

  reconnect() {
    this.disconnect();
    this.timer = setTimeout(() => this.connect(), 1000);
  }

  // Closing the connection also ends its session on the server.
  disconnect() {
    clearTimeout(this.timer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.session = null;
    this.lastPose = null;
    this.metrics.rtt.length = this.metrics.poseIntervals.length = 0;
    this.setStatus('DISCONNECTED');
  }
}
