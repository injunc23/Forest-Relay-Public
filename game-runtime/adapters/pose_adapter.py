from controllers.base_controller import Pose


def pose_message(pose: Pose, session: int, sequence: int, timestamp: float) -> dict:
    packet = {
        "type": "pose",
        "session": session,
        "sequence": sequence,
        "timestamp": timestamp,
        "rootPosition": pose.root_position,
        "rootRotation": pose.root_rotation,
        "joints": pose.joints,
        "verticalSpeed": pose.vertical_speed,
        "gait": pose.gait,
        "pelvisOffset": pose.pelvis_offset,
    }
    if pose.goal_error:
        packet["goalError"] = pose.goal_error
    return packet
