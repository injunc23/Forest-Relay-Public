"""Log and bridge tasks on the game's collision geometry."""

from dataclasses import dataclass, field
from math import sqrt

import torch

from protomotions.components.terrains.config import TerrainConfig
from protomotions.envs.context_paths import FieldPath
from protomotions.envs.context_views import EnvContext, TargetContext
from protomotions.envs.control.command_source import TargetCommandSourceConfig
from protomotions.envs.control.target_control import TargetControl, TargetControlConfig

from adapters.soma import ROOT_HEIGHT
from world import BRIDGE, FOREST_ORIGIN, RIVER, WORLD


FOOT_NAMES = ("LeftFoot", "LeftToeBase", "RightFoot", "RightToeBase")
CROSSING_SIMULATOR_TARGET = "forest_sim.isaaclab.crossing_runtime.build_crossing_simulator"
LOG_SUPPORT_FORCE = 20.0  # N of upward terrain force on a foot or toe
OUTCOMES = ("success", "fall", "water", "outside_lane", "timeout")
LOG_ROUTES_PER_HEIGHT = 2 * len(WORLD["barriers"])
# Dry, level clearings for training copies of the three game logs.
LOG_CURRICULUM_COURSES = (
    (0.40, ((-24, -21), (0, -21), (12, -21))),
    (0.70, ((-18, 21), (-6, 21), (12, 21))),
)
FLAT_CLEARINGS = tuple(
    (FOREST_ORIGIN + x, FOREST_ORIGIN - z) for x, z in ((-12, -11), (22, 9), (6, -10))
)
FLAT_LANE_RADIUS = 4.75
FLAT_RETARGET_SECONDS = 1.2
CROSSING_START_OFFSET = 1.20


def flat_slots(env_ids):
    return env_ids % 4 == 3


@dataclass
class CrossingTerrainConfig(TerrainConfig):
    # The config loader requires this field in existing checkpoints.
    log_curriculum: bool = True


@dataclass
class CrossingControlConfig(TargetControlConfig):
    _target_: str = "crossing_pilot.CrossingControl"
    crossing_pilot: bool = True
    command_source: TargetCommandSourceConfig = field(default_factory=TargetCommandSourceConfig)
    finish_speed: float = 0.20
    finish_hold_ticks: int = 6
    early_arrival_bonus: float = 4.0
    # The recipe enables this for new runs. Older configs keep their crest reward.
    log_step_on: bool = False
    log_pelvis_height_tolerance: float = 0.15
    log_jump_root_clearance: float | None = None

    # The config loader requires these fields in existing checkpoints.
    log_curriculum: bool = True
    uncapped_curriculum: bool = True
    log_pace: float = 0.86
    bridge_pace: float = 1.22
    pace_ramp_seconds: float = 0.5
    log_pelvis_clearance: bool = False
    fast_arrival: bool = False
    max_progress_speed: float = 4.0


def log_curriculum_layout():
    """Scaled log locations shared by the terrain and reward."""
    for height_scale, centers in LOG_CURRICULUM_COURSES:
        for log, (x, z) in zip(WORLD["barriers"], centers, strict=True):
            yield log, x, z, height_scale


def curriculum_log_meshes(parts):
    logs = [part for part in parts if part[0] == "log"]
    for index, (log, x, z, height_scale) in enumerate(log_curriculum_layout()):
        kind, points, triangles = logs[index % len(logs)]
        points = points.copy()
        points[:, 0] += x - log["x"]
        points[:, 1] += log["z"] - z
        points[:, 2] *= height_scale
        yield kind, points, triangles


