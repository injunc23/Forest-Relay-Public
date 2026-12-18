# Forest Relay training

Forest Relay trains the policy used for IsaacLab click-to-move. First train an adapter to follow a target on flat ground. Then add terrain observations and fine-tune the adapter on logs and the footbridge. The NVIDIA SOMA23 GPC prior stays frozen in both stages. The fine-tuning recipes follow the [GPC paper](https://arxiv.org/abs/2606.29148).

Complete steps 1 and 2 of the [game's setup](../README.md#runtime-and-assets). The scripts use `.tools/gpc-venv/bin/python` and `.tools/ProtoMotions/data` by default. Set `FOREST_RELAY_PYTHON` and `FOREST_GPC_ASSETS` if you installed them elsewhere. Both stages launch two training processes with 128 simulated characters per GPU. Set `CUDA_VISIBLE_DEVICES` to select a pair of GPUs. The default is `0,1`.

On first use, respond to the NVIDIA license prompt in a terminal. For unattended launches, set `OMNI_KIT_ACCEPT_EULA=YES` after accepting the terms.

## Flat-ground target reaching

From the repository root, run the Appendix D recipe for about 30 million transitions. The rank-64 adapter sees the goal relative to the character and learns to reach a target that changes every 6–8 simulated seconds.

```bash
bash training/train-flat-ground.sh soma23-flat-ground
```

## Obstacle Avoider

```bash
bash training/train-uncapped-crossings.sh soma23-obstacle-avoider \
  training/results/soma23-flat-ground/inference_last.ckpt
```

This stage adds a 16×16 heightmap around the character. A small encoder turns it into 32 features alongside the goal. The new terrain inputs start with zero influence so the expanded adapter initially behaves like the flat-ground adapter.

The run collects 20,004,864 transitions over 2,442 iterations. Half the environments practice logs, a quarter practice the bridge, and a quarter practice flat targets. Half the flat attempts switch targets after 1.2 simulated seconds. The curriculum phases out the 40%-height logs by 4 million transitions and the 70%-height logs by 10 million while widening start positions and headings. Movement toward the goal earns progress credit at any speed. The policy gets an early arrival bonus after six upright ticks within 0.45 m of the goal at 0.20 m/s or slower.

Log attempts earn one-time bonuses for clearing the crest with the pelvis, planting each foot on the upper surface, and supporting weight on both feet there in the same frame. A log crossing requires pelvis clearance, simultaneous foot support, and a landing beyond the log before the policy can finish at the target. Training logs count `pelvis_clearance` and `both_feet_on_top` for each log height.

There is also a log-jump variant. It uses the same terrain and schedule, and rewards airborne clearance over the crest while penalizing foot support on the log. Pass a different run name to start it from your flat-ground adapter.

```bash
bash training/train.sh log-jump soma23-log-jump \
  training/results/soma23-flat-ground/inference_last.ckpt
```

## Run outputs and game integration

Each run writes to `training/results/<run-name>/`. Re-run the same command to resume from `last.ckpt`, which includes training state. To warm-start a separate crossing run, use a new run name and pass an existing flat-ground or Obstacle Avoider inference checkpoint.

Checkpoints from retired experiment recipes need the code revision that defined their saved config classes.

For play, keep `inference_last.ckpt`, `resolved_configs.json`, and `experiment_config.py` from the same run together. The game reads the saved config, switches off the training curriculum, and supplies goals from browser clicks. It loads the frozen prior separately from the installed assets.

```bash
./play.sh --gpc-checkpoint training/results/soma23-obstacle-avoider/inference_last.ckpt
```

## Where the code lives

| File | Role |
| --- | --- |
| `train.sh`, `train.py` | Launch the workers and connect the recipes to ProtoMotions and IsaacLab. |
| `gpc_paper_target_experiment.py` | Configure flat-ground training and verify that the adapter starts with the frozen prior's behavior. |
| `gpc_obstacle_experiment.py`, `target_terrain_condition.py` | Add the heightmap encoder and expand the flat-ground checkpoint to accept its features. |
| `gpc_crossing_experiment.py` | Configure crossing training, checkpointing, and the switch to plain targets for inference. |
| `crossing_pilot.py` | Define courses, targets, rewards, stop conditions, and crossing metrics. |
| `forest_sim/isaaclab/crossing_runtime.py` | Place characters at course starts and supply foot contact data from IsaacLab. |

Crossing training uses the game's shared collision geometry and adds shorter copies of the static logs for the curriculum. The game loads the original forest geometry when you play with the trained adapter.
