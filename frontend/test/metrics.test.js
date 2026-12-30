import test from 'node:test';
import assert from 'node:assert/strict';
import { ControllerClient } from '../src/character/ControllerClient.js';
import { DebugUI } from '../src/ui/DebugUI.js';

test('round trip timings are bounded, labeled, and reset on disconnect', () => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    send() {}
    close() {}
  };
  try {
    const client = new ControllerClient('http://localhost');
    client.connect();
    client.socket.onmessage({ data: '{"type":"controller","controller":"synthetic"}' });
    assert.equal(client.status, 'CONNECTED');
    for (let i = 0; i < 125; i++) {
      client.ping();
      client.socket.onmessage({ data: '{"type":"pong"}' });
    }
    assert.equal(client.metrics.rtt.length, 120);
    assert.ok(client.metrics.rtt.every(ms => ms >= 0));

    const element = {};
    new DebugUI(element).update(1, {
      mode: 'LOCAL',
      model: { active: false, client },
      pose: { rootPosition: [0, 0, 0], rootRotation: [0, 0, 0, 1] },
      command: { desiredSpeed: 0, desiredHeading: 0 },
      displayGap: 0.12,
    });
    assert.match(element.textContent, /Round trip/);
    assert.match(element.textContent, /120/);
    assert.match(element.textContent, /0.120 m/);

    client.disconnect();
    assert.equal(client.metrics.rtt.length, 0);
  } finally {
    globalThis.WebSocket = original;
  }
});

test('pose delivery rate counts fresh packets from the active session', () => {
  const client = new ControllerClient();
  client.session = 1;
  client.recordPose({ session: 1, timestamp: 0.01 }, 100);
  client.recordPose({ session: 1, timestamp: 0.01 }, 170);
  client.recordPose({ session: 2, timestamp: 0.13 }, 220);
  client.recordPose({ session: 1, timestamp: 0.16 }, 300);
  client.recordPose({ session: 1, timestamp: 0.12 }, 360);
  client.recordPose({ session: 1, timestamp: 0.18 }, 500);
  assert.deepEqual(client.metrics.poseIntervals, [200, 200]);
  assert.equal(client.poseHz, 5);
  client.disconnect();
  assert.equal(client.poseHz, 0);
});
