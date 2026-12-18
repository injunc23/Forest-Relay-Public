"""SOMA23 hierarchy and root height shared with the browser rig."""

import json
from pathlib import Path

RIG = json.loads((Path(__file__).resolve().parents[2] / "shared" / "soma23.json").read_text())
JOINTS = {name: parent for name, parent, _ in RIG["joints"] if parent is not None}
ROOT_HEIGHT = RIG["rootHeight"]
