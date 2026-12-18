"""Export the static IsaacLab collision geometry for the browser and training."""

import argparse
from hashlib import sha256
from itertools import product
import json
import math

import numpy as np
from scipy.spatial import ConvexHull

from world import (
    FOREST_EXTENT as EXTENT, FOREST_ORIGIN as ORIGIN, GAUGE_SOLIDS, GUARDRAIL_SOLIDS,
    PHI, RANGER_SOLID, RIVER, ROCK_CENTER, TERRAIN_SAMPLE_SPACING,
    TREE_TRUNKS, WORLD, WORLD_PATH, river_center,
)


MESH_PATH = WORLD_PATH.with_name("forest_mesh.json")
SUPPORT_PARTS = {"ground", "bridge", "landing", "log", "rock"}


def _world_digest():
    return sha256(WORLD_PATH.read_bytes()).hexdigest()


def build_parts():
    parts = []

    def add(kind, vertices, faces):
        parts.append({
            "kind": kind,
            "vertices": np.round(vertices, 7).ravel().tolist(),
            "triangles": np.asarray(faces).ravel().tolist(),
        })

    def solid(kind, points):
        points = np.array(list(points))
        hull = ConvexHull(points)
        faces = []
        for (a, b, c), plane in zip(hull.simplices, hull.equations):
            if np.dot(np.cross(points[b] - points[a], points[c] - points[a]), plane[:3]) < 0:
                b, c = c, b
            faces.append((a, b, c))
        add(kind, points, faces)

    def box(kind, x, y, z, width, height, depth):
        solid(kind, product(
            (x - width / 2, x + width / 2),
            (y - height / 2, y + height / 2),
            (z - depth / 2, z + depth / 2),
        ))

    width, bank = RIVER["halfWidth"], RIVER["bankWidth"]
    water, bed = RIVER["waterLevel"], -RIVER["depth"]
    bands = [
        (-EXTENT, 0), (-width - bank, 0), (-width, water), (-width + bank, bed),
        (width - bank, bed), (width, water), (width + bank, 0), (EXTENT, 0),
    ]
    vertices, faces = [], []
    for column, x in enumerate(np.linspace(-EXTENT, EXTENT, 4 * EXTENT + 1)):
        center = river_center(x)
        vertices.extend((x, height, center + offset) for offset, height in bands)
        if column:
            for row in range(len(bands) - 1):
                a = (column - 1) * len(bands) + row
                b = a + len(bands)
                faces.extend(((a, a + 1, b), (b, a + 1, b + 1)))
    add("ground", vertices, faces)

    octagon = [(math.sin(i * math.tau / 8), math.cos(i * math.tau / 8)) for i in range(8)]
    for tree in (*TREE_TRUNKS, RANGER_SOLID):
        x, z, height, radius = (tree[key] for key in ("x", "z", "height", "radius"))
        kind = "ranger" if tree is RANGER_SOLID else "landmark" if tree.get("landmark") else "tree"
        solid(kind, ((x + s * r, y, z + c * r)
                     for y, r in ((0, radius), (height, radius * 0.58)) for s, c in octagon))
    for kind, fixtures in (("gauge", GAUGE_SOLIDS), ("guardrail", GUARDRAIL_SOLIDS)):
        for item in fixtures:
            base = item.get("base", 0)
            box(kind, item["x"], (base + item["height"]) / 2, item["z"],
                item["width"], item["height"] - base, item["depth"])

    for log in WORLD["barriers"]:
        x, z, w, d, h = (log[k] for k in ("x", "z", "width", "depth", "height"))
        solid("log", ((end, h * (1 + s) / 2, z + c * d / 2)
                      for end in (x - w / 2, x + w / 2) for s, c in octagon))

    dodecahedron = list(product((-1, 1), repeat=3))
    for a, b in product((-1, 1), repeat=2):
        dodecahedron.extend(((0, a / PHI, b * PHI), (a / PHI, b * PHI, 0), (a * PHI, 0, b / PHI)))
    for rock in WORLD["rocks"]:
        x, z, w, d, h = (rock[k] for k in ("x", "z", "width", "depth", "height"))
        solid("rock", ((x + a * w / (2 * PHI), h * (ROCK_CENTER + b * (1 - ROCK_CENTER) / PHI),
                        z + c * d / (2 * PHI)) for a, b, c in dodecahedron))

    bridge = RIVER["bridge"]
    x, z, w, length, h, ramp = (bridge[k] for k in ("x", "z", "width", "length", "height", "rampLength"))
    left, right = x - w / 2, x + w / 2
    south, north = z - length / 2, z + length / 2
    vertices, faces = [], []
    for section, top, thickness in ((south - ramp, 0, 0.10), (south, h, 0.12),
                                    (north, h, 0.12), (north + ramp, 0, 0.10)):
        vertices.extend((
            (left, top, section), (right, top, section),
            (left, top - thickness, section), (right, top - thickness, section),
        ))

    def quad(a, b, c, d):
        faces.extend(((a, b, c), (a, c, d)))

    for a in (0, 4, 8):
        quad(a, a + 4, a + 5, a + 1)
        quad(a + 2, a + 3, a + 7, a + 6)
        quad(a, a + 2, a + 6, a + 4)
        quad(a + 1, a + 5, a + 7, a + 3)
    quad(0, 1, 3, 2)
    quad(12, 14, 15, 13)
    add("bridge", vertices, faces)

    landing = RIVER["landing"]
    box("landing", landing["x"], landing["height"] - landing["thickness"] / 2, landing["z"],
        landing["width"], landing["thickness"], landing["depth"])
    return parts


