# Forest Relay controller protocol

The Python game process serves the frontend and `/api/controller` on the same HTTP origin. `GET /api/controller` reports the loaded controller in a JSON object such as `{"controller":"gpc_learned"}`. While simulating, the browser exchanges one request and response at a time at roughly 30 Hz.

Send a JSON body to `POST /api/controller` with a per-page `client` ID (32 lowercase hexadecimal digits) and a `messages` array of up to 16 ordered game messages. An empty array polls for the latest pose. The response is an array of goal acknowledgements, errors, and the latest pose when available. The browser ignores duplicate poses by timestamp. Each client has its own synthetic controller. GPC serves one active session, which ends on a stop message or after three seconds without a poll.

## Coordinates and units

- The Three.js world is right-handed. +Y is up, +Z is forward at rest, and the root is at the character's feet. Distances are in meters.
- World heading is radians about +Y. Heading 0 is +Z; +π/2 points +X. Camera-relative right at heading 0 points −X.
- Quaternions use **[x, y, z, w]**. The root rotation is in world space. Each named joint rotation is relative to its parent.

## Browser → controller

Start a session when switching to the simulator. Send the last local pose so the change does not return the player to spawn. `verticalSpeed` is optional and defaults to zero.

```json
{"type":"reset","session":1,"rootPosition":[1.2,0,4.1],"rootRotation":[0,0,0,1],"verticalSpeed":0}
```

A valid `session` is a positive JavaScript-safe integer that increases with each reset for a client. The first pose of a new session acknowledges the reset with sequence 0 unless it has already accepted a control. If the initial pose is out of bounds or overlaps a solid, the synthetic controller rejects the reset.

Use `"mode":"physics"` for IsaacLab waypoint control.

Send commands at about 30 Hz while the simulator is active. `move.forward` and `move.right` are camera-relative input axes in [−1, 1]. `desiredHeading` is the already resolved world direction for motion; `desiredSpeed` is in meters/second (0 to the maximum in `world.json`). Diagonal input does not increase the desired speed. The controller uses the heading and speed for movement and treats a zero input vector as idle. `jump` is true once per key press; the game latches it until the next tick. Commands with stale sequences or another session are ignored. After 300 ms without input the game stops applying movement, but gravity and pose updates continue.

```json
{"type":"control","session":1,"sequence":100,"move":{"forward":1,"right":0},"desiredSpeed":2,"desiredHeading":1.57,"jump":false}
```

When leaving the simulator, stop the session. The client may later start a higher numbered session.

```json
{"type":"stop","session":1}
```

In IsaacLab waypoint mode, the character waits for a goal. Send the waypoint as world X and Z coordinates in meters. Goal sequences increase independently of control sequences within a session. The reply echoes the session and sequence, with the accepted `position` as `[x,y,z]` or a `message` on failure. The accepted point may shift to clear an obstacle.

```json
{"type":"goal","session":1,"sequence":1,"position":[3.8,11.6]}
```

## Controller → browser

While the session is active, the simulator produces roughly 30 poses per second. `sequence` echoes the latest accepted command (or 0). `timestamp` is monotonic seconds since the client started its simulation; use differences to measure rate. `gait` is an optional signed animation hint in [−1, 1]. `verticalSpeed` lets local gravity resume smoothly on handoff. The frontend blends recent snapshots for rendering and uses the latest authoritative state for interaction and handoff.

```json
{"type":"pose","session":1,"sequence":100,"timestamp":12.345,"rootPosition":[1.2,0,4.1],"rootRotation":[0,0,0,1],"verticalSpeed":0,"gait":0.42,"joints":{}}
```

IsaacLab waypoint poses include `"controller": "gpc_learned"`. The learned target adapter uses goal messages for movement. Synthetic poses omit the field. `pelvisOffset` shifts the visual pelvis vertically in meters and defaults to zero. IsaacLab supplies a pelvis rotation relative to the root heading and the 22 parent-relative rotations named in [soma23.json](soma23.json):

```json
{"Hips":[0,0,0,1],"Spine1":[0,0,0,1],"LeftShin":[0,0,0,1]}
```

Invalid input can produce `{"type":"error","message":"..."}`. The browser returns to keyboard control on a session error, disconnect, or after 1.5 seconds without a fresh pose. A reset has up to 5 seconds to deliver its first pose.
