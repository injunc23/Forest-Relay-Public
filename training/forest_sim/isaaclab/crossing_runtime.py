"""IsaacLab reset sampler for logs, bridge crossings, and flat replay."""

import torch

from protomotions.utils.rotations import quat_mul, quat_rotate

from crossing_pilot import (
    CROSSING_START_OFFSET,
    FLAT_CLEARINGS,
    FOOT_NAMES,
    LOG_ROUTES_PER_HEIGHT,
    LOG_SUPPORT_FORCE,
    flat_slots,
    route_table,
)


def build_crossing_simulator(**kwargs):
    """Create the simulator after the launcher starts IsaacSim."""
    from protomotions.simulator.isaaclab.simulator import IsaacLabSimulator

    class UncappedCrossingSimulator(IsaacLabSimulator):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self.crossing_ticks = 0
            self.crossing_routes = torch.tensor(route_table(), device=self.device)
            self.spawn_random = torch.Generator(device=self.device).manual_seed(torch.initial_seed())
            self.world_size = torch.distributed.get_world_size() if torch.distributed.is_initialized() else 1
            self.flat_clearings = self.crossing_routes.new_tensor(FLAT_CLEARINGS)
            if self.contacts_enabled:
                names = self.robot_config.kinematic_info.body_names
                self.foot_links = [names.index(name) for name in FOOT_NAMES]
                self.foot_contact_rows = [self.contact_layout.body_index[name] for name in FOOT_NAMES]
                self.terrain_contact = self.contact_layout.partner_index["terrain"]

        def get_robot_state(self, env_ids=None):
            state = super().get_robot_state(env_ids)
            if self.contacts_enabled:
                # Publish upward terrain support in common body order for crossing control.
                forces = self.get_contact_forces(env_ids)
                state.rigid_body_contacts = torch.zeros_like(state.rigid_body_pos[..., 0], dtype=torch.bool)
                state.rigid_body_contacts[:, self.foot_links] = (
                    forces[:, self.foot_contact_rows, self.terrain_contact, 2] > LOG_SUPPORT_FORCE
                )
            return state

        @property
        def samples_seen(self):
            return self.crossing_ticks * self.num_envs * self.world_size

        def step(self, *args, **kwargs):
            super().step(*args, **kwargs)
            self.crossing_ticks += 1

        def reset_envs(self, new_states, new_object_states=None, env_ids=None):
            if env_ids is None:
                env_ids = torch.arange(self.num_envs, device=self.device)
            samples = torch.rand((len(env_ids), 4), device=self.device, generator=self.spawn_random)
            log_route = (samples[:, 0] * LOG_ROUTES_PER_HEIGHT).long() + self._log_route_offset(len(env_ids))
            bridge_offset = len(self.crossing_routes) - 2
            route = torch.where(env_ids % 2 == 0, log_route, bridge_offset + (samples[:, 0] * 2).long())
            x, center, direction, edge, *_ = self.crossing_routes[route].unbind(dim=1)
            # Widen the starts as the low and medium logs phase out.
            spread = min(self.samples_seen / 10_000_000, 1.0)
            x = x + (samples[:, 1] - 0.5) * (0.20 + 0.65 * spread)
            approach = CROSSING_START_OFFSET + (samples[:, 2] - 0.5) * (0.12 + 0.36 * spread)
            approach = approach + (route >= bridge_offset) * spread * 0.55 * samples[:, 2]
            approach = approach - 0.25 * ((route >= LOG_ROUTES_PER_HEIGHT) & (route < bridge_offset))
            y = center - direction * (edge + approach)

            root_rot = new_states.root_rot
            qx, qy, qz, qw = root_rot.unbind(dim=1)
            facing = torch.atan2(2 * (qw * qz - qy * qx), 1 - 2 * (qx.square() + qz.square()))
            desired = (direction > 0) * torch.pi + (samples[:, 3] - 0.5) * (0.15 + 0.90 * spread)
            is_flat = flat_slots(env_ids)
            clearing = self.flat_clearings[(samples[:, 0] * len(FLAT_CLEARINGS)).long()]
            x = torch.where(is_flat, clearing[:, 0] + (samples[:, 1] - 0.5) * 0.4, x)
            y = torch.where(is_flat, clearing[:, 1] + (samples[:, 2] - 0.5) * 0.4, y)
            desired = torch.where(is_flat, 2 * torch.pi * samples[:, 3], desired)
            half_angle = (desired - facing) / 2
            zero = torch.zeros_like(half_angle)
            rotation = torch.stack((zero, zero, half_angle.sin(), half_angle.cos()), dim=1)
            new_states.root_rot = quat_mul(rotation, root_rot, True)
            new_states.root_vel = quat_rotate(rotation, new_states.root_vel, True)
            new_states.root_ang_vel = quat_rotate(rotation, new_states.root_ang_vel, True)
            new_states.root_pos[:, 0] = x
            new_states.root_pos[:, 1] = y
            super().reset_envs(new_states, new_object_states, env_ids)

        def _log_route_offset(self, count):
            samples_seen = self.samples_seen
            low = 0.55 * max(0.0, 1.0 - samples_seen / 4_000_000)
            middle = 0.30 * max(0.0, 1.0 - samples_seen / 10_000_000)
            draw = torch.rand(count, device=self.device, generator=self.spawn_random)
            return LOG_ROUTES_PER_HEIGHT * ((draw < low).long() + 2 * ((draw >= low) & (draw < low + middle)))

    return UncappedCrossingSimulator(**kwargs)
