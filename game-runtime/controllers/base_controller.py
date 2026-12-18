from abc import ABC, abstractmethod
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Control:
    desired_speed: float = 0
    desired_heading: float = 0
    jump: bool = False


@dataclass(frozen=True)
class Pose:
    root_position: tuple[float, float, float]
    root_rotation: tuple[float, float, float, float]
    joints: dict[str, tuple[float, float, float, float]] = field(default_factory=dict)
    vertical_speed: float = 0
    gait: float = 0
    pelvis_offset: float = 0
    goal_error: str | None = None


class BaseController(ABC):
    def reset_physics(self, pose: Pose) -> None:
        raise ValueError("The active controller does not support IsaacLab physics.")

    def set_goal(self, position: tuple[float, float]) -> tuple[float, float, float]:
        raise ValueError("Click-to-move is available in IsaacLab mode.")

    @abstractmethod
    def reset(self, pose: Pose) -> None:
        """Start a session from the provided game-space pose."""

    @abstractmethod
    def step(self, dt: float, command: Control) -> Pose:
        """Advance one tick and return a game-space pose."""