def simulator_parts():
    mesh = json.loads(MESH_PATH.read_text())
    if mesh["world_sha256"] != _world_digest():
        raise ValueError("Forest mesh is stale. Run game-runtime/forest_mesh.py in the GPC environment.")
    for part in mesh["parts"]:
        x, y, z = np.asarray(part["vertices"], dtype=np.float64).reshape(-1, 3).T
        vertices = np.column_stack((x + ORIGIN, ORIGIN - z, y))
        triangles = np.asarray(part["triangles"], dtype=np.int32).reshape(-1, 3)
        yield part["kind"], vertices, triangles


def collision_mesh(parts):
    vertices, triangles = [], []
    offset = 0
    for _, points, faces in parts:
        vertices.append(points)
        triangles.append(faces + offset)
        offset += len(points)
    return np.concatenate(vertices, dtype=np.float32), np.concatenate(triangles)


def _grid_region(points, shape, spacing):
    first = np.ceil((points.min(axis=0) - 1e-7) / spacing).astype(int)
    last = np.floor((points.max(axis=0) + 1e-7) / spacing).astype(int) + 1
    first, last = np.clip(first, 0, shape), np.clip(last, 0, shape)
    rows = slice(first[0], last[0])
    cols = slice(first[1], last[1])
    x = np.arange(rows.start, rows.stop)[:, None] * spacing
    y = np.arange(cols.start, cols.stop) * spacing
    return rows, cols, x, y


def terrain_heights(parts, shape):
    """Sample physics support heights on the simulator XY grid."""
    spacing = TERRAIN_SAMPLE_SPACING
    height = np.full(shape, -np.inf, dtype=np.float32)
    for kind, vertices, faces in parts:
        if kind not in SUPPORT_PARTS:
            continue

        for triangle in vertices[faces]:
            a, b, c = triangle
            ab, ac = b - a, c - a
            normal_z = ab[0] * ac[1] - ab[1] * ac[0]
            if normal_z <= 1e-9:
                continue
            rows, cols, x, y = _grid_region(triangle[:, :2], shape, spacing)
            dx, dy = x - a[0], y - a[1]
            u = (dx * ac[1] - dy * ac[0]) / normal_z
            v = (ab[0] * dy - ab[1] * dx) / normal_z
            inside = (u >= -1e-7) & (v >= -1e-7) & (u + v <= 1 + 1e-7)
            surface = np.where(inside, a[2] + u * ab[2] + v * ac[2], -np.inf)
            region = height[rows, cols]
            np.maximum(region, surface, out=region)

    height[~np.isfinite(height)] = 0
    return height


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the checked-in mesh matches its source.")
    args = parser.parse_args()
    parts = ",\n".join("    " + json.dumps(part, separators=(",", ":")) for part in build_parts())
    data = '{\n  "world_sha256": "' + _world_digest() + '",\n  "parts": [\n' + parts + '\n  ]\n}\n'
    if args.check:
        if MESH_PATH.read_text() != data:
            parser.exit(1, f"{MESH_PATH} is stale. Regenerate it with {__file__}.\n")
        print(f"Verified {MESH_PATH.name}")
    else:
        MESH_PATH.write_text(data)
        print(f"Wrote {MESH_PATH.name}")


if __name__ == "__main__":
    main()
