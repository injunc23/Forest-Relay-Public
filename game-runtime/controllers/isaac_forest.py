"""Use the shared Forest Relay collision scene in IsaacLab."""

from dataclasses import replace

from protomotions.components.terrains.terrain import Terrain
from protomotions.simulator.base_simulator.utils import convert_friction_for_simulator
from protomotions.simulator.isaaclab.simulator import IsaacLabSimulator
from protomotions.utils.component_builder import (
    build_motion_lib_from_config, build_scene_lib_from_config,
)
from protomotions.utils.hydra_replacement import get_class
from protomotions.utils.rotations import quat_mul, quat_rotate

from adapters.coordinate_conversion import heading_quaternion, quaternion_heading, simulator_rotation
from controllers.forest_observations import bind_forest_terrain
from forest_mesh import collision_mesh, simulator_parts, terrain_heights
from world import FOREST_ORIGIN as ORIGIN, TERRAIN_SAMPLE_SPACING, terrain_height, walkable_surface

SEED_POSITION = (7.0, 7.0)


def to_game(position):
    x, y, z = position
    return x - ORIGIN, z, ORIGIN - y


def to_sim(position):
    x, y, z = position
    return x + ORIGIN, ORIGIN - z, y


class ForestTerrain(Terrain):
    def __init__(self, config, device, num_envs=1, extra_parts=None):
        material = replace(config.sim_config, static_friction=1.6, dynamic_friction=1.4)
        config = replace(config, map_length=2 * ORIGIN, map_width=2 * ORIGIN, border_size=1,
                         num_levels=1, num_terrains=1, horizontal_scale=TERRAIN_SAMPLE_SPACING, load_terrain=False,
                         sim_config=material)
        super().__init__(config=config, num_envs=num_envs, device=device)
        parts = list(simulator_parts())
        if extra_parts is not None:
            parts.extend(extra_parts(parts))
        self.vertices, self.triangles = collision_mesh(parts)
        heights = terrain_heights(parts, self.height_samples.shape)
        self.height_samples.copy_(self.height_samples.new_tensor(heights))

    def find_terrain_height_for_max_below_body(self, body_positions):
        heights = self.get_ground_heights(body_positions)
        lowest = (heights - body_positions[..., 2]).argmax(dim=1, keepdim=True)
        return heights.gather(1, lowest).squeeze(1).clamp_min(0)

    def is_flat(self):
        return False

    def sample_valid_locations(self, num_envs, sample_flat=False):
        return self.height_samples.new_tensor(SEED_POSITION).expand(num_envs, 2)


def surface(x, z):
    ground = terrain_height(x, z)
    obstacle = walkable_surface(x, z)
    return max(ground, obstacle) if obstacle else ground


class ForestSimulator(IsaacLabSimulator):
    spawn_pose = None

    def _init_recording_state(self) -> None:
        if self.headless:
            # Physics steps still update markers when a callback supplies them.
            self._show_markers = True
        else:
            super()._init_recording_state()

    def reset_envs(self, new_states, new_object_states=None, env_ids=None):
        if self.spawn_pose is not None:
            position, heading = self.spawn_pose
            self.spawn_pose = None
            x, y, z = to_sim(position)
            root = new_states.root_rot
            seed_heading = quaternion_heading(simulator_rotation(root[0].tolist()))
            _, s, _, c = heading_quaternion(heading - seed_heading)
            rotation = root.new_tensor([[0, 0, s, c]])
            new_states.root_rot = quat_mul(rotation, root, True)
            new_states.root_vel = quat_rotate(rotation, new_states.root_vel, True)
            new_states.root_ang_vel = quat_rotate(rotation, new_states.root_ang_vel, True)
            new_states.root_pos[:, 0] = x
            new_states.root_pos[:, 1] = y
            new_states.root_pos[:, 2] += z
        super().reset_envs(new_states, new_object_states, env_ids)


def build_forest_env(configs, device, app):
    bind_forest_terrain(configs.env)
    terrain_config, simulator_config = convert_friction_for_simulator(configs.terrain, configs.simulator)
    terrain = ForestTerrain(terrain_config, device)
    motion = build_motion_lib_from_config(configs.motion_lib, device)
    scenes = build_scene_lib_from_config(configs.scene_lib, 1, device, terrain)
    simulator = ForestSimulator(config=simulator_config, robot_config=configs.robot, terrain=terrain,
                                scene_lib=scenes, device=device, simulation_app=app)
    return get_class(configs.env._target_)(
        config=configs.env, robot_config=configs.robot, device=device, terrain=terrain,
        scene_lib=scenes, motion_lib=motion, simulator=simulator,
    )
