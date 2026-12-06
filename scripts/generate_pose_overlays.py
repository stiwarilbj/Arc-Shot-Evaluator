"""Generate player pose tracks and ball observations for the GitHub Pages analyzer.

The browser compares player poses with the ball’s flight to identify the
shooter before estimating motion timing and drawing joint angles.
The downloaded app continues to run its full local model pipeline.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
from ultralytics import YOLO


ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"
OUTPUT = EXAMPLES / "pose-data"
MODEL_PATH = ROOT / "models" / "yolo11n-pose.pt"
BALL_MODEL_PATH = ROOT / "models" / "ebard-yolov8n.pt"
SAMPLES_PER_SECOND = 12
MAX_PEOPLE_PER_FRAME = 20
MAX_TRACK_GAP = 3


@dataclass
class PoseCandidate:
    box: list[float]
    keypoints: list[list[float]]
    confidence: float

    @property
    def center(self) -> tuple[float, float]:
        x1, y1, x2, y2 = self.box
        return (x1 + x2) / 2, (y1 + y2) / 2

    @property
    def height(self) -> float:
        return max(1.0, self.box[3] - self.box[1])


def pose_candidates(result, width: int, height: int) -> list[PoseCandidate]:
    keypoints = result.keypoints
    boxes = result.boxes
    if keypoints is None or boxes is None or len(keypoints) == 0:
        return []

    xy = keypoints.xy.cpu().numpy()
    point_conf = keypoints.conf.cpu().numpy() if keypoints.conf is not None else None
    box_xyxy = boxes.xyxy.cpu().numpy()
    box_conf = boxes.conf.cpu().numpy()
    candidates: list[PoseCandidate] = []
    for index, points in enumerate(xy):
        x1, y1, x2, y2 = map(float, box_xyxy[index])
        x1, x2 = max(0.0, min(width - 1.0, x1)), max(0.0, min(width - 1.0, x2))
        y1, y2 = max(0.0, min(height - 1.0, y1)), max(0.0, min(height - 1.0, y2))
        box_height = y2 - y1
        box_width = x2 - x1
        # Court players usually occupy a meaningful part of the image. This
        # drops most seated crowd poses while retaining distant guards.
        if box_height < max(44.0, height * 0.075) or box_width < max(13.0, width * 0.012):
            continue
        scores = point_conf[index] if point_conf is not None else [1.0] * len(points)
        visible = [float(score) for score in scores if float(score) >= 0.16]
        if len(visible) < 6:
            continue
        # Require shoulders or hips so the browser can normalize motion to the
        # player's body instead of comparing raw pixel movement.
        if max(float(scores[5]), float(scores[6]), float(scores[11]), float(scores[12])) < 0.16:
            continue
        confidence = float(box_conf[index]) if index < len(box_conf) else 0.0
        point_quality = sum(visible) / len(visible)
        row = [[round(float(point[0]), 2), round(float(point[1]), 2), round(float(score), 3)] for point, score in zip(points, scores, strict=True)]
        candidates.append(PoseCandidate(
            box=[round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)],
            keypoints=row,
            confidence=round(0.55 * confidence + 0.45 * point_quality, 3),
        ))
    return sorted(candidates, key=lambda item: (item.confidence, item.height), reverse=True)[:MAX_PEOPLE_PER_FRAME]


def association_cost(first: PoseCandidate, second: PoseCandidate) -> float:
    old_x, old_y = first.center
    new_x, new_y = second.center
    scale = max(1.0, (first.height + second.height) / 2)
    displacement = math.hypot((new_x - old_x) / scale, (new_y - old_y) / scale)
    height_change = abs(math.log(max(1e-3, second.height / first.height)))
    # Width/height ratios provide a weak perspective cue without making camera
    # zooms or partial occlusions break identity.
    width_change = abs(math.log(
        max(1e-3, (second.box[2] - second.box[0]) / max(1.0, first.box[2] - first.box[0]))
    ))
    return displacement + 0.34 * height_change + 0.12 * width_change


class PoseTracker:
    def __init__(self, width: int, height: int) -> None:
        self.width = width
        self.height = height
        self.tracks: dict[str, dict] = {}
        self.next_id = 1

    def update(self, frame: int, sample_index: int, candidates: list[PoseCandidate]) -> list[dict]:
        pairs: list[tuple[float, str, int]] = []
        for track_id, track in self.tracks.items():
            elapsed = sample_index - track["last_sample"]
            if elapsed > MAX_TRACK_GAP + 1:
                continue
            old = track["last"]
            previous = track.get("previous")
            predicted = old
            if previous is not None:
                old_x, old_y = old.center
                prev_x, prev_y = previous.center
                scale = min(2.5, max(1.0, elapsed / max(1, track["last_sample"] - track["previous_sample"])))
                dx = max(-old.height * 0.55, min(old.height * 0.55, (old_x - prev_x) * scale))
                dy = max(-old.height * 0.45, min(old.height * 0.45, (old_y - prev_y) * scale))
                x1, y1, x2, y2 = old.box
                predicted = PoseCandidate(
                    [x1 + dx, y1 + dy, x2 + dx, y2 + dy], old.keypoints, old.confidence
                )
            for index, candidate in enumerate(candidates):
                cost = association_cost(predicted, candidate)
                if cost <= 1.25:
                    pairs.append((cost, track_id, index))

        matches: dict[int, str] = {}
        used_tracks: set[str] = set()
        for _, track_id, index in sorted(pairs):
            if track_id in used_tracks or index in matches:
                continue
            matches[index] = track_id
            used_tracks.add(track_id)

        rows: list[dict] = []
        for index, candidate in enumerate(candidates):
            track_id = matches.get(index)
            if track_id is None:
                track_id = f"p{self.next_id:03d}"
                self.next_id += 1
                self.tracks[track_id] = {"last": candidate, "last_frame": frame, "last_sample": sample_index}
            else:
                track = self.tracks[track_id]
                track["previous"] = track["last"]
                track["previous_frame"] = track["last_frame"]
                track["previous_sample"] = track["last_sample"]
                track["last"] = candidate
                track["last_frame"] = frame
                track["last_sample"] = sample_index
            rows.append({
                "frame": frame,
                "track_id": track_id,
                "box": candidate.box,
                "keypoints": candidate.keypoints,
                "confidence": candidate.confidence,
            })
        return rows


def ball_and_rim(result) -> tuple[list[list[float]], list[float] | None, float | None]:
    balls = []
    rim = None
    rim_width = None
    if result.boxes is None:
        return balls, rim, rim_width
    boxes = result.boxes.data.cpu().tolist()
    for x1, y1, x2, y2, confidence, class_id in boxes:
        label = result.names[int(class_id)]
        if label not in {"basketball", "hoop"}:
            continue
        observation = [round((x1 + x2) / 2, 1), round((y1 + y2) / 2, 1), round(confidence, 3)]
        if label == "basketball" and len(balls) < 4:
            balls.append(observation)
        elif label == "hoop" and rim is None and confidence >= 0.45:
            rim = observation
            rim_width = round(x2 - x1, 1)
    return balls, rim, rim_width


def generate(path: Path, model: YOLO, ball_model: YOLO) -> None:
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError(f"Could not open {path}")
    width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 1280)
    height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 720)
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    stride = max(1, round(fps / SAMPLES_PER_SECOND))
    tracker = PoseTracker(width, height)
    frames: list[dict] = []
    ball_frames = []
    frame_index = 0
    sample_index = 0
    previous_gray = None
    while True:
        ok, frame = capture.read()
        if not ok:
            break
        if frame_index % stride == 0:
            gray = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (96, 54))
            if previous_gray is not None:
                scene_change = float(cv2.absdiff(gray, previous_gray).mean()) / 255.0 >= 0.4
                if scene_change:
                    # Preserve the monotonically increasing ID counter so a
                    # track after a replay/camera cut cannot reuse an old ID.
                    tracker.tracks.clear()
            previous_gray = gray
            result = model.predict(frame, verbose=False, device="cpu", conf=0.18, imgsz=960)[0]
            frames.extend(tracker.update(frame_index, sample_index, pose_candidates(result, width, height)))
            ball_result = ball_model.predict(frame, verbose=False, device="cpu", conf=0.22, imgsz=960)[0]
            balls, rim, rim_width = ball_and_rim(ball_result)
            if balls:
                ball_frames.append({"frame": frame_index, "balls": balls, "rim": rim, "rim_width_px": rim_width})
            sample_index += 1
        frame_index += 1
        if frame_index % 120 == 0:
            print(f"{path.name}: {frame_index}/{frame_count}", flush=True)
    capture.release()
    output = OUTPUT / f"{path.name}.json"
    payload = {
        "version": 4, "width": width, "height": height, "fps": fps, "stride": stride,
        "frames": frames, "ball_frames": ball_frames,
    }
    output.write_text(json.dumps(payload, separators=(",", ":")) + "\n")
    tracks = len({item["track_id"] for item in frames})
    print(f"wrote {output} ({len(frames)} person samples across {tracks} tracks)", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clip", help="Generate only the named example clip")
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for checkpoint in (MODEL_PATH, BALL_MODEL_PATH):
        if not checkpoint.exists():
            print(f"Model is missing: {checkpoint}", file=sys.stderr)
            return 1
    paths = sorted(path for path in EXAMPLES.glob("*.mp4") if path.is_file())
    if args.clip:
        paths = [path for path in paths if path.name == args.clip]
        if not paths:
            print(f"Example clip not found: {args.clip}", file=sys.stderr)
            return 1
    if not paths:
        print("No example clips found", file=sys.stderr)
        return 1
    model = YOLO(str(MODEL_PATH))
    ball_model = YOLO(str(BALL_MODEL_PATH))
    for path in paths:
        generate(path, model, ball_model)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
