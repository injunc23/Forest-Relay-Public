import * as THREE from 'three';
import world from '../../shared/world.json';
import { makePose, headingOf } from './character/pose.js';
import { Character } from './character/Character.js';
import { ControllerManager } from './character/ControllerManager.js';
import { Input } from './character/Input.js';
import { LocalController } from './character/LocalController.js';
import { ModelController } from './character/ModelController.js';
import { ControllerClient } from './character/ControllerClient.js';
import { NPC } from './npc/NPC.js';
import { Quest } from './npc/Quest.js';
import { ObjectiveNavigation } from './npc/ObjectiveNavigation.js';
import { DebugUI } from './ui/DebugUI.js';
import { Sound } from './audio/Sound.js';
import { ChaseCamera } from './world/ChaseCamera.js';
import { createCollision } from './world/collision.js';
import { createForest } from './world/createForest.js';
import './style.css';

const el = id => document.getElementById(id);
const mix = (a, b, t) => a + (b - a) * t;
const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'];
const LOOK_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
const PICKUPS = new Set(['seed', 'pouch', 'upstream', 'downstream']);

function createRenderer(scene) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  scene.background = new THREE.Color(0xa9bca7);
  scene.fog = new THREE.FogExp2(0xa9bca7, 0.045);
  const ambient = new THREE.HemisphereLight(0xfff1c9, 0x69736b, 1.85);
  const sunlight = new THREE.DirectionalLight(0xffe3b2, 2.1);
  sunlight.position.set(-10, 17, 0);
  sunlight.target.position.set(0, 0, 7);
  sunlight.castShadow = true;
  sunlight.shadow.mapSize.set(2048, 2048);
  Object.assign(sunlight.shadow.camera, { left: -36, right: 36, bottom: -36, top: 36, near: 0.5, far: 66 });
  sunlight.shadow.camera.updateProjectionMatrix();
  sunlight.shadow.normalBias = 0.04;
  scene.add(ambient, sunlight, sunlight.target);
  return renderer;
}

function createWaypointMarker(scene) {
  const marker = new THREE.Mesh(
    new THREE.TorusGeometry(0.30, 0.025, 8, 32),
    new THREE.MeshBasicMaterial({ color: 0xffd784 }),
  );
  marker.rotation.x = -Math.PI / 2;
  marker.visible = false;
  scene.add(marker);
  return marker;
}

const rotation = new THREE.Quaternion();
const endRotation = new THREE.Quaternion();
const slerp = (from, to, alpha) =>
  rotation.fromArray(from).normalize().slerp(endRotation.fromArray(to).normalize(), alpha).toArray();

function interpolatePose({ from, to, alpha }) {
  return {
    rootPosition: from.rootPosition.map((value, i) => mix(value, to.rootPosition[i], alpha)),
    rootRotation: slerp(from.rootRotation, to.rootRotation, alpha),
    gait: mix(from.gait ?? 0, to.gait ?? 0, alpha),
    pelvisOffset: mix(from.pelvisOffset ?? 0, to.pelvisOffset ?? 0, alpha),
    joints: to.joints,
  };
}

