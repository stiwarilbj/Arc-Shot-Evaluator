import json
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

import backend.analysis.pipeline as pipeline
import backend.api.app as api_module
from backend.api.app import ANALYSIS_WORKERS, app


def test_health_reports_local_models() -> None:
    response = TestClient(app).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "local_only": True, "models_ready": True}


def test_analysis_executor_allows_concurrent_workers() -> None:
    assert ANALYSIS_WORKERS >= 2


def test_upload_rejects_unsupported_extension() -> None:
    response = TestClient(app).post(
        "/api/jobs",
        files={"file": ("notes.txt", b"not a video", "text/plain")},
    )
    assert response.status_code == 400
    assert "MP4" in response.json()["detail"]


def test_media_route_rejects_path_traversal() -> None:
    response = TestClient(app).get("/media/not-valid!/analysis.json")
    assert response.status_code == 400


def test_examples_manifest_contains_bundled_clips() -> None:
    response = TestClient(app).get("/api/examples")
    assert response.status_code == 200
    examples = response.json()
    assert len(examples) >= 12
    assert all(item["filename"] != "20.0-26.0.mp4" for item in examples)
    assert examples[0]["id"] == "example-1"
    assert examples[0]["url"].startswith("/examples/")
    assert any("LeBron-Jokes-After-Steph" in item["filename"] for item in examples)


def test_example_job_rejects_unknown_clip() -> None:
    response = TestClient(app).post("/api/examples/example-999/jobs")
    assert response.status_code == 404


def test_analysis_mode_is_explicit() -> None:
    response = TestClient(app).post("/api/examples/example-1/jobs?mode=unsupported")
    assert response.status_code == 400
    assert "normal or deep" in response.json()["detail"]


def test_shot_correction_is_separate_from_model_evidence(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-1"
    session_dir.mkdir()
    payload = {
        "analysis_version": "2.0.0",
        "session": {"id": "session-1", "fps": 30},
        "quality": {"tier": "limited", "camera_motion": 0.0, "blur_score": 0.8, "pose_coverage": 0.8},
        "shots": [{
            "id": 1,
            "outcome": "review",
            "confidence": 0.55,
            "release_frame": 30,
            "release_time": 1.0,
            "end_frame": 60,
            "release_speed_ms": None,
            "release_height_m": None,
            "entry_angle_deg": None,
            "arc_peak_m": None,
            "form": {"elbow": None, "knee": None, "shoulder": None, "hip": None},
            "flags": [],
            "evidence": {"rim_track_confidence": 0.0, "pose_confidence": 0.7},
        }],
    }
    (session_dir / "analysis.json").write_text(json.dumps(payload))
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)

    response = TestClient(app).patch("/api/sessions/session-1/shots/1", json={"outcome": "miss"})

    assert response.status_code == 200
    assert response.json()["shots"][0]["outcome"] == "miss"
    correction = json.loads((session_dir / "corrections.json").read_text())
    assert correction["shots"]["1"]["outcome"] == "miss"
    assert json.loads((session_dir / "analysis.json").read_text())["shots"][0]["outcome"] == "review"


def test_manual_attempt_is_stored_as_user_evidence(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-2"
    session_dir.mkdir()
    payload = {
        "analysis_version": "2.0.0",
        "session": {"id": "session-2", "fps": 30},
        "quality": {"tier": "limited", "camera_motion": 0.0, "blur_score": 0.8, "pose_coverage": 0.8},
        "shots": [],
    }
    (session_dir / "analysis.json").write_text(json.dumps(payload))
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)

    response = TestClient(app).post("/api/sessions/session-2/shots", json={"outcome": "miss", "release_frame": 45})

    assert response.status_code == 200
    assert response.json()["shots"][0]["evidence"]["manual"] is True
    stored = json.loads((session_dir / "corrections.json").read_text())
    assert stored["manual_shots"][0]["id"] == 1


