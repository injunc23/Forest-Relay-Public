const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
const CONTROLS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyE', 'KeyT', 'KeyC', 'KeyF', 'KeyM', 'Escape', ...ARROWS]);
const WIDGET_KEYS = new Set(['Space', ...ARROWS]);
const WIDGETS = new Set(['SELECT', 'BUTTON', 'SUMMARY', 'A']);

function ignored(event) {
  const { tagName, type } = event.target ?? {};
  const physicsShortcut = type === 'range' && event.code === 'KeyT';
  const editing = tagName === 'TEXTAREA' || (tagName === 'INPUT' && !physicsShortcut);
  return !CONTROLS.has(event.code) || event.ctrlKey || event.metaKey || event.altKey || editing ||
    (WIDGETS.has(tagName) && WIDGET_KEYS.has(event.code));
}

export class Input {
  keys = new Set();
  pressed = new Set();

  constructor(target = window) {
    target.addEventListener('keydown', event => {
      if (ignored(event)) return;
      event.preventDefault();
      if (!event.repeat && !this.keys.has(event.code)) this.pressed.add(event.code);
      this.keys.add(event.code);
    });
    target.addEventListener('keyup', event => this.keys.delete(event.code));
    target.addEventListener('blur', () => this.clear());
  }

  clear() {
    this.keys.clear();
    this.pressed.clear();
  }

  consume(key) {
    return this.pressed.delete(key);
  }

  movement(viewHeading, idleHeading, speed) {
    const down = key => Number(this.keys.has(key));
    const forward = down('KeyW') - down('KeyS');
    const right = down('KeyD') - down('KeyA');
    const moving = forward !== 0 || right !== 0;
    return {
      move: { forward, right },
      desiredSpeed: moving ? speed : 0,
      desiredHeading: moving ? viewHeading + Math.atan2(-right, forward) : idleHeading,
      jump: this.consume('Space'),
    };
  }
}
