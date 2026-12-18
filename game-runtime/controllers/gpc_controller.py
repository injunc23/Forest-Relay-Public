"""Run a ProtoMotions SOMA policy and adapt its pose to the forest."""

import logging
import math
import os
from dataclasses import replace
from pathlib import Path

from adapters.coordinate_conversion import (
    heading_quaternion, quaternion_heading, simulator_rotation,
)
from adapters.soma import JOINTS, ROOT_HEIGHT
from controllers.base_controller import BaseController, Control, Pose
from world import LIMIT, collides, validate_handoff


def _check_asset(path: Path, label: str) -> None:
    if not path.is_file():
        raise FileNotFoundError(f"Missing {label} at {path}. See the asset setup in README.md.")
    with path.open("rb") as asset:
        header = asset.read(64)
    if not header:
        raise ValueError(f"The {label} at {path} is empty. Download it again.")
    if header.startswith(b"version https://git-lfs.github.com/spec/v1"):
        raise ValueError(f"The {label} at {path} is a Git LFS pointer. Fetch the assets with git lfs pull.")


class GPCController(BaseController):
    def __init__(self, checkpoint: Path, motion_file: Path, prior: Path | None, *,
                 cache_attention: bool = False):
        _check_asset(checkpoint, "adapter checkpoint")
        _check_asset(checkpoint.with_name("resolved_configs.json"), "adapter config")
        _check_asset(checkpoint.with_name("experiment_config.py"), "adapter recipe")
        _check_asset(motion_file, "SOMA23 reference motion")

        os.environ.setdefault("CUDA_VISIBLE_DEVICES", "0")
        from protomotions.utils.simulator_imports import import_simulator_before_torch

        app_launcher = import_simulator_before_torch("isaaclab")
        import torch
        torch.set_num_threads(1)
        from lightning.fabric import Fabric
        from protomotions.launch.inference import create_inference_parser
        from protomotions.utils.experiment_configs import load_experiment_configs_from_checkpoint
        from protomotions.utils.hydra_replacement import get_class
        from protomotions.utils.inference_utils import derive_inference_configs, recipe_hooks
        from protomotions.utils.rotations import quat_conjugate, quat_mul

        args = create_inference_parser().parse_args([
            "--checkpoint", str(checkpoint), "--motion-file", str(motion_file),
            "--simulator", "isaaclab", "--headless", "--num-envs", "1",
        ])
        training = load_experiment_configs_from_checkpoint(checkpoint)
        if ".isaaclab." not in training.simulator._target_:
            raise ValueError("Use a GPC checkpoint trained with IsaacLab.")
        if training.robot.asset.asset_file_name != "mjcf/soma23_humanoid.xml":
            raise ValueError("This game rig requires a SOMA23 checkpoint.")
        if ("prior" not in getattr(training.agent, "pretrained_modules", {})
                or "target" not in training.env.control_components):
            raise ValueError("IsaacLab waypoints require a target-reaching PEFT checkpoint.")

        configured_prior = training.agent.pretrained_modules["prior"].checkpoint_path
        assets = os.environ.get("FOREST_GPC_ASSETS")
        if prior is None and assets:
            # A PEFT checkpoint stores the absolute prior path from the machine that trained it.
            local_prior = Path(assets) / "pretrained_models/gpc_prior/soma_bones/inference_last.ckpt"
            if configured_prior and not Path(configured_prior).is_file() and local_prior.is_file():
                prior = local_prior

        overrides = {
            "simulator.num_envs": 1,
            "simulator.headless": True,
            "motion_lib.motion_file": str(motion_file),
            "motion_lib.motion_file_shard_indices": None,
        }
        if prior is not None:
            overrides["agent.pretrained_modules.prior.checkpoint_path"] = str(prior)
        configs = derive_inference_configs(training, args, overrides, recipe_hooks(checkpoint.parent, None))
        prior_file = configs.agent.pretrained_modules["prior"].checkpoint_path
        if prior_file:
            prior_file = Path(prior_file)
            _check_asset(prior_file, "GPC prior checkpoint")
            _check_asset(prior_file.with_name("resolved_configs.json"), "GPC prior config")
        from protomotions.envs.control.command_source import TargetCommandSourceConfig

        configs.env.control_components["target"].command_source = TargetCommandSourceConfig(
            _target_="controllers.browser_target.BrowserTargetSource",
        )

        fabric = Fabric(accelerator="gpu", devices=1)
        fabric.launch()
        app = app_launcher({
            "headless": True, "device": str(fabric.device), "multi_gpu": False, "livestream": 0,
        }).app
        self.env = None
        try:
            from controllers.isaac_forest import build_forest_env, surface, to_game, to_sim

            self.env = build_forest_env(configs, fabric.device, app)
            self.surface, self.forest_to_game, self.forest_to_sim = surface, to_game, to_sim
            self.agent = get_class(configs.agent._target_)(
                config=configs.agent, env=self.env, fabric=fabric, root_dir=checkpoint.parent,
            )
            self.agent.setup(training=False)
            self.agent.load(str(checkpoint), load_env=False, load_training_state=False, for_inference=True)
            self.agent.eval()
            self.env_ids = torch.zeros(1, device=fabric.device, dtype=torch.long)
            names = self.env.robot_config.kinematic_info.body_names
            self.waypoint_policy = None
            actor = getattr(self.agent.model, "_actor", None)
            wrapped = getattr(actor, "prior_with_peft", None)
            if getattr(wrapped, "sampling_mode", None) == "prior_constraint":
                from controllers.waypoint_policy import WaypointPolicy

                obs = self.agent.add_agent_info_to_obs(self.env.get_obs())
                try:
                    self.waypoint_policy = WaypointPolicy(
                        actor, self.agent.obs_dict_to_tensordict(obs), cache_attention=cache_attention,
                    )
                except RuntimeError as error:
                    if cache_attention:
                        raise
                    logging.getLogger(__name__).warning("CUDA policy capture unavailable: %s", error)
            self.target = self.env.control_manager.components["target"]
            if cache_attention and self.waypoint_policy is None:
                raise ValueError("Cached attention requires a captured prior-constrained waypoint policy.")
            self.parents = [names.index(parent) for parent in JOINTS.values()]
            self.children = [names.index(child) for child in JOINTS]
            self.quat_mul, self.quat_conjugate = quat_mul, quat_conjugate
            self.no_grad = torch.no_grad
        except BaseException:
            if self.env is None:
                app.close()
            else:
                self.env.close()
            raise

    def close(self) -> None:
        self.env.close()

    def set_goal(self, position: tuple[float, float]) -> tuple[float, float, float]:
        x, z = position
        goal = (x, self.surface(x, z), z)
        validate_handoff(*goal)
        self.target.tar_pos[0] = self.target.tar_pos.new_tensor(self.forest_to_sim(goal))
        self.env.observe(self.env_ids)
        self.physics_goal = goal
        self.stationary_ticks = 0
        self.progress_point = self.last_physics_pose.root_position
        self.stall_ticks = 0
        return goal

    def reset(self, pose: Pose) -> None:
        self.reset_physics(pose)

    def reset_physics(self, pose: Pose) -> None:
        validate_handoff(*pose.root_position)
        heading = quaternion_heading(pose.root_rotation)
        x, _, z = pose.root_position
        start = (x, self.surface(x, z), z)
        self.env.simulator.spawn_pose = (start, heading)
        with self.no_grad():
            default_mask = None if self._select_idle() else self.env_ids == 0
            self.env.reset(self.env_ids, sample_flat=True, disable_motion_resample=True,
                           force_default_mask=default_mask)
            self.agent.model.reset_rollout_context(env_ids=self.env_ids)
            self.steps = 0
        self.physics_goal = None
        self.last_physics_pose = self._read_pose(self.env.simulator.get_bodies_state())
        self.last_stable_pose = self.last_physics_pose

    def _select_idle(self) -> bool:
        reference = self.env.reference_motion
        for index, file in enumerate(reference.motion_lib.motion_files or ()):
            if Path(file).name.startswith("obese_idle_loop_max_001"):
                motion_ids = self.env_ids.new_full(self.env_ids.shape, index)
                times = reference.motion_lib.get_motion_length(motion_ids).clamp(max=0)
                reference.motion_manager.set_assignment(motion_ids, times)
                return True
        return False

    def step(self, dt: float, command: Control) -> Pose:
        if self.physics_goal is None:
            return self.last_physics_pose
        return self._step_policy()

    def _step_policy(self) -> Pose:
        with self.no_grad():
            self.agent.pre_collect_step(self.steps)
            obs = self.agent.add_agent_info_to_obs(self.env.get_obs())
            observations = self.agent.obs_dict_to_tensordict(obs)
            if self.waypoint_policy is None:
                outputs = self.agent.inference_step(observations)
                action = outputs[self.agent.model.deployable_action_key]
            else:
                action = self.waypoint_policy(observations)
            _, _, _, terminated, _ = self.env.step(action)
            terminated = bool(terminated[0])
            state = self.env.simulator.get_robot_state()
            self.steps += 1
            pose = self._read_pose(state)
            x, _, z = pose.root_position
            if abs(x) > LIMIT or abs(z) > LIMIT or terminated or pose.pelvis_offset < -0.62:
                return self._stop_physics("IsaacLab lost its footing. Click another destination.")
            if pose.pelvis_offset > -0.4 and not collides(*pose.root_position):
                self.last_stable_pose = pose
            self.last_physics_pose = pose
            gx, _, gz = self.physics_goal
            near = math.hypot(x - gx, z - gz) < 0.45
            slow = state.root_vel[0, :2].norm().item() < 0.35
            self.stationary_ticks = self.stationary_ticks + 1 if near and slow else 0
            if self.stationary_ticks >= 6:
                self.physics_goal = None
            px, _, pz = self.progress_point
            self.stall_ticks += 1
            if math.hypot(x - px, z - pz) > 0.16:
                self.progress_point = pose.root_position
                self.stall_ticks = 0
            if not near and self.stall_ticks * self.env.dt > 2:
                return self._stop_physics("IsaacLab could not reach that waypoint. Try a nearby destination.")
            return pose

    def _read_pose(self, state):
        rotations = state.rigid_body_rot[0]
        relative = self.quat_mul(
            self.quat_conjugate(rotations[self.parents], True), rotations[self.children], True,
        )
        joints = dict(zip(JOINTS, map(simulator_rotation, relative.tolist())))
        sim_root = simulator_rotation(state.root_rot[0].tolist())
        root_position = state.root_pos[0].tolist()
        if not all(math.isfinite(v) for row in (root_position, sim_root, *joints.values()) for v in row):
            raise RuntimeError("The GPC simulator returned a non-finite pose.")
        sim_heading = quaternion_heading(sim_root)
        xq, yq, zq, wq = sim_root
        _, s, _, c = heading_quaternion(-sim_heading)
        joints["Hips"] = (c * xq + s * zq, c * yq + s * wq, c * zq - s * xq, c * wq - s * yq)
        x, y, z = self.forest_to_game(root_position)
        ground = self.surface(x, z)
        return Pose((x, ground, z), heading_quaternion(sim_heading), joints,
                    vertical_speed=state.root_vel[0, 2].item(),
                    pelvis_offset=y - ground - ROOT_HEIGHT)

    def _stop_physics(self, message):
        self.reset_physics(self.last_stable_pose)
        return replace(self.last_physics_pose, goal_error=message)
