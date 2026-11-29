"""Checks tools/feature_robustness.py against the synthetic room. Opens no audio device.

    python3 -B tools/feature_robustness_test.py
"""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import feature_robustness as runner

CALIBRATION, GATES, PILOT_PAIRS = 14, 64, 7
# 2e-6 seconds of delay per second is 95 degrees per minute at 2.2 kHz.
DRIFT = 2e-6


def simulate(**params):
    with TemporaryDirectory() as output:
        return runner.execute(runner.validate(params, simulate=True), Path(output), simulate=True, stream=False)


def rejected(params, simulate=True):
    try:
        runner.validate(params, simulate)
    except ValueError as error:
        return str(error)
    return None


def test_calm_room():
    for a, b in ((13, 11), (15, 15)):
        report = simulate(a=a, b=b)
        assert report["decimal"] == a * b and report["matches_reference"], report["decimal"]
        assert report["retries_used"] == 0 and report["spares_unused"] == 16
        assert report["segments_scheduled"] == CALIBRATION + GATES + 2 * PILOT_PAIRS + 16
        assert report["segments_used"] == report["segments_scheduled"] - 16
        assert len(report["calibrations"]) == 1 + PILOT_PAIRS


def test_pilots_follow_drift():
    tracked = simulate(room={"drift": DRIFT})
    assert tracked["matches_reference"], tracked["gate_divergences"]
    phases = [row["constructive_phase_deg"] for row in tracked["calibrations"]]
    assert phases == sorted(phases) and phases[-1] - phases[0] >= 30, phases
    untracked = simulate(room={"drift": DRIFT}, recalibrate_every=0)
    assert not untracked["matches_reference"] and untracked["gate_divergences"]
    assert len(untracked["calibrations"]) == 1


def test_faster_drift_needs_unblended_pilots():
    assert not simulate(room={"drift": 2 * DRIFT})["matches_reference"]
    assert simulate(room={"drift": 2 * DRIFT}, pilot_blend=1)["matches_reference"]


def test_retries_spend_only_the_reserved_spares():
    # Without pilots the drift pushes cancelling gates into the margin, so retries are wanted.
    report = simulate(room={"drift": DRIFT}, recalibrate_every=0, spare_segments=3)
    assert report["retries_used"] == 3 and report["spares_unused"] == 0
    assert report["segments_scheduled"] == CALIBRATION + GATES + 3 == report["segments_used"]
    assert max(row["attempts"] for row in report["trace"]) <= 3
    assert report["gates_left_doubtful"] > report["retried_gates"]
    for row in report["trace"]:
        assert len(row["amplitudes"]) == row["attempts"]
        if row["attempts"] > 1:
            pick = min if row["type"] == "XOR" else max
            assert row["evidence"] == pick(row["amplitudes"])
    none = simulate(room={"drift": DRIFT}, recalibrate_every=0, spare_segments=0)
    assert none["retries_used"] == 0 and none["segments_scheduled"] == CALIBRATION + GATES


def test_noise_with_drift():
    report = simulate(room={"drift": DRIFT, "noise": 0.1, "seed": 3})
    assert report["matches_reference"], report["gate_divergences"]
    assert 0 < report["retries_used"] <= 16
    mean = simulate(room={"noise": 0.12, "seed": 2}, combine="mean")
    assert mean["matches_reference"]
    for row in mean["trace"]:
        assert abs(row["evidence"] - sum(row["amplitudes"]) / len(row["amplitudes"])) < 1e-12


def test_validation():
    assert rejected({}) is None
    assert "need --simulate" in rejected({"room": {"drift": DRIFT}}, simulate=False)
    assert "Unknown parameters: volume" in rejected({"volume": 1})
    assert "at most 0.08" in rejected({"left_level": 0.2})
    assert "multiple of 5" in rejected({"frequency": 2201})
    assert "0 to 15" in rejected({"a": 16})
    assert "0 to 15" in rejected({"b": 3.5})
    assert "room accepts only" in rejected({"room": {"gain": 2}})
    assert "combine" in rejected({"combine": "median"})


def test_command_line_stream():
    script = Path(__file__).with_name("feature_robustness.py")
    with TemporaryDirectory() as parent:
        run = lambda name, params: subprocess.run(
            [sys.executable, "-B", str(script), "--simulate", "--output", str(Path(parent) / name), "--params", json.dumps(params)],
            capture_output=True, text=True)
        good = run("good", {"a": 9, "b": 14, "room": {"drift": DRIFT, "noise": 0.05}})
        events = [json.loads(line) for line in good.stdout.splitlines()]
        kinds = [event["event"] for event in events]
        assert good.returncode == 0, good.stderr
        assert kinds[:2] == ["calibrating", "calibrated"] and kinds[-1] == "complete"
        assert kinds.count("gate") == GATES and kinds.count("pilot") == PILOT_PAIRS
        assert events[-1]["decimal"] == 126 and events[-1]["simulated"] is True and "trace" not in events[-1]
        assert [event["number"] for event in events if event["event"] == "gate"] == list(range(1, GATES + 1))
        assert (Path(parent) / "good" / "report.json").is_file() and (Path(parent) / "good" / "microphone.wav").is_file()
        bad = run("bad", {"a": 99})
        assert bad.returncode == 1
        assert json.loads(bad.stdout)["event"] == "error" and not (Path(parent) / "bad").exists()


if __name__ == "__main__":
    tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for test in tests:
        test()
        print(f"ok  {test.__name__}", flush=True)
    print(f"{len(tests)} passed")
