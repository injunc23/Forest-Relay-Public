from dataclasses import dataclass
import math

from controllers.base_controller import Control, Pose
from world import WORLD

MAX_INT = 2**53 - 1


@dataclass(frozen=True)
class Reset:
    session: int
    pose: Pose
    physics: bool = False


@dataclass(frozen=True)
class Command:
    session: int
    sequence: int
    control: Control


@dataclass(frozen=True)
class Stop:
    session: int


@dataclass(frozen=True)
class Goal:
    session: int
    sequence: int
    position: tuple[float, float]


def number(value, name: str, lo: float, hi: float) -> float:
    if type(value) not in (int, float) or not lo <= value <= hi:
        raise ValueError(f"{name} must be a finite number in [{lo}, {hi}].")
    return float(value)


def counter(value, name: str) -> int:
    if type(value) is not int or not 1 <= value <= MAX_INT:
        raise ValueError(f"{name} must be a positive safe integer.")
    return value


def vector(value, name: str, size: int, limit: float) -> tuple:
    if not isinstance(value, list) or len(value) != size:
        raise ValueError(f"{name} must have {size} numbers.")
    return tuple(number(item, name, -limit, limit) for item in value)


def parse_message(msg: object) -> Reset | Command | Stop | Goal:
    if not isinstance(msg, dict):
        raise ValueError("Expected a JSON object.")
    kind = msg.get("type")
    session = counter(msg.get("session"), "session")
    if kind == "reset":
        mode = msg.get("mode", "default")
        if mode not in ("default", "physics"):
            raise ValueError("Unknown controller mode.")
        position = vector(msg.get("rootPosition"), "rootPosition", 3, WORLD["bounds"])
        rotation = vector(msg.get("rootRotation"), "rootRotation", 4, 1)
        length = math.hypot(*rotation)
        if length < 1e-6:
            raise ValueError("rootRotation must be a nonzero quaternion.")
        return Reset(session, Pose(
            position, tuple(value / length for value in rotation),
            vertical_speed=number(msg.get("verticalSpeed", 0), "verticalSpeed", -50, 50),
        ), physics=mode == "physics")
    if kind == "stop":
        return Stop(session)
    if kind == "goal":
        return Goal(session, counter(msg.get("sequence"), "sequence"),
                    vector(msg.get("position"), "position", 2, WORLD["bounds"]))
    if kind == "control":
        direction = msg.get("move")
        if not isinstance(direction, dict) or type(msg.get("jump")) is not bool:
            raise ValueError("control requires a move object and a boolean jump.")
        forward = number(direction.get("forward"), "move.forward", -1, 1)
        right = number(direction.get("right"), "move.right", -1, 1)
        speed = number(msg.get("desiredSpeed"), "desiredSpeed", 0, WORLD["maxSpeed"])
        heading = number(msg.get("desiredHeading"), "desiredHeading", -math.tau, math.tau)
        control = Control(
            desired_speed=speed if forward or right else 0,
            desired_heading=heading,
            jump=msg["jump"],
        )
        return Command(session, counter(msg.get("sequence"), "sequence"), control)
    raise ValueError("Unknown message type.")
