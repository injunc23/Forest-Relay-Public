#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf '%s\n' 'Usage: bash training/train-flat-ground.sh RUN_NAME' \
        '       bash training/train-uncapped-crossings.sh RUN_NAME TARGET_CHECKPOINT' \
        '       bash training/train.sh log-jump RUN_NAME TARGET_CHECKPOINT'
}

invalid_arguments() {
    usage >&2
    exit 2
}

if [[ "${1:-}" == --help || "${2:-}" == --help ]]; then
    usage
    exit 0
fi

[[ $# -ge 2 && "$2" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]*$ ]] || invalid_arguments
stage="$1"
run="$2"
shift 2
crossing_steps=20004864
crossing_iterations=2442
warm_start=()
overrides=()
case "$stage" in
    flat-ground)
        [[ $# == 0 ]] || invalid_arguments
        recipe=gpc_paper_target_experiment.py
        steps=30000000
        ;;
    uncapped-crossings|log-jump)
        [[ $# == 1 && "$1" != -* ]] || invalid_arguments
        if [[ ! -s "$1" ]]; then
            printf 'Missing target adapter checkpoint %s\n' "$1" >&2
            exit 1
        fi
        warm_start=(--checkpoint "$(realpath -- "$1")")
        recipe=gpc_crossing_experiment.py
        steps=$crossing_steps
        if [[ "$stage" == log-jump ]]; then
            overrides=(
                --overrides
                env.control_components.target.log_step_on=False
                env.control_components.target.log_jump_root_clearance=1.05
            )
        fi
        ;;
    *) invalid_arguments ;;
esac

training_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
game_dir="$(dirname -- "$training_dir")"
assets="$(realpath -m -- "${FOREST_GPC_ASSETS:-$game_dir/.tools/ProtoMotions/data}")"
motion="$assets/motion_for_trackers/soma23_bones_seed_mini.pt"
prior="$assets/pretrained_models/gpc_prior/soma_bones/inference_last.ckpt"
python="${FOREST_RELAY_PYTHON:-$game_dir/.tools/gpc-venv/bin/python}"
if ! command -v "$python" >/dev/null; then
    printf 'Python executable %s was not found. Follow the IsaacLab setup in README.md.\n' "$python" >&2
    exit 1
fi
export CUDA_VISIBLE_DEVICES="${CUDA_VISIBLE_DEVICES:-0,1}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS=1
export PYTHONPATH="$training_dir:$game_dir/game-runtime:$game_dir/.tools/ProtoMotions${PYTHONPATH:+:$PYTHONPATH}"
if [[ -d "$game_dir/.tools/gpc-gl/usr/lib/x86_64-linux-gnu" ]]; then
    export LD_LIBRARY_PATH="$game_dir/.tools/gpc-gl/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
cd "$training_dir"
"$python" -u -m torch.distributed.run --standalone --nproc-per-node 2 train.py \
    --robot-name soma23 --simulator isaaclab --headless \
    --experiment-path "$training_dir/$recipe" --experiment-name "$run" \
    --motion-file "$motion" --prior-checkpoint "$prior" \
    --ngpu 2 --num-envs 128 --batch-size 512 --seed 174 --kit-thread-count 4 \
    --training-max-steps "$steps" "${warm_start[@]}" "${overrides[@]}"

if [[ "$stage" != flat-ground ]]; then
    "$python" - "results/$run/inference_last.ckpt" "$crossing_steps" "$crossing_iterations" <<'PY'
import sys
import torch

checkpoint = torch.load(sys.argv[1], weights_only=True, map_location="cpu")
expected_steps, expected_epoch = map(int, sys.argv[2:])
if (checkpoint["step_count"], checkpoint["epoch"]) != (expected_steps, expected_epoch):
    raise SystemExit(f"Training stopped at {checkpoint['step_count']:,} samples. Resume the same run.")
print(f"Verified final inference checkpoint at {expected_steps:,} samples.", flush=True)
PY
fi
