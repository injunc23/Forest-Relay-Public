"""Keep the learned waypoint target fixed until the browser sends a new one."""

from protomotions.envs.control.command_source import TargetCommandSource


class BrowserTargetSource(TargetCommandSource):
    def reset(self, env_ids, anchor_pos, anchor_rot):
        self.control.tar_pos[env_ids] = anchor_pos
        self.control._update_target_heights(env_ids)

    def advance(self, state):
        pass
