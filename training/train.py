"""Run ProtoMotions with Forest Relay's terrain and observation bindings."""

import sys

from protomotions.launch.startup import run_reporting_failures
from protomotions.utils.simulator_imports import import_simulator_before_torch


def main():
    launcher = import_simulator_before_torch("isaaclab")
    from controllers.forest_observations import bind_forest_terrain
    from crossing_pilot import CROSSING_SIMULATOR_TARGET, CrossingTerrainConfig, curriculum_log_meshes
    from protomotions.launch.training import run
    from protomotions.utils import component_builder

    default_build_terrain = component_builder.build_terrain_from_config
    default_build_env = component_builder.build_env_from_configs

    def build_terrain(config, num_envs, device):
        if not isinstance(config, CrossingTerrainConfig):
            return default_build_terrain(config, num_envs, device)

        from controllers.isaac_forest import ForestTerrain
        return ForestTerrain(config, device, num_envs=num_envs, extra_parts=curriculum_log_meshes)

    def build_training_env(configs, *args, **kwargs):
        # Resume loads the config directly, bypassing the recipe.
        if configs.simulator._target_ == "forest_sim.isaaclab.crossing.UncappedCrossingSimulator":
            configs.simulator._target_ = CROSSING_SIMULATOR_TARGET
        bind_forest_terrain(configs.env)
        return default_build_env(configs, *args, **kwargs)

    component_builder.build_env_from_configs = build_training_env
    component_builder.build_terrain_from_config = build_terrain
    run(sys.argv[1:], launcher)


if __name__ == "__main__":
    run_reporting_failures(main)
