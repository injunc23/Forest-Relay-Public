"""Conversions between ProtoMotions and the browser's game space."""

import math


def simulator_rotation(rotation) -> tuple[float, float, float, float]:
    # Conjugate an XYZW rotation by the same right-handed basis change.
    x, y, z, w = rotation
    return (x, z, -y, w)


def heading_quaternion(heading: float) -> tuple[float, float, float, float]:
    # Rotate the character's +Z forward axis about +Y.
    return (0.0, math.sin(heading / 2), 0.0, math.cos(heading / 2))


def quaternion_heading(rotation: tuple[float, float, float, float]) -> float:
    x, y, z, w = rotation
    return math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y))
