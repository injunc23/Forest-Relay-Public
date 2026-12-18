# Forest Relay · CS174A

Help a ranger recover an amber seed, survey the river gauges, and retrieve a pouch from a drifting log. Forest Relay runs locally in your browser. Play with the keyboard or use the IsaacLab controller to walk to clicked destinations. The learned controller builds on [Generative Pretrained Controllers](https://arxiv.org/abs/2606.29148).

## Gameplay

### GPC click-to-move

![The IsaacLab GPC controller walks the character across the footbridge and steps over a fallen log.](docs/gameplay/gpc.gif)

The log segment uses the log step-on adapter from the [crossing training recipe](training/README.md).

### WASD keyboard controls

![The player crosses the footbridge with WASD and presses Space to jump over a fallen log.](docs/gameplay/wasd.gif)

## Quick start

Install Node.js 20.19+ on the 20.x line or Node.js 22.12+, with npm, and Python 3.11 or later. Use a browser with WebGL 2. Run these commands from the repository root in Bash to play with the keyboard.

```bash
python3 -m venv game-runtime/.venv
game-runtime/.venv/bin/python -m pip install -r game-runtime/requirements.txt
./play.sh --synthetic
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) on the same machine. If you launch the game on a remote server, forward the port from your computer with `ssh -L 5173:127.0.0.1:5173 <host>`.

## Runtime and assets

For GPU play, download both the NVIDIA SOMA23 GPC prior and Forest Relay's Obstacle Avoider adapter. The simulator also needs the SOMA23 reference motion from ProtoMotions. Use Linux x86-64 with an NVIDIA GPU, Python 3.12, Node.js and npm, Git LFS, and [uv](https://docs.astral.sh/uv/getting-started/installation/). [ProtoMotions installation guide](https://nvlabs.github.io/ProtoMotions/getting_started/installation.html#isaaclab)

### 1. Install IsaacLab and ProtoMotions

On a minimal Debian or Ubuntu system, install `libgl1`, `libegl1`, and `libxt6` for Isaac Sim. Run these commands from the Forest Relay repository root.

```bash
git lfs install
mkdir -p .tools
GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/NVlabs/ProtoMotions.git .tools/ProtoMotions
GIT_LFS_SKIP_SMUDGE=1 git -C .tools/ProtoMotions checkout --detach 13de0cccd06f53ce5c9cf9ec7d1932c7da73610f
git clone https://github.com/isaac-sim/IsaacLab.git .tools/IsaacLab
git -C .tools/IsaacLab checkout --detach 4ecd0b036da19ff6ad2bb4d621f886b63e9f6db8
uv venv --python 3.12 .tools/gpc-venv
printf 'moviepy==2.2.1\npillow==12.1.1\n' > .tools/gpc-overrides.txt
(
  cd .tools/IsaacLab
  uv pip install --python ../gpc-venv/bin/python --override ../gpc-overrides.txt \
    -e '.[isaacsim]' -e '../ProtoMotions[isaaclab]' -r ../ProtoMotions/requirements_isaaclab.txt \
    -r ../../game-runtime/requirements.txt --extra-index-url https://pypi.nvidia.com
)
```

Run the install from the IsaacLab checkout so uv reads its index and dependency settings. The overrides select MoviePy 2 for ProtoMotions and keep the Pillow version used by Isaac Sim.

If you already have the pinned stack installed elsewhere, install `game-runtime/requirements.txt` there and set `FOREST_RELAY_PYTHON` to that environment's Python executable.

### 2. Download the GPC prior and reference motion

Fetch the binary assets from the ProtoMotions checkout. Keep the prior's `inference_last.ckpt`, `resolved_configs.json`, and `experiment_config.py` together under `data/pretrained_models/gpc_prior/soma_bones/`. [SOMA23 GPC prior](https://github.com/NVlabs/ProtoMotions/tree/13de0cccd06f53ce5c9cf9ec7d1932c7da73610f/data/pretrained_models/gpc_prior/soma_bones)

```bash
git -C .tools/ProtoMotions lfs pull \
  --include='protomotions/data/assets/**,data/pretrained_models/gpc_prior/soma_bones/inference_last.ckpt,data/motion_for_trackers/soma23_bones_seed_mini.pt'
```

### 3. Download the Obstacle Avoider adapter

Use this Hugging Face revision to download the weights and their matching `resolved_configs.json` and `experiment_config.py` together. The command places the bundle where `play.sh` looks for it. [Obstacle Avoider bundle](https://huggingface.co/injunc/forest_relay_gpc_adapter/tree/main/obstacle-avoider)

```bash
forest_relay_cache="${XDG_CACHE_HOME:-$HOME/.cache}/forest-relay"
uvx --from huggingface_hub hf download injunc/forest_relay_gpc_adapter \
  --revision b5716549050c4539308fce15ad6ba15a31cc119b \
  --include 'obstacle-avoider/*' --local-dir "$forest_relay_cache"
```

See the [training README](training/README.md) to train your own adapter using the assets from steps 1 and 2.

### 4. Run with IsaacLab

From the repository root, launch the game. Set `FOREST_GPC_ASSETS` if your ProtoMotions data lives outside the default checkout.

```bash
./play.sh
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) on the same machine. Press **T** to switch between keyboard play and IsaacLab click-to-move. A gold ring marks the selected destination. Click again to redirect. Reload the page to start the quest over.

