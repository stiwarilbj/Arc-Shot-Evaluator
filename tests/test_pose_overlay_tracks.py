from scripts.generate_pose_overlays import PoseCandidate, PoseTracker


def candidate(x: float) -> PoseCandidate:
    return PoseCandidate(
        box=[x, 100.0, x + 40.0, 250.0],
        keypoints=[[0.0, 0.0, 0.0] for _ in range(17)],
        confidence=0.9,
    )


def test_pose_tracker_keeps_people_ids_when_detection_order_changes() -> None:
    tracker = PoseTracker(1280, 720)
    first = tracker.update(0, 0, [candidate(100.0), candidate(300.0)])
    first_by_center = {row["box"][0]: row["track_id"] for row in first}

    next_frame = tracker.update(5, 1, [candidate(305.0), candidate(105.0)])
    next_by_center = {row["box"][0]: row["track_id"] for row in next_frame}

    assert first_by_center[100.0] == next_by_center[105.0]
    assert first_by_center[300.0] == next_by_center[305.0]


def test_pose_tracker_starts_a_new_id_after_a_long_gap() -> None:
    tracker = PoseTracker(1280, 720)
    first = tracker.update(0, 0, [candidate(100.0)])[0]
    after_gap = tracker.update(25, 5, [candidate(105.0)])[0]

    assert after_gap["track_id"] != first["track_id"]
