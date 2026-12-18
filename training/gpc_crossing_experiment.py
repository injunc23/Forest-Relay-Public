"""Fine-tune the flat-ground GPC adapter on logs and the bridge."""

from protomotions.envs.base_env.env import BaseEnv
from protomotions.envs.control.target_control import TargetControlConfig
from protomotions.envs.mdp_component import MdpComponent
from protomotions.envs.rewards.meta import RewardMeta
from protomotions.envs.terminations.rule import TerminationRule

import gpc_obstacle_experiment as base
from controllers.forest_observations import bind_forest_terrain
from crossing_pilot import (
    CROSSING_SIMULATOR_TARGET,
    FOOT_NAMES,
    CrossingControlConfig,
    CrossingTerrainConfig,
    crossing_done,
    crossing_reward,
    planted_foot_slip,
)


scene_lib_config = base.scene_lib_config
motion_lib_config = base.motion_lib_config
additional_experiment_arguments = base.additional_experiment_arguments


def terrain_config(args):
    return CrossingTerrainConfig()


def configure_robot_and_simulator(robot, simulator, args):
    base.configure_robot_and_simulator(robot, simulator, args)
    robot.update_fields(contact_bodies=["all_left_foot_bodies", "all_right_foot_bodies"])
    simulator._target_ = CROSSING_SIMULATOR_TARGET


def env_config(robot, args):
    env = base.env_config(robot, args)
    env._target_ = "gpc_crossing_experiment.CrossingEnv"
    env.max_episode_length = 601
    env.motion_manager.init_start_prob = 1.0
    env.control_components["target"] = CrossingControlConfig(
        tar_proximity_threshold=0.45,
        enable_fall_termination=False,
        log_step_on=True,
    )
    body_names = robot.kinematic_info.body_names
    env.reward_components = {
        "crossing": MdpComponent.from_kernel(crossing_reward, meta=RewardMeta(weight=1.0)),
        "foot_slip": MdpComponent.from_kernel(
            planted_foot_slip,
            foot_ids=[body_names.index(name) for name in FOOT_NAMES],
            meta=RewardMeta(weight=-0.4),
            required_keys={"body_rows": list(FOOT_NAMES), "partners": ["terrain"]},
        ),
    }
    env.termination_components["crossing"] = TerminationRule(MdpComponent.from_kernel(crossing_done))
    bind_forest_terrain(env)
    return env


def agent_config(robot, env, args):
    agent = base.agent_config(robot, env, args)
    agent.gamma = 0.997
    agent.save_last_checkpoint_every = 10
    agent.save_epoch_checkpoint_every = 600
    agent.save_inference_checkpoint = True
    return agent


def apply_inference_overrides(configs, args):
    """Keep terrain observations and swap the training tasks for plain targets."""
    configs.env._target_ = "protomotions.envs.base_env.env.BaseEnv"
    configs.env.control_components["target"] = TargetControlConfig(enable_fall_termination=False)
    configs.env.reward_components.clear()
    configs.env.termination_components.pop("crossing", None)
    configs.robot.update_fields(contact_bodies=None)
    configs.simulator._target_ = "protomotions.simulator.isaaclab.simulator.IsaacLabSimulator"


class CrossingEnv(BaseEnv):
    """Resume the curriculum at the saved sample count and random state."""

    def get_state_dict(self):
        state = super().get_state_dict()
        state["crossing_ticks"] = self.simulator.crossing_ticks
        state["spawn_random"] = self.simulator.spawn_random.get_state()
        return state

    def load_state_dict(self, state):
        super().load_state_dict(state)
        self.simulator.crossing_ticks = state.get("crossing_ticks", 0)
        if "spawn_random" in state:
            self.simulator.spawn_random.set_state(state["spawn_random"].cpu())
