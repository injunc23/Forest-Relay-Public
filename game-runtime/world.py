"""The CPU controller and Three.js share the same obstacle layout."""

import json
import math
from pathlib import Path

WORLD_PATH = Path(__file__).resolve().parents[1] / "shared" / "world.json"
WORLD = json.loads(WORLD_PATH.read_text())
FOREST_EXTENT = math.ceil(WORLD["bounds"]) + 12
FOREST_ORIGIN = FOREST_EXTENT + 2
TERRAIN_SAMPLE_SPACING = WORLD["terrainSampleSpacing"]
RADIUS = WORLD["playerRadius"]
LIMIT = WORLD["bounds"] - RADIUS
ROCK_CENTER = WORLD["rockCenterHeightFraction"]
RIVER = WORLD["river"]
PHI = (1 + math.sqrt(5)) / 2
OCTAGON_CORNER = math.sqrt(2) - 1
BRIDGE = RIVER["bridge"]
GUARDRAIL = RIVER["guardrail"]
TREE_TRUNKS = [{**tree, "height": tree["height"] * 0.54} for tree in WORLD["trees"]]
RANGER_SOLID = {**WORLD["ranger"], "radius": 0.37, "height": 1.65}
GAUGE_SOLIDS = [{**gauge, **RIVER["gaugeCollision"]} for gauge in RIVER["gauges"]]
GUARDRAIL_SOLIDS = [
    dict(x=BRIDGE["x"] + side * (BRIDGE["width"] / 2 - GUARDRAIL["inset"]),
         z=BRIDGE["z"], width=GUARDRAIL["width"], depth=BRIDGE["length"] * GUARDRAIL["lengthFraction"],
         base=BRIDGE["height"], height=BRIDGE["height"] + GUARDRAIL["height"])
    for side in (-1, 1)
]
FIXED_SOLIDS = [*TREE_TRUNKS, RANGER_SOLID, *GAUGE_SOLIDS, *GUARDRAIL_SOLIDS]


def _overlaps(x: float, z: float, solid: dict) -> bool:
    dx, dz = abs(x - solid["x"]), abs(z - solid["z"])
    if "radius" in solid:
        return math.hypot(dx, dz) < RADIUS + solid["radius"]
    return math.hypot(max(0, dx - solid["width"] / 2), max(0, dz - solid["depth"] / 2)) < RADIUS


def rock_surface(x: float, z: float, rock: dict) -> float:
    dx = 2 * abs(x - rock["x"]) / rock["width"]
    dz = 2 * abs(z - rock["z"]) / rock["depth"]
    if dx > 1 or dx / PHI + dz > 1:
        return 0.0
    top = min(1 - dz / PHI, PHI * (1 - dx))
    return rock["height"] * (ROCK_CENTER + (1 - ROCK_CENTER) * top)


def log_surface(x: float, z: float, log: dict) -> float:
    dz = 2 * abs(z - log["z"]) / log["depth"]
    if abs(x - log["x"]) > log["width"] / 2 or dz > 1:
        return 0.0
    top = min(1 - OCTAGON_CORNER * dz, (1 - dz) / OCTAGON_CORNER)
    return log["height"] * (1 + top) / 2


def walkable_surface(x: float, z: float) -> float:
    return max(
        max((rock_surface(x, z, rock) for rock in WORLD["rocks"]), default=0.0),
        max((log_surface(x, z, log) for log in WORLD["barriers"]), default=0.0),
    )


def river_center(x: float) -> float:
    return sum(amplitude * math.sin(x / scale) for amplitude, scale in RIVER["waves"])


def on_bridge(x: float, z: float) -> bool:
    bridge = RIVER["bridge"]
    return (abs(x - bridge["x"]) <= bridge["width"] / 2
            and abs(z - bridge["z"]) <= bridge["length"] / 2 + bridge["rampLength"])


def in_river(x: float, z: float) -> bool:
    return not on_bridge(x, z) and not on_landing(x, z) and abs(z - river_center(x)) < RIVER["halfWidth"]


def on_landing(x: float, z: float) -> bool:
    landing = RIVER["landing"]
    return (abs(x - landing["x"]) <= landing["width"] / 2
            and abs(z - landing["z"]) <= landing["depth"] / 2)


def terrain_height(x: float, z: float) -> float:
    if on_landing(x, z):
        return RIVER["landing"]["height"]
    if on_bridge(x, z):
        bridge = RIVER["bridge"]
        ramp = max(0.0, abs(z - bridge["z"]) - bridge["length"] / 2)
        return bridge["height"] * (1 - ramp / bridge["rampLength"])
    bank = (abs(z - river_center(x)) - RIVER["halfWidth"]) / RIVER["bankWidth"]
    water = RIVER["waterLevel"]
    if bank >= 1:
        return 0.0
    if bank >= 0:
        return water * (1 - bank)
    return water + (water + RIVER["depth"]) * max(-1.0, bank)


def collides(x: float, y: float, z: float) -> bool:
    top = walkable_surface(x, z)
    return (
        in_river(x, z)
        or any(y < solid["height"] - 1e-6 and _overlaps(x, z, solid) for solid in FIXED_SOLIDS)
        or (top > 0 and y < top - 1e-6)
    )


def move(x: float, y: float, z: float, dx: float, dz: float) -> tuple[float, float]:
    nx, nz = min(LIMIT, max(-LIMIT, x + dx)), min(LIMIT, max(-LIMIT, z + dz))
    safe_x = x if collides(nx, y, z) or terrain_height(nx, z) > y + 0.20 else nx
    return safe_x, z if collides(safe_x, y, nz) or terrain_height(safe_x, nz) > y + 0.20 else nz


def floor(x: float, y: float, z: float) -> float:
    top = walkable_surface(x, z)
    ground = terrain_height(x, z)
    return max(
        top if 0 < top <= y + 1e-6 else ground,
        max((s["height"] for s in FIXED_SOLIDS if s["height"] <= y + 1e-6 and _overlaps(x, z, s)), default=ground),
    )


def validate_handoff(x: float, y: float, z: float) -> None:
    if abs(x) > LIMIT or abs(z) > LIMIT or y < terrain_height(x, z) - 1e-6 or collides(x, y, z):
        raise ValueError("The handoff pose is outside the forest or inside an obstacle.")


def advance_height(x, y, z, vertical_speed, dt, jump):
    """Integrate gravity and land on a solid. The caller checks jump eligibility."""
    ground = floor(x, y, z)
    if jump and vertical_speed <= 0:
        vertical_speed = WORLD["jumpSpeed"]
    vertical_speed -= WORLD["gravity"] * dt
    next_y = y + vertical_speed * dt
    grounded = next_y <= ground
    return max(ground, next_y), 0.0 if grounded else vertical_speed, grounded