def test_manual_attempt_can_be_corrected_without_rewriting_analysis(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-3"
    session_dir.mkdir()
    payload = {
        "analysis_version": "2.0.0",
        "session": {"id": "session-3", "fps": 30},
        "quality": {"tier": "limited", "camera_motion": 0.0, "blur_score": 0.8, "pose_coverage": 0.8},
        "shots": [],
    }
    original = json.dumps(payload)
    (session_dir / "analysis.json").write_text(original)
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)
    client = TestClient(app)

    assert client.post("/api/sessions/session-3/shots", json={"outcome": "miss", "release_frame": 45}).status_code == 200
    corrected = client.patch("/api/sessions/session-3/shots/1", json={"outcome": "make", "shooter_id": "player-1"})

    assert corrected.status_code == 200
    assert corrected.json()["shots"][0]["outcome"] == "make"
    assert corrected.json()["shots"][0]["evidence"]["shooter_id"] == "player-1"
    assert (session_dir / "analysis.json").read_text() == original


def test_manual_attempt_cannot_reuse_a_frame(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-4"
    session_dir.mkdir()
    (session_dir / "analysis.json").write_text(json.dumps({
        "session": {"id": "session-4", "fps": 30},
        "shots": [{"id": 1, "outcome": "make", "release_frame": 30, "end_frame": 60}],
    }))
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)
    client = TestClient(app)
    shots_url = "/api/sessions/session-4/shots"

    def add(frame: int):
        return client.post(shots_url, json={"outcome": "miss", "release_frame": frame})

    detected = add(30)
    assert detected.status_code == 409
    assert "already uses this frame" in detected.json()["detail"]
    assert not (session_dir / "corrections.json").exists()

    # A double-click sends the same attempt twice, and both can arrive together.
    with ThreadPoolExecutor(8) as pool:
        assert sorted(response.status_code for response in pool.map(add, [45] * 8)) == [200] + [409] * 7

    # Moving a shot frees its old frame and takes the new one.
    assert client.patch(f"{shots_url}/1", json={"release_frame": 32}).status_code == 200
    assert add(32).status_code == 409
    assert [shot["release_frame"] for shot in add(30).json()["shots"]] == [32, 45, 30]


def test_shooter_label_can_be_removed(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-5"
    session_dir.mkdir()
    (session_dir / "analysis.json").write_text(json.dumps({
        "session": {"id": "session-5", "fps": 30},
        "shots": [{"id": 1, "outcome": "make", "release_frame": 30, "evidence": {"shooter_id": "detected"}}],
    }))
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)
    client = TestClient(app)
    shots_url = "/api/sessions/session-5/shots"
    assert client.post(shots_url, json={"release_frame": 45, "shooter_id": "added"}).status_code == 200

    def labels(result: dict) -> list:
        return [shot["evidence"].get("shooter_id") for shot in result["shots"]]

    assert labels(client.patch(f"{shots_url}/1", json={"shooter_id": "player-1"}).json()) == ["player-1", "added"]
    # A later timing correction leaves the label alone.
    assert labels(client.patch(f"{shots_url}/1", json={"release_frame": 31}).json()) == ["player-1", "added"]
    client.patch(f"{shots_url}/1", json={"shooter_id": None})
    assert labels(client.patch(f"{shots_url}/2", json={"shooter_id": None}).json()) == [None, None]
    assert labels(client.get("/api/sessions/session-5").json()) == [None, None]


def test_reloaded_job_includes_saved_corrections(tmp_path, monkeypatch) -> None:
    session_dir = tmp_path / "session-6"
    session_dir.mkdir()
    result = {
        "session": {"id": "session-6", "fps": 30},
        "shots": [{"id": 1, "outcome": "make", "release_frame": 30, "end_frame": 60}],
    }
    (session_dir / "analysis.json").write_text(json.dumps(result))
    monkeypatch.setattr(api_module, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setattr(pipeline, "ANALYSIS_SESSIONS_DIR", tmp_path)
    monkeypatch.setitem(api_module.jobs, "session-6", {"id": "session-6", "status": "done", "result": result})
    client = TestClient(app)
    client.patch("/api/sessions/session-6/shots/1", json={"outcome": "miss"})
    client.post("/api/sessions/session-6/shots", json={"outcome": "miss", "release_frame": 45})

    reloaded = client.get("/api/jobs/session-6").json()

    assert reloaded["status"] == "done"
    assert [(shot["outcome"], shot["release_frame"]) for shot in reloaded["result"]["shots"]] == [("miss", 30), ("miss", 45)]
    assert result["shots"][0]["outcome"] == "make"
