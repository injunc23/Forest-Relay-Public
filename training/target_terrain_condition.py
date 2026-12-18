"""Encode the 16×16 egocentric heightmap as 32 features."""

from dataclasses import dataclass, field

from torch import nn
from protomotions.agents.base_agent.model import ProtoMotionsTensorDictModule


@dataclass
class TargetTerrainEncoderConfig:
    _target_: str = "target_terrain_condition.TargetTerrainEncoder"
    in_keys: list[str] = field(default_factory=lambda: ["terrain_height"])
    out_keys: list[str] = field(default_factory=lambda: ["terrain_features"])


class TargetTerrainEncoder(ProtoMotionsTensorDictModule):
    def __init__(self, config):
        super().__init__()
        self.in_keys = config.in_keys
        self.out_keys = config.out_keys
        self.encoder = nn.Sequential(
            nn.Conv2d(1, 8, 3, padding=1), nn.SiLU(),
            nn.Conv2d(8, 16, 3, stride=2, padding=1), nn.SiLU(),
            nn.AdaptiveAvgPool2d((2, 2)), nn.Flatten(), nn.Linear(64, 32),
        )

    def forward(self, tensordict, *args, **kwargs):
        heights = tensordict[self.in_keys[0]].reshape(-1, 1, 16, 16)
        return tensordict.set(self.out_keys[0], self.encoder(heights))
