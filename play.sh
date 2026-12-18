#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  --help|-h)
    cat <<'HELP'
Usage: ./play.sh [--synthetic] [game options]
Starts the game at http://127.0.0.1:5173 using the Obstacle Avoider GPC policy.
Use --synthetic for CPU play.
Use --gpu INDEX to select one CUDA device and --port PORT to change the URL.
Keep the Obstacle Avoider bundle in ${XDG_CACHE_HOME:-$HOME/.cache}/forest-relay/obstacle-avoider/.
Use --gpc-checkpoint PATH and --gpc-motion-file PATH to override the default files.
Set FOREST_GPC_ASSETS to select a ProtoMotions asset directory.
Benchmark the learned waypoint policy with --benchmark-kv-cache.
HELP
    exit 0
    ;;
  --synthetic) mode=synthetic; shift ;;
  *) mode=learned ;;
esac

if [[ "$mode" == synthetic ]]; then
  python=python3
  if [[ -x game-runtime/.venv/bin/python ]]; then
    python="$PWD/game-runtime/.venv/bin/python"
  elif [[ -x .tools/gpc-venv/bin/python ]]; then
    python="$PWD/.tools/gpc-venv/bin/python"
  fi
  runtime_args=(--controller synthetic)
else
  python="$PWD/.tools/gpc-venv/bin/python"
  forest_cache="${XDG_CACHE_HOME:-$HOME/.cache}/forest-relay"
  assets=${FOREST_GPC_ASSETS:-}
  if [[ -z "$assets" ]]; then
    assets="$forest_cache/gpc-assets"
    prior_dir="$assets/pretrained_models/gpc_prior/soma_bones"
    if [[ ! -s "$assets/motion_for_trackers/soma23_bones_seed_mini.pt" ||
          ! -s "$prior_dir/inference_last.ckpt" || ! -s "$prior_dir/resolved_configs.json" ||
          ! -s "$prior_dir/experiment_config.py" ]]; then
      assets="$PWD/.tools/ProtoMotions/data"
    fi
  fi
  export OMP_NUM_THREADS="${OMP_NUM_THREADS:-1}"
  export FOREST_GPC_ASSETS="$assets"
  export PYTHONPATH="$PWD/training:$PWD/.tools/ProtoMotions${PYTHONPATH:+:$PYTHONPATH}"
  if [[ -d .tools/gpc-gl/usr/lib/x86_64-linux-gnu ]]; then
    export LD_LIBRARY_PATH="$PWD/.tools/gpc-gl/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  fi
  runtime_args=(
    --controller gpc
    --gpc-checkpoint "$forest_cache/obstacle-avoider/inference_last.ckpt"
    --gpc-motion-file "$assets/motion_for_trackers/soma23_bones_seed_mini.pt"
  )
fi

python="${FOREST_RELAY_PYTHON:-$python}"
if ! command -v "$python" >/dev/null; then
  printf 'Python executable %s was not found. Follow the setup in README.md.\n' "$python" >&2
  exit 1
fi
if ! "$python" -c 'import aiohttp' 2>/dev/null; then
  printf 'Install game-runtime/requirements.txt into the Python environment at %s.\n' "$python" >&2
  exit 1
fi
if [[ -x .tools/node/bin/node ]]; then
  export PATH="$PWD/.tools/node/bin:$PATH"
fi
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  printf 'Install Node.js and npm using the versions listed in README.md.\n' >&2
  exit 1
fi
if [[ ! -x frontend/node_modules/.bin/vite ]]; then
  npm --prefix frontend ci
fi
npm --prefix frontend run build

if [[ "$mode" == learned ]]; then
  printf 'Starting IsaacLab with assets from %s\n' "$assets"
fi
exec "$python" -u game-runtime/run_game.py "${runtime_args[@]}" "$@"