IsaacLab can take several minutes to start. The launcher uses GPU 0 by default. Use `./play.sh --gpu 1 --port 5174` to select another GPU and port. If you stored the adapter elsewhere, pass `--gpc-checkpoint /path/to/inference_last.ckpt`. Launch from a terminal so you can respond to the NVIDIA license prompt on first use.

## Controls

| Control | Action |
| --- | --- |
| W / A / S / D | Move relative to the camera |
| Space | Jump |
| E | Talk, inspect a gauge, or pick up an item |
| T | Switch between keyboard movement and IsaacLab click-to-move in GPU mode |
| Click the ground | Set a walking destination |
| Drag / arrow keys | Turn and tilt the camera |
| Mouse wheel / − and + buttons | Zoom the chase camera (2–12 m) or first-person lens |
| C / camera button | Toggle first/third person |
| F / flyover button | Start the 18-second flyover while standing still on dry ground in keyboard mode |
| Escape | Exit flyover or cancel navigation |
| M / sound button, volume slider | Mute or adjust volume. Audio starts after the first key or click, and settings persist across reloads. |
| Scripted playthrough | Walk to the next task or send it to IsaacLab as a waypoint. Press E to interact. |

During the flyover, press WASD to take control. Drag or use ←/→ to turn, and use ↑/↓ or the wheel to change height. Press **F** or **Escape** to exit.

## Ranger tasks

1. Talk to the ranger, cross the footbridge, and recover the amber seed by the large pine.
2. Return to the ranger for the river survey. Read both gauges and report back.
3. Wait at the south-bank landing for the log to pass within reach. Press **E** to retrieve the pouch and return it to the ranger.

In keyboard mode, you can wade into the river. The current carries you downstream until you steer back to a bank. The browser animates the drifting log in both modes and handles contact with it during keyboard play.

## Project layout

| Path | Role |
| --- | --- |
| `play.sh` | Build and launch the game |
| `frontend/src/character/` | Keyboard input, character rig, and controller handoff |
| `frontend/src/world/` | Forest geometry, collisions, and camera |
| `frontend/src/npc/`, `frontend/src/ui/` | Ranger, quest, and diagnostics |
| `game-runtime/` | Local game runtime, GPC and IsaacLab adapters, and input validation |
| `shared/` | Controller protocol, rig definition, and world layout |
| `training/` | Flat-ground and crossing training recipes |

Three.js and IsaacLab use the same triangles from `shared/forest_mesh.json`. After editing `shared/world.json`, run `python game-runtime/forest_mesh.py` in an environment with NumPy and SciPy. Add `--check` to verify the export.

## Test

```bash
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
```

To test the live browser controller client, run the synthetic and IsaacLab modes on different ports and pass their endpoints to the tests. From `frontend/`:

```bash
CONTROLLER_HTTP_TEST_URL=http://127.0.0.1:5175/api/controller \
ISAACLAB_HTTP_TEST_URL=http://127.0.0.1:5173/api/controller npm test
```

See the [controller protocol](shared/protocol.md) for request and pose formats.

## Credits

Forest Relay was built as a CS174A team project. The browser uses [Three.js](https://threejs.org/). The learned controller uses [NVIDIA ProtoMotions](https://github.com/NVlabs/ProtoMotions) and [Isaac Lab](https://github.com/isaac-sim/IsaacLab). The model downloads include the applicable upstream license and notice files.