def route_table():
    """Rows for both crossing directions, in simulator coordinates."""
    obstacles = [(log, log["x"], log["z"], 1.0) for log in WORLD["barriers"]]
    obstacles.extend(log_curriculum_layout())
    obstacles.append((BRIDGE, BRIDGE["x"], BRIDGE["z"], 1.0))
    rows = []
    for obstacle, x, z, height_scale in obstacles:
        is_bridge = obstacle is BRIDGE
        half_length = (BRIDGE["length"] / 2 + BRIDGE["rampLength"]
                       if is_bridge else obstacle["depth"] / 2)
        for direction in (-1, 1):
            rows.append((FOREST_ORIGIN + x, FOREST_ORIGIN - z, direction, half_length,
                         obstacle["width"] / 2, obstacle["height"] * height_scale, is_bridge))
    return rows


def crossing_field(name):
    field = FieldPath(requires="crossing_pilot")
    field.__set_name__(TargetContext, name)
    setattr(TargetContext, name, field)
    return FieldPath.from_path(f"target.{name}", requires="crossing_pilot")


CROSSING_REWARD = crossing_field("crossing_reward")
CROSSING_APPROACH = crossing_field("crossing_approach")
CROSSING_DONE = crossing_field("crossing_done")
# Rebuild the field proxy with the crossing fields registered above.
vars(EnvContext)["target"]._path_proxy = None


def crossing_reward(value=CROSSING_REWARD):
    return value


def crossing_done(done=CROSSING_DONE):
    return done


def planted_foot_slip(
    vel=EnvContext.current.rigid_body_vel,
    forces=EnvContext.contact_forces,
    body_rows=EnvContext.contact_body_index,
    partners=EnvContext.contact_partner_index,
    approach=CROSSING_APPROACH,
    dt=EnvContext.dt,
    *, foot_ids,
):
    contact_rows = [body_rows[name] for name in FOOT_NAMES]
    supporting = forces[:, contact_rows, partners["terrain"], 2].abs() > 35.0
    speed = vel[:, foot_ids, :2].norm(dim=-1)
    return approach * (supporting * (speed - 0.35).clamp(0.0, 2.0)).mean(dim=-1) * dt


