from protomotions.envs.context_views import EnvContext


def bind_forest_terrain(env_config):
    """Use the live heightfield's spacing for nearest-surface samples."""
    surface = env_config.observation_components.get("nearest_surface")
    if surface is not None:
        surface.static_params.pop("terrain_horizontal_scale", None)
        surface.dynamic_vars["terrain_horizontal_scale"] = EnvContext.terrain.horizontal_scale
