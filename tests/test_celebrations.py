"""Tests for celebrations finder, manual clip windows, and new global settings."""
import numpy as np
from fastapi.testclient import TestClient

from app import celebrate, config, main, matches, reel, sync_job
from test_review import synced_match


def test_celebrations_endpoint_requires_sync_then_returns_moments(tmp_data):
    c = TestClient(main.app)
    mid, _ = synced_match(c)
    assert c.get(f"/api/matches/{mid}/celebrations").status_code == 400

    d = matches.match_dir(mid)
    (d / "work").mkdir(exist_ok=True)
    sig = "test-sig"
    config.write_json_atomic(d / "work" / "media.json", {"signature": sig, "motion_fps": 10})
    (d / "work" / "audio.wav").write_bytes(b"")

    nb = 1200  # 120 s at 0.1 s bins
    vdb = np.full(nb, 20.0, dtype=np.float32)
    base = np.full(nb, 20.0, dtype=np.float32)
    vdb[300:340] = 27.5  # strong celebration at 30.0 s
    vdb[800:835] = 26.0  # second celebration at 80.0 s
    np.savez(
        d / "work" / "celebrate.npz",
        signature=np.array(sig),
        version=celebrate.VERSION,
        bin=celebrate.BIN,
        voice_db=vdb,
        base_db=base,
        f0=np.full(nb, 220.0, dtype=np.float32),
        claps=np.zeros(nb, dtype=np.float32),
        motion=np.ones(nb, dtype=np.float32),
        motion_base=np.ones(nb, dtype=np.float32),
    )

    res = c.get(f"/api/matches/{mid}/celebrations")
    assert res.status_code == 200
    items = res.json()["celebrations"]
    assert len(items) == 2
    assert 29.0 <= items[0]["t"] <= 31.0 and 2.0 <= items[0]["dur"] <= 3.0
    assert 79.0 <= items[1]["t"] <= 81.0


def test_manual_clip_custom_window_and_default_fallback(tmp_data):
    c = TestClient(main.app)
    mid, _ = synced_match(c)
    assert c.post(f"/api/matches/{mid}/manual-clips", json={
        "t": 42.5, "role": "batting", "label": "CLIP", "before": 1.2, "after": 2.3,
    }).status_code == 200
    assert c.post(f"/api/matches/{mid}/manual-clips", json={
        "t": 95.0, "role": "fielding", "label": "CATCH",
    }).status_code == 200

    clips = c.get(f"/api/matches/{mid}/review").json()["clips"]
    m1 = next(x for x in clips if x["source"] == "manual" and abs(x["t"] - 42.5) < 0.01)
    m2 = next(x for x in clips if x["source"] == "manual" and abs(x["t"] - 95.0) < 0.01)
    assert m1["before"] == 1.2 and m1["after"] == 2.3
    assert m2["before"] == 3.0 and m2["after"] == 3.0


def test_settings_other_names_limit_and_default_trans(tmp_data):
    c = TestClient(main.app)
    six = ["A Carter", "Al C", "Alex C", "Carter A", "A.C.", "Alex"]
    r = c.put("/api/settings", json={"other_names": six, "default_trans": "zoomin"})
    assert r.status_code == 200
    assert r.json()["other_names"] == six
    assert r.json()["default_trans"] == "zoomin"

    assert c.put("/api/settings", json={"other_names": six + ["7th"]}).status_code == 400
    assert c.put("/api/settings", json={"default_trans": "spin"}).status_code == 400

    mid, _ = synced_match(c)
    c.get(f"/api/matches/{mid}/review")
    arr = c.get(f"/api/matches/{mid}/arrange").json()
    assert arr["reel"]["trans"] == "zoomin"
    assert reel.of(matches.load(mid))["trans"] == "zoomin"


def test_default_standings_url(tmp_data):
    want = "https://springvale.spawtz.com/Leagues/Standings?SportId=0&VenueId=2&LeagueId=9&SeasonId=130&DivisionId=654"
    assert config.DEFAULT_SETTINGS["standings_url"] == want
    c = TestClient(main.app)
    res = c.get("/api/status")
    assert res.status_code == 200
    assert res.json()["settings"]["standings_url"] == want


def test_sync_stores_fielding_over1_flag(tmp_data, monkeypatch):
    c = TestClient(main.app)
    mid, _ = synced_match(c)
    with matches.edit(mid) as m:
        m["videos"] = [{"name": "a.mp4", "path": "a.mp4", "dur": 600.0}]
    called = []
    monkeypatch.setattr(sync_job, "run", lambda *a, **kw: called.append(a))
    res = c.post(f"/api/matches/{mid}/sync", json={"batting_start": 45.0, "fielding_over1": 152.5})
    assert res.status_code == 200
    assert matches.load(mid)["fielding"]["flags"]["1"] == 152.5


def test_review_includes_synced_celebration_clips_chronologically(tmp_data):
    c = TestClient(main.app)
    mid, res = synced_match(c)
    res["created"] = "2099-01-02T00:00:00"
    res["celebrations"] = [
        {"t": 120.0, "dur": 2.4, "score": 0.9, "why": "loud appeal"},
        {"t": 500.0, "dur": 3.0, "score": 0.8, "why": "big cheer"},
    ]
    config.write_json_atomic(matches.match_dir(mid) / "sync.json", res)
    clips = c.get(f"/api/matches/{mid}/review").json()["clips"]
    celebs = [x for x in clips if x["source"] == "celebration"]
    assert len(celebs) == 2
    assert celebs[0]["t"] == 120.0 and celebs[1]["t"] == 500.0
    assert celebs[0]["index"] >= 3000 and celebs[1]["index"] > celebs[0]["index"]