class CrossingControl(TargetControl):
    def __init__(self, config, inputs):
        super().__init__(config, inputs)
        add = self.state.add
        self.routes = self.state.constant(
            "routes", torch.tensor(route_table(), device=inputs.device),
        )
        self.route_ids = add("route_ids", (), torch.long, 0)
        self.start = add("start", (), torch.float, 0)
        self.best = add("best", (), torch.float, 0)
        self.filtered_vel = add("filtered_vel", (2,), torch.float, 0)
        self.feet_cleared = add("feet_cleared", (2,), torch.bool, False)
        self.log_jump = config.log_jump_root_clearance is not None
        if config.log_step_on or self.log_jump:
            self.previous_pelvis = add("previous_pelvis", (3,), torch.float, 0)
            self.pelvis_cleared = add("pelvis_cleared", (), torch.bool, False)
        if config.log_step_on:
            self.both_feet_on_top = add("both_feet_on_top", (), torch.bool, False)
        if self.log_jump:
            self.log_supported = add("log_supported", (), torch.bool, False)
            self.best_jump_height = add("best_jump_height", (), torch.float, 0)
        self.deck_reached = add("deck_reached", (), torch.bool, False)
        self.hold = add("hold", (), torch.long, 0)
        self.approach = add("approach", (), torch.bool, False)
        self.done = add("done", (), torch.bool, False)
        self.reward = add("reward", (), torch.float, 0)
        self.landed = add("landed", (), torch.bool, False)
        rows = torch.arange(inputs.num_envs, device=inputs.device)
        self.flat = self.state.constant("flat", flat_slots(rows))
        self.flat_origin = add("flat_origin", (2,), torch.float, 0)
        self.flat_best = add("flat_best", (), torch.float, 0)
        self.next_goal = add("next_goal", (2,), torch.float, 0)
        self.retarget_pending = add("retarget_pending", (), torch.bool, False)
        names = inputs.robot.kinematic_info.body_names
        self.foot_links = [names.index(name) for name in FOOT_NAMES]
        self.feet = self.foot_links[::2]
        self.toes = self.foot_links[1::2]

    def reset_rows(self, env_ids, state):
        # Match the sampled spawn to the nearest course start.
        self.state.reset_rows(env_ids)
        anchor = self.inputs.robot.anchor_body_index
        pos = state.rigid_body_pos[:, anchor]
        x, center, direction, edge, _, _, _ = self.routes.unbind(dim=1)
        start = torch.stack((x, center - direction * (edge + CROSSING_START_OFFSET)), dim=1)
        route = (pos[:, None, :2] - start).square().sum(dim=-1).argmin(dim=-1)
        self.route_ids[env_ids] = route
        self.tar_pos[env_ids, 0] = x[route]
        self.tar_pos[env_ids, 1] = center[route] + direction[route] * (edge[route] + 1.25)
        self._reset_flat_targets(env_ids, pos)
        self._update_target_heights(env_ids)
        self.start[env_ids] = (pos[:, 1] - center[route]) * direction[route]
        self.best[env_ids] = self.start[env_ids]
        self.filtered_vel[env_ids] = state.rigid_body_vel[:, anchor, :2]
        if self.config.log_step_on or self.log_jump:
            self.previous_pelvis[env_ids] = pos

    def _reset_flat_targets(self, env_ids, pos):
        flat_rows = self.flat[env_ids]
        flat_ids = env_ids[flat_rows]
        flat_pos = pos[flat_rows, :2]
        clearings = pos.new_tensor(FLAT_CLEARINGS)
        nearest = (flat_pos[:, None] - clearings).square().sum(dim=-1).argmin(dim=-1)
        origin = clearings[nearest]
        samples = torch.rand((len(flat_ids), 4), device=pos.device, generator=self.inputs.generator)
        angle = 2 * torch.pi * samples[:, 0]
        turn = angle + torch.pi * (0.5 + samples[:, 1])
        radial = torch.stack((angle.cos(), angle.sin()), dim=-1)
        radial_after_turn = torch.stack((turn.cos(), turn.sin()), dim=-1)
        first_goal = origin + radial * (2.4 + 1.9 * samples[:, 2:3])
        self.tar_pos[flat_ids, :2] = first_goal
        self.next_goal[flat_ids] = origin + radial_after_turn * (1.2 + 3.1 * samples[:, 3:4])
        self.flat_origin[flat_ids] = origin
        self.flat_best[flat_ids] = (flat_pos - first_goal).norm(dim=-1)
        self.retarget_pending[flat_ids] = flat_ids % 8 == 3

    def _target_progress(self, pos, progress, center, direction, age):
        # Credit movement up to the finish plane for crossing tasks.
        goal_progress = (self.tar_pos[:, 1] - center) * direction
        credit_position = progress.minimum(goal_progress)
        crossing_gain = (credit_position - self.best).clamp_min(0.0)
        self.best.copy_(torch.maximum(self.best, credit_position))

        # For flat tasks, score distance to the current target and reset the
        # best distance when a new target is assigned.
        retarget = self.retarget_pending & (age >= FLAT_RETARGET_SECONDS)
        target = self.tar_pos[:, :2]
        target.copy_(torch.where(retarget[:, None], self.next_goal, target))
        self.retarget_pending.logical_and_(~retarget)
        goal_distance = (pos[:, :2] - target).norm(dim=-1)
        best_distance = torch.where(retarget, goal_distance, self.flat_best)
        flat_gain = (best_distance - goal_distance).clamp_min(0.0)
        self.flat_best.copy_(torch.minimum(best_distance, goal_distance))
        return goal_distance, torch.where(self.flat, flat_gain, crossing_gain)

    def _log_crest_pose(self, pos, progress, center, direction):
        previous_progress = (self.previous_pelvis[:, 1] - center) * direction
        crosses_crest = (previous_progress < 0.0) & (progress >= 0.0)
        # Score the pelvis at the crest between samples, in either route direction.
        travel = (progress - previous_progress).clamp_min(1e-6)
        fraction = (-previous_progress / travel).clamp(0.0, 1.0)
        crest_pose = torch.lerp(self.previous_pelvis, pos, fraction[:, None])
        self.previous_pelvis.copy_(pos)
        return crosses_crest, crest_pose

    def _feet_on_log(self, state, x, center, edge, width, height):
        fx, fy, fz = state.rigid_body_pos[:, self.foot_links].unbind(dim=-1)
        along = (fy - center[:, None]).abs() / edge[:, None]
        # The upper two faces of the octagonal log mesh meet at the crest.
        surface = height[:, None] * (1.0 - (sqrt(2.0) - 1.0) * 0.5 * along)
        if self.log_jump:
            # Include the sloped faces below the crest when scoring foot support.
            flank = height[:, None] * (0.5 + (sqrt(2.0) + 1.0) * 0.5 * (1.0 - along))
            surface = torch.minimum(surface, flank)
            footprint = along <= 1.0
            min_height = (surface - 0.06).clamp_min(0.12)
        else:
            footprint = along <= sqrt(0.5)
            min_height = surface - 0.06
        above_top = (((fx - x[:, None]).abs() <= width[:, None]) & footprint
                     & (fz >= min_height) & (fz <= surface + 0.14))
        supporting = state.rigid_body_contacts[:, self.foot_links]
        return (above_top & supporting).reshape(-1, 2, 2).any(dim=-1)

    def _jump_over_log(self, state, pos, progress, valid, x, center, direction, edge, width, height):
        was_cleared = self.pelvis_cleared & ~self.log_supported
        crosses_crest, crest_pose = self._log_crest_pose(pos, progress, center, direction)
        on_log = valid & self._feet_on_log(state, x, center, edge, width, height).any(dim=-1)
        new_support = on_log & ~self.log_supported
        self.log_supported.logical_or_(on_log)
        clean = valid & ~self.log_supported
        airborne = ~state.rigid_body_contacts[:, self.foot_links].any(dim=-1)
        target_height = height + self.config.log_jump_root_clearance
        crest_in_lane = (crest_pose[:, 0] - x).abs() <= width - 0.16
        over_crest = clean & airborne & crosses_crest & crest_in_lane & (crest_pose[:, 2] >= target_height)
        new_clearance = over_crest & ~self.pelvis_cleared
        self.pelvis_cleared.logical_or_(over_crest)

        # Credit new height near the log so below-threshold jumps can still improve.
        proximity = (1.0 - progress.abs() / (edge + 0.45)).clamp_min(0.0)
        rise = ((pos[:, 2] - ROOT_HEIGHT) / (target_height - ROOT_HEIGHT).clamp_min(0.10)).clamp(0.0, 1.0)
        score = clean * airborne * proximity * rise
        height_gain = (score - self.best_jump_height).clamp_min(0.0)
        self.best_jump_height.copy_(torch.maximum(self.best_jump_height, score))
        reward = 1.5 * height_gain + 2.0 * new_clearance - 2.0 * new_support
        return was_cleared, self.pelvis_cleared & ~self.log_supported, reward, new_clearance, new_support

    def _step_on_log(self, state, pos, progress, valid, x, center, direction, edge, width, height):
        was_cleared = self.pelvis_cleared & self.both_feet_on_top
        crosses_crest, crest_pose = self._log_crest_pose(pos, progress, center, direction)
        min_height = height + ROOT_HEIGHT - self.config.log_pelvis_height_tolerance
        pelvis_over_crest = (valid & crosses_crest & ((crest_pose[:, 0] - x).abs() <= width - 0.16)
                             & (crest_pose[:, 2] >= min_height))
        new_pelvis = pelvis_over_crest & ~self.pelvis_cleared
        self.pelvis_cleared.logical_or_(pelvis_over_crest)

        feet_on_top = self._feet_on_log(state, x, center, edge, width, height) & valid[:, None]
        new_feet = (feet_on_top & ~self.feet_cleared).sum(dim=-1)
        self.feet_cleared.logical_or_(feet_on_top)
        both_on_top = feet_on_top.all(dim=-1)
        new_both_feet = both_on_top & ~self.both_feet_on_top
        self.both_feet_on_top.logical_or_(both_on_top)

        cleared = self.pelvis_cleared & self.both_feet_on_top
        reward = 0.75 * new_pelvis + 0.45 * new_feet + 0.80 * new_both_feet
        return was_cleared, cleared, reward, new_pelvis, new_both_feet

    def advance(self, state):
        anchor = self.inputs.robot.anchor_body_index
        pos = state.rigid_body_pos[:, anchor]
        vel = state.rigid_body_vel[:, anchor, :2]
        x, center, direction, edge, width, height, bridge = self.routes[self.route_ids].unbind(dim=1)
        bridge = bridge.bool() & ~self.flat
        log = ~(bridge | self.flat)
        progress = (pos[:, 1] - center) * direction
        dt = self.inputs.dt
        age = self.inputs.clock.elapsed_seconds
        approach_margin = torch.where(bridge, 0.25, 0.45)
        self.approach.copy_(self.flat | (progress < -edge - approach_margin))

        goal_distance, gain = self._target_progress(pos, progress, center, direction, age)
        filtered = torch.lerp(self.filtered_vel, vel, 0.25)
        accel = (filtered - self.filtered_vel).norm(dim=-1) / dt
        self.filtered_vel.copy_(filtered)
        accel_cost = 0.08 * (accel - 3.0).clamp(0.0, 15.0)

        # Log heights are measured from the level ground at each log station.
        ground = torch.where(bridge, self.inputs.ground_height(pos).reshape(-1), 0.0)
        upright = 1.0 - 2.0 * state.rigid_body_rot[:, anchor, :2].square().sum(dim=-1)
        fall = (age > 0.10) & ((pos[:, 2] - ground < 0.50) | (upright < 0.45))
        outside_lane = (pos[:, 0] - x).abs() > width - 0.16
        outside_flat = (pos[:, :2] - self.flat_origin).norm(dim=-1) > FLAT_LANE_RADIUS
        outside_lane = torch.where(self.flat, outside_flat, outside_lane)
        feet = state.rigid_body_pos[:, self.feet]
        fx, fy, fz = feet.unbind(dim=-1)
        in_channel = (fy - center[:, None]).abs() < RIVER["halfWidth"]
        water = bridge & (in_channel & (fz < RIVER["waterLevel"] + 0.08)).any(dim=-1)
        failure = fall | outside_lane | water

        log_events = ()
        if self.log_jump:
            log_was_cleared, log_cleared, log_reward, new_clearance, new_support = self._jump_over_log(
                state, pos, progress, log & ~failure, x, center, direction, edge, width, height,
            )
            log_events = (("jump_clearance", new_clearance), ("foot_support_on_log", new_support))
        elif self.config.log_step_on:
            log_was_cleared, log_cleared, log_reward, new_pelvis, new_both_feet = self._step_on_log(
                state, pos, progress, log & ~failure, x, center, direction, edge, width, height,
            )
            log_events = (("pelvis_clearance", new_pelvis), ("both_feet_on_top", new_both_feet))
        else:
            log_was_cleared = self.feet_cleared.all(dim=-1)
            clears = ((fx - x[:, None]).abs() < width[:, None]) & ((fy - center[:, None]).abs() < 0.15)
            over_crest = clears & (fz >= height[:, None] - 0.08)
            new_feet = (over_crest & ~self.feet_cleared).sum(dim=-1)
            self.feet_cleared.logical_or_(over_crest)
            log_cleared = self.feet_cleared.all(dim=-1)
            log_reward = 0.85 * (log & ~failure) * new_feet + 0.75 * (log & log_cleared & ~log_was_cleared)

        cleared = torch.where(bridge, self.deck_reached, log_was_cleared)
        tx, ty, tz = state.rigid_body_pos[:, self.toes].unbind(dim=-1)
        deck = (((tx - x[:, None]).abs() <= width[:, None])
                & ((ty - center[:, None]).abs() <= BRIDGE["length"] / 2)
                & ((tz - height[:, None]).abs() <= 0.12)).all(dim=-1)
        self.deck_reached.logical_or_(deck)
        maneuver = torch.where(bridge, self.deck_reached, log_cleared)
        milestone = maneuver & ~cleared & ~self.flat

        past_log = (fy - center[:, None]) * direction[:, None] > edge[:, None] + 0.08
        foot_vz = state.rigid_body_vel[:, self.feet, 2]
        landed = (log & maneuver & (upright > 0.80) & ~failure
                  & (past_log & (fz < 0.18) & (foot_vz.abs() < 0.5)).all(dim=-1))
        new_landing = landed & ~self.landed
        self.landed.logical_or_(landed)

        crossed = maneuver & (progress > edge) & (bridge | self.landed)
        can_finish = torch.where(self.flat, ~self.retarget_pending, crossed)
        settled = (can_finish & (upright > 0.80) & ~failure
                   & (goal_distance <= 0.45)
                   & (vel.norm(dim=-1) <= self.config.finish_speed))
        self.hold.copy_(torch.where(settled, self.hold + 1, 0))
        arrived = self.hold == self.config.finish_hold_ticks
        deadline = torch.where(bridge, 20.0, 10.0)
        timeout = (age >= deadline - 0.5 * dt) & ~failure & ~arrived
        self.done.copy_(failure | arrived | timeout)
        time_remaining = (1.0 - age / deadline).clamp(0.0, 1.0)
        reward = (gain - self.approach * accel_cost * dt
                  + 0.75 * (bridge & milestone) - 2.0 * failure + 8.0 * arrived
                  + self.config.early_arrival_bonus * time_remaining * arrived
                  + log_reward
                  + 2.0 * new_landing - 0.75 * (log & timeout))
        self.reward.copy_(reward)

        events = (*zip(OUTCOMES, (arrived, fall, water, outside_lane, timeout)),
                  ("attempts_finished", self.done), ("first_second_fall", fall & (age <= 1.0)),
                  ("milestone", milestone), ("landed", new_landing))
        covered = progress - self.start
        speed_window = (covered >= 0.20) & (covered <= 1.0)
        return self._metrics(log, bridge, events, log_events, vel[:, 1] * direction, speed_window, age, arrived)

    def _metrics(self, log, bridge, events, log_events, forward_speed, speed_window, age, arrived):
        metrics = {}
        tasks = [("log", log), ("bridge", bridge), ("flat", self.flat)]
        height_group = self.route_ids // LOG_ROUTES_PER_HEIGHT
        for group, label in enumerate(("log_full", "log_low", "log_mid")):
            tasks.append((label, log & (height_group == group)))
        for task, mask in tasks:
            for name, event in events:
                metrics[f"crossing/{task}/{name}"] = (mask & event).sum().float()
            if task.startswith("log"):
                for name, event in log_events:
                    metrics[f"crossing/{task}/{name}"] = (mask & event).sum().float()
            if task != "flat":
                window = mask & speed_window
                metrics[f"crossing/{task}/approach_speed_sum"] = (forward_speed * window).sum()
                metrics[f"crossing/{task}/approach_speed_samples"] = window.sum().float()
            metrics[f"crossing/{task}/arrival_seconds_sum"] = (age * (mask & arrived)).sum()
            metrics[f"crossing/{task}/active"] = mask.sum().float()
        return metrics

    def publish(self, env_ids):
        rows = slice(None) if env_ids is None else env_ids
        return {**super().publish(env_ids), CROSSING_REWARD.path: self.reward[rows],
                CROSSING_APPROACH.path: self.approach[rows], CROSSING_DONE.path: self.done[rows]}
