"""Generate player pose tracks and ball observations for the GitHub Pages analyzer.

The browser compares player poses with the ball’s flight to identify the
shooter before estimating motion timing and drawing joint angles. A second,
closely spaced pass follows the ball and hoop with the same ONNX detector the
browser uses for uploads, so examples and uploads read the rim the same way.
The downloaded app continues to run its full local model pipeline.

Pass --rim-only to refresh the ball and hoop pass and camera cuts without
running the pose models again. It needs onnxruntime but not Ultralytics.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"
OUTPUT = EXAMPLES / "pose-data"
MODEL_PATH = ROOT / "models" / "yolo11n-pose.pt"
BALL_MODEL_PATH = ROOT / "models" / "ebard-yolov8n.pt"
BROWSER_BALL_MODEL_PATH = ROOT / "frontend" / "public" / "analysis" / "models" / "ball-rim.onnx"
BROWSER_INPUT_SIZE = 512
SAMPLES_PER_SECOND = 12
RIM_SAMPLES_PER_SECOND = 30
# Cuts in the example clips measure 0.24 or more; arena camera flashes stay below 0.19.
CAMERA_CUT_DIFFERENCE = 0.21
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


def detect_ball_and_hoop(session, frame: np.ndarray) -> tuple[list[list[float]], list[float] | None]:
    """Run the browser detector on a letterboxed frame and return source coordinates."""
    height, width = frame.shape[:2]
    size = BROWSER_INPUT_SIZE
    scale = min(size / width, size / height)
    resized = (round(width * scale), round(height * scale))
    left, top = (size - resized[0]) // 2, (size - resized[1]) // 2
    canvas = np.full((size, size, 3), 114, np.uint8)
    canvas[top:top + resized[1], left:left + resized[0]] = cv2.resize(frame, resized, interpolation=cv2.INTER_AREA)
    tensor = (canvas[:, :, ::-1].transpose(2, 0, 1)[None] / 255).astype(np.float32)
    values = session.run(None, {session.get_inputs()[0].name: tensor})[0][0]
    ball_scores, hoop_scores = values[4], values[5]

    def box(index: int) -> tuple[float, float, float, float]:
        x, y, box_width, box_height = map(float, values[:4, index])
        return (x - left) / scale, (y - top) / scale, box_width / scale, box_height / scale

    balls: list[list[float]] = []
    candidates = np.where((ball_scores >= 0.12) & (ball_scores > hoop_scores))[0]
    for index in candidates[np.argsort(-ball_scores[candidates])]:
        x, y, ball_width, _ = box(index)
        if all(math.hypot(x - other[0], y - other[1]) > ball_width * 0.6 for other in balls):
            balls.append([round(x, 1), round(y, 1), round(float(ball_scores[index]), 3), round(ball_width, 1)])
        if len(balls) == 4:
            break
    hoop = None
    index = int(hoop_scores.argmax())
    if hoop_scores[index] >= 0.3 and hoop_scores[index] > ball_scores[index]:
        x, y, hoop_width, hoop_height = box(index)
        hoop = [round(x, 1), round(y, 1), round(float(hoop_scores[index]), 3), round(hoop_width, 1), round(hoop_height, 1)]
    return balls, hoop


def rim_pass(path: Path, session) -> tuple[list[dict], list[int]]:
    """Follow the ball and hoop closely through the clip and note camera cuts."""
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError(f"Could not open {path}")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30.0)
    stride = max(1, round(fps / RIM_SAMPLES_PER_SECOND))
    rows: list[dict] = []
    cuts: list[int] = []
    previous = None
    index = 0
    while True:
        ok, frame = capture.read()
        if not ok:
            break
        small = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (96, 54), interpolation=cv2.INTER_AREA)
        if previous is not None and float(cv2.absdiff(small, previous).mean()) / 255 >= CAMERA_CUT_DIFFERENCE:
            cuts.append(index)
        previous = small
        if index % stride == 0:
            balls, hoop = detect_ball_and_hoop(session, frame)
            rows.append({"frame": index, "balls": balls, "rim": hoop})
        index += 1
    capture.release()
    return rows, cuts


def split_tracks_at_cuts(frames: list[dict], cuts: list[int]) -> list[dict]:
    """A person cannot be followed through a camera cut, so start a new track after it."""
    if not cuts:
        return frames
    start: dict[str, int] = {}
    for row in frames:
        start.setdefault(row["track_id"], sum(cut <= row["frame"] for cut in cuts))
    result = []
    for row in frames:
        scene = sum(cut <= row["frame"] for cut in cuts)
        track_id = row["track_id"]
        result.append(row if scene == start[track_id] else {**row, "track_id": f"{track_id}-{scene}"})
    return result


def add_rim_pass(path: Path, payload: dict, session) -> dict:
    rows, cuts = rim_pass(path, session)
    return {**payload, "version": 5, "frames": split_tracks_at_cuts(payload["frames"], cuts), "cuts": cuts, "rim_frames": rows}


def write_payload(path: Path, payload: dict) -> Path:
    output = OUTPUT / f"{path.name}.json"
    output.write_text(json.dumps(payload, separators=(",", ":")) + "\n")
    return output


def generate(path: Path, model, ball_model, rim_session) -> None:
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
                scene_change = float(cv2.absdiff(gray, previous_gray).mean()) / 255.0 >= CAMERA_CUT_DIFFERENCE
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
    payload = {
        "width": width, "height": height, "fps": fps, "stride": stride,
        "frames": frames, "ball_frames": ball_frames,
    }
    output = write_payload(path, add_rim_pass(path, payload, rim_session))
    tracks = len({item["track_id"] for item in frames})
    print(f"wrote {output} ({len(frames)} person samples across {tracks} tracks)", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clip", help="Generate only the named example clip")
    parser.add_argument("--rim-only", action="store_true", help="Refresh the ball and hoop pass in existing pose data")
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    required = [BROWSER_BALL_MODEL_PATH] if args.rim_only else [MODEL_PATH, BALL_MODEL_PATH, BROWSER_BALL_MODEL_PATH]
    for checkpoint in required:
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
    try:
        import onnxruntime
    except ImportError:
        print("Install onnxruntime to generate example data: python -m pip install onnxruntime", file=sys.stderr)
        return 1
    rim_session = onnxruntime.InferenceSession(str(BROWSER_BALL_MODEL_PATH))
    if args.rim_only:
        for path in paths:
            existing = OUTPUT / f"{path.name}.json"
            payload = add_rim_pass(path, json.loads(existing.read_text()), rim_session)
            write_payload(path, payload)
            print(f"refreshed {existing} ({len(payload['rim_frames'])} hoop samples, cuts at {payload['cuts']})", flush=True)
        return 0
    from ultralytics import YOLO

    model = YOLO(str(MODEL_PATH))
    ball_model = YOLO(str(BALL_MODEL_PATH))
    for path in paths:
        generate(path, model, ball_model, rim_session)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
