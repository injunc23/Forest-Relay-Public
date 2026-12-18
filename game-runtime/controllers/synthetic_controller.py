import math

from adapters.coordinate_conversion import heading_quaternion, quaternion_heading
from controllers.base_controller import BaseController, Control, Pose
from world import WORLD, advance_height, floor, move, validate_handoff


class SyntheticController(BaseController):
    """An independent, deterministic, CPU simulation for one browser session."""

    def __init__(self) -> None:
        self.reset(Pose(tuple(WORLD["spawn"]), heading_quaternion(0)))

    def reset(self, pose: Pose) -> None:
        x, y, z = pose.root_position
        validate_handoff(x, y, z)
        self.x, self.y, self.z = x, y, z
        self.heading = quaternion_heading(pose.root_rotation)
        self.vertical_speed = pose.vertical_speed
        self.gait = pose.gait
        self.phase = 0.0

    def step(self, dt: float, command: Control) -> Pose:
        # Match the frontend's collision substeps at the 30 Hz network rate.
        count = max(1, math.ceil(dt * 60))
        for index in range(count):
            self._step(dt / count, command, index == 0 and command.jump)
        return Pose(
            (self.x, self.y, self.z), heading_quaternion(self.heading),
            vertical_speed=self.vertical_speed, gait=self.gait,
        )

    def _step(self, dt: float, command: Control, jump: bool) -> None:
        desired_speed = command.desired_speed
        if desired_speed:
            turn = math.remainder(command.desired_heading - self.heading, math.tau)
            self.heading += math.copysign(min(abs(turn), 13 * dt), turn)

        x, z = move(
            self.x, self.y, self.z,
            math.sin(command.desired_heading) * desired_speed * dt,
            math.cos(command.desired_heading) * desired_speed * dt,
        )
        jump = jump and self.y <= floor(self.x, self.y, self.z) + 1e-6
        next_y, self.vertical_speed, grounded = advance_height(x, self.y, z, self.vertical_speed, dt, jump)

        speed = math.hypot(x - self.x, z - self.z) / dt
        self.x, self.y, self.z = x, next_y, z
        self.phase = (self.phase + speed * 3.2 * dt) % math.tau
        swing = math.sin(self.phase) * min(1, speed / WORLD["maxSpeed"]) if grounded else 0
        self.gait += (swing - self.gait) * min(1, dt * 18)
