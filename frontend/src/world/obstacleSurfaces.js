const phi = (1 + Math.sqrt(5)) / 2;
const octagonCorner = Math.SQRT2 - 1;

// The same dodecahedron and cylinder used to render the forest.
export function walkableSurface(world, x, z) {
  let height = 0;
  const center = world.rockCenterHeightFraction;
  for (const rock of world.rocks) {
    const dx = 2 * Math.abs(x - rock.x) / rock.width;
    const dz = 2 * Math.abs(z - rock.z) / rock.depth;
    if (dx > 1 || dx / phi + dz > 1) continue;
    const top = Math.min(1 - dz / phi, phi * (1 - dx));
    height = Math.max(height, rock.height * (center + (1 - center) * top));
  }
  for (const log of world.barriers) {
    const dz = 2 * Math.abs(z - log.z) / log.depth;
    if (Math.abs(x - log.x) > log.width / 2 || dz > 1) continue;
    const top = Math.min(1 - octagonCorner * dz, (1 - dz) / octagonCorner);
    height = Math.max(height, log.height * (1 + top) / 2);
  }
  return height;
}