function launch() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(57, 1, 0.08, 100);
  const renderer = createRenderer(scene);
  el('game').append(renderer.domElement);

  const collision = createCollision(world);
  const forest = createForest(scene, world);
  const player = new Character();
  scene.add(player.group);
  const npc = new NPC(scene, world.ranger);
  const quest = new Quest(world);
  const navigation = new ObjectiveNavigation(collision, world.maxSpeed);
  const input = new Input();
  const chase = new ChaseCamera(camera, renderer.domElement, collision, setWaypoint);
  chase.heading = Math.PI;
  chase.manuallyAimed = true;
  const debug = new DebugUI(el('debug'));
  const waypoint = createWaypointMarker(scene);

  const sound = new Sound(world);
  const startSound = () => sound.start();
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, startSound);
  const showSound = () => {
    el('sound-toggle').textContent = sound.muted ? 'M · Sound off' : 'M · Sound on';
    el('volume').value = Math.round(sound.volume * 100);
  };
  const toggleSound = () => {
    sound.setMuted(!sound.muted);
    showSound();
  };
  el('volume').addEventListener('input', event => {
    sound.setVolume(event.target.value / 100);
    showSound();
  });
  el('sound-toggle').addEventListener('click', toggleSound);
  showSound();

  const initialPose = makePose(world.spawn, 0);
  const client = new ControllerClient();
  const model = new ModelController(client);
  const local = new LocalController(collision, world, initialPose);
  let noticeUntil = 0;
  function notify(message) {
    el('notice').textContent = message;
    el('notice').hidden = false;
    noticeUntil = performance.now() / 1000 + 4;
  }
  const controllers = new ControllerManager(local, model, client, initialPose, notify);
  const hasWaypoints = () => client.kind === 'gpc_learned';
  client.addEventListener('status', () => {
    el('physics-control').hidden = client.status !== 'CONNECTED' || !hasWaypoints();
  });
  window.addEventListener('pagehide', () => client.disconnect());
  window.addEventListener('pageshow', () => client.connect());

  function cancelRoute(message) {
    if (model.acceptsGoals) controllers.useLocal();
    navigation.cancel(message);
  }

  function exitFlyover() {
    chase.exitFlyover();
    input.clear();
  }

  function navigate() {
    if (chase.flyover) return;
    navigation.start(quest.destination(collision), controllers.mode, controllers.pose.rootPosition, model);
    if (navigation.state === 'failed' && model.acceptsGoals) controllers.useLocal();
  }

  function toggleCamera() {
    if (!chase.flyover) chase.setMode(chase.mode === 'first' ? 'third' : 'first');
  }

  function togglePhysics() {
    if (chase.flyover) {
      notify('Exit flyover with F or Escape before switching to IsaacLab.');
      return;
    }
    if (client.status !== 'CONNECTED' || !hasWaypoints()) {
      notify('This session has no IsaacLab controller.');
      return;
    }
    navigation.cancel();
    controllers.togglePhysics();
  }

  function canFly() {
    const [, y] = local.position;
    return controllers.mode === 'LOCAL' && !navigation.active &&
      Math.abs(local.verticalSpeed) <= 0.01 && Math.abs(y - collision.floor(local.position)) <= 0.02 &&
      !MOVE_KEYS.some(key => input.keys.has(key)) && collision.canStand(local.position);
  }

  function toggleFlyover() {
    if (chase.flyover) {
      exitFlyover();
    } else if (canFly()) {
      input.clear();
      chase.setMode('flyover');
    } else {
      notify('Stop on dry ground in keyboard mode to start the flyover.');
    }
  }

  el('navigate').addEventListener('click', navigate);
  el('cancel-navigation').addEventListener('click', () => cancelRoute());
  el('camera-toggle').addEventListener('click', toggleCamera);
  el('zoom-in').addEventListener('click', () => chase.zoomBy(-1));
  el('zoom-out').addEventListener('click', () => chase.zoomBy(1));
  el('flyover-toggle').addEventListener('click', toggleFlyover);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  function setWaypoint(event) {
    if (chase.flyover) return;
    const { left, top, width, height } = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - left) / width * 2 - 1, 1 - (event.clientY - top) / height * 2);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(forest.walkable, false)[0];
    if (!hit || Math.abs(hit.point.x) > world.bounds || Math.abs(hit.point.z) > world.bounds) {
      notify('That spot is out of reach. Try a closer patch of ground.');
      return;
    }
    const { x, z } = hit.point;
    if (model.acceptsGoals) {
      if (!model.setGoal(x, z)) notify('Could not send the destination. Click again.');
      else if (navigation.active) navigation.cancel('Manual destination selected.');
      return;
    }
    if (!collision.canStand([x, 0, z])) {
      notify('That spot is blocked. Try a clear patch of ground.');
      return;
    }
    if (controllers.mode !== 'LOCAL') {
      notify('Switch to keyboard control to walk to a clicked spot.');
      return;
    }
    const goal = { name: 'marker', position: [x, collision.floor([x, 0, z]), z] };
    navigation.start(goal, 'LOCAL', controllers.pose.rootPosition);
  }

  function resize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  }
  window.addEventListener('resize', resize);
  resize();
  client.connect();

  const held = code => Number(input.keys.has(code));
  let lastTime = performance.now() / 1000;
  let dialogueUntil = 0;
  let priorTarget = null;
  const routeStatus = el('navigation-status');
  const cameraButton = el('camera-toggle');
  const flyoverButton = el('flyover-toggle');

  function handleKeys(elapsed, dt) {
    if (input.consume('KeyF')) toggleFlyover();
    if (input.consume('Escape')) {
      if (chase.flyover) exitFlyover();
      else cancelRoute();
    }
    if (input.consume('KeyC')) toggleCamera();
    if (input.consume('KeyM')) toggleSound();
    if (input.consume('KeyT')) togglePhysics();
    if (chase.flyover) {
      const forward = held('KeyW') - held('KeyS');
      const right = held('KeyD') - held('KeyA');
      const turn = (held('ArrowLeft') - held('ArrowRight')) * elapsed * 1.8;
      const climb = (held('ArrowUp') - held('ArrowDown')) * elapsed * 8;
      if (forward || right || turn || climb) chase.fly(forward, right, turn, Math.min(elapsed, 0.1), climb);
    } else if (LOOK_KEYS.some(key => input.keys.has(key))) {
      chase.keyboardLook((held('ArrowLeft') - held('ArrowRight')) * dt * 1.8, (held('ArrowUp') - held('ArrowDown')) * dt);
    }
  }

  function nextCommand(dt) {
    const facing = headingOf(controllers.pose.rootRotation);
    const manual = input.movement(chase.heading, facing, world.maxSpeed);
    if (chase.flyover) return { desiredSpeed: 0, desiredHeading: facing, jump: false };
    if ((manual.desiredSpeed || manual.jump) && navigation.active) cancelRoute();
    return navigation.update(controllers.pose.rootPosition, dt, controllers.mode, model) ?? manual;
  }

  function updateHud(clickToMove) {
    const status = !chase.flyover ? navigation.message : chase.free
      ? 'Bird’s-eye view · WASD move · drag or ←/→ turn · ↑/↓ or wheel height · F/Esc exit'
      : 'Flyover · WASD to take control · F/Esc exit';
    if (routeStatus.textContent !== status) routeStatus.textContent = status;
    const routeState = chase.flyover ? '' : navigation.state;
    if (routeStatus.dataset.state !== routeState) routeStatus.dataset.state = routeState;

    const cameraLabel = chase.mode === 'first' ? 'C · Third person' : 'C · First person';
    const flyoverLabel = chase.flyover ? 'F · Exit flyover' : 'F · Flyover';
    if (cameraButton.textContent !== cameraLabel) cameraButton.textContent = cameraLabel;
    if (flyoverButton.textContent !== flyoverLabel) flyoverButton.textContent = flyoverLabel;
    const goalControls = el('goal-control');
    if (goalControls.hidden === clickToMove) {
      goalControls.hidden = !clickToMove;
      el('move-controls').hidden = clickToMove;
      el('jump-control').hidden = clickToMove;
    }
  }

  function updateWaypoint(time) {
    const target = navigation.active && navigation.goal ? navigation.goal.position : model.goal;
    waypoint.visible = !chase.flyover && Boolean(target);
    if (!waypoint.visible) return;
    waypoint.position.fromArray(target);
    waypoint.position.y += 0.035;
    const pulse = 1 + 0.1 * Math.sin(time * 4);
    waypoint.scale.set(pulse, pulse, 1);
  }

  function interact(target, time) {
    const dialogue = quest.interact(target);
    sound.play(PICKUPS.has(target) ? 'pickup' : 'talk');
    el('speaker').textContent = target === 'ranger' ? 'THE RANGER' : 'FIELD NOTES';
    if (navigation.active) cancelRoute('');
    el('objective').textContent = quest.objective;
    if (dialogue) {
      el('dialogue-text').textContent = dialogue;
      el('dialogue').hidden = false;
      dialogueUntil = time + 7;
    }
  }

  function frame(ms) {
    const time = ms / 1000;
    const elapsed = Math.max(0, time - lastTime);
    const dt = Math.min(elapsed, 0.05);
    lastTime = time;
    handleKeys(elapsed, dt);
    const driftwood = forest.river.update(time, quest);
    collision.setDriftwood(driftwood);

    const command = nextCommand(dt);
    if (navigation.state === 'failed' && model.acceptsGoals) controllers.useLocal();
    const pose = chase.flyover ? controllers.pose : controllers.update(dt, command);
    const clickToMove = model.acceptsGoals;
    updateHud(clickToMove);
    updateWaypoint(time);
    if (clickToMove && model.goalError) {
      notify(model.goalError);
      model.goalError = null;
    }

    const sample = controllers.renderSample();
    const displayPose = sample ? interpolatePose(sample) : pose;
    player.applyPose(displayPose, sample);

    const wasFlying = chase.flyover;
    chase.update(displayPose.rootPosition, headingOf(displayPose.rootRotation),
      !clickToMove && command.desiredSpeed > 0, chase.flyover ? elapsed : dt);
    if (wasFlying && !chase.flyover) input.clear();
    player.group.visible = chase.mode === 'third' && !chase.crowded;
    forest.fadeTrees(chase.mode === 'third' ? collision.treesBetween(camera.position, chase.focus) : new Set());

    let currentTarget = chase.flyover ? null : quest.target(pose.rootPosition, driftwood);
    if (input.consume('KeyE') && currentTarget && !wasFlying) {
      interact(currentTarget, time);
      currentTarget = quest.target(pose.rootPosition, driftwood);
    }
    if (currentTarget !== priorTarget) {
      el('prompt').hidden = !currentTarget;
      el('prompt-text').textContent = quest.prompt(currentTarget) ?? '';
      priorTarget = currentTarget;
    }
    if (time >= dialogueUntil) el('dialogue').hidden = true;
    if (time >= noticeUntil) el('notice').hidden = true;

    forest.update(time, quest.collected);
    sound.update(time, pose);
    npc.update(pose.rootPosition, time, quest.rangerHasTask);
    debug.update(time, {
      mode: controllers.mode, model, pose, command,
      displayGap: Math.hypot(...pose.rootPosition.map((v, i) => v - displayPose.rootPosition[i])),
    });
    renderer.render(scene, camera);
  }

  renderer.setAnimationLoop(frame);
}

try {
  launch();
} catch (error) {
  console.error(error);
  const message = document.createElement('p');
  message.className = 'error';
  message.textContent = 'The forest could not start. Open this page in a browser with WebGL 2 and hardware acceleration enabled.';
  el('game').append(message);
}
