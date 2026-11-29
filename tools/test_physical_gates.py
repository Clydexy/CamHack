"""Measure hardware gate accuracy on randomized trials after a separate calibration."""
import argparse
import csv
from itertools import product
import json
import math
from pathlib import Path
from random import Random
from statistics import mean, median, stdev

from probe_interference import (
    INPUT_DEVICE, OUTPUT_DEVICE, RATE, SEGMENT, analyze, capture, render_segments, write_recording,
)

FREQUENCY = 2200
LEFT_LEVEL = 0.027
RIGHT_LEVEL = 0.08
ADD_PHASE = 300
CANCEL_PHASE = 120
SEED = 42
THRESHOLDS = {"AND": 1.5, "OR": 0.5, "XOR": 0.5, "NOT": 0.5}
TRUTH = {"AND": (0, 0, 0, 1), "OR": (0, 1, 1, 1),
         "XOR": (0, 1, 1, 0), "NOT": (1, 0)}


def trials_for_cycle():
    trials = []
    for gate, expected in TRUTH.items():
        bits = list(product((0, 1), repeat=1 if gate == "NOT" else 2))
        for inputs, output in zip(bits, expected):
            left = inputs[0]
            right = 1 if gate == "NOT" else inputs[1]
            kind = ("silence", "right", "left", "both")[left * 2 + right]
            phase = CANCEL_PHASE if gate in ("XOR", "NOT") else ADD_PHASE
            trials.append((gate, "".join(map(str, inputs)), output, kind, phase))
    return trials


def distribution(values):
    return {"mean": mean(values), "sd": stdev(values) if len(values) > 1 else 0,
            "min": min(values), "max": max(values)}


def summarize(rows):
    correct = sum(row["correct"] for row in rows)
    return {
        "correct": correct, "trials": len(rows), "accuracy": correct / len(rows),
        "false_ones": sum(row["decoded"] > row["expected"] for row in rows),
        "false_zeros": sum(row["decoded"] < row["expected"] for row in rows),
        "amplitude_A": distribution([row["normalized_amplitude"] for row in rows]),
        "signed_margin_A": distribution([row["signed_margin"] for row in rows]),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cycles", type=int, default=20)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 2 <= args.cycles <= 60:
        parser.error("use 2–60 cycles")
    args.output.mkdir(parents=True, exist_ok=False)
    rng = Random(SEED)
    calibration = [(kind, ADD_PHASE) for kind in ("silence", "left", "right")] * 6
    rng.shuffle(calibration)
    # Warm up the stream before measuring. The calibration scale uses only
    # single-channel tones from this initial block.
    warmup = [("silence", 0)] * 2
    trials = []
    for cycle in range(1, args.cycles + 1):
        block = trials_for_cycle()
        rng.shuffle(block)
        trials.extend((cycle, *trial) for trial in block)
    segments = warmup + calibration + [(kind, phase) for _, _, _, _, kind, phase in trials]
    total_seconds = len(segments) * SEGMENT / RATE
    print(f"Capturing {len(trials)} gate trials over {total_seconds:.1f} seconds.", flush=True)
    playback = render_segments(segments, LEFT_LEVEL, FREQUENCY, RIGHT_LEVEL)
    recorded, devices, flags, missing = capture(playback, INPUT_DEVICE, OUTPUT_DEVICE)
    write_recording(args.output / "microphone.wav", recorded)
    measurements = analyze(recorded, segments, FREQUENCY)[len(warmup):]
    calibrations = measurements[:len(calibration)]
    controls = {kind: distribution([row["amplitude"] for row in calibrations if row["kind"] == kind])
                for kind in ("silence", "left", "right")}
    scale = median(row["amplitude"] for row in calibrations if row["kind"] != "silence")
    if missing or flags or not math.isfinite(scale) or scale <= 0:
        raise RuntimeError(f"Invalid capture (stream flags={flags}, missing input={missing}, scale={scale}).")
    rows = []
    for (cycle, gate, bits, expected, _, _), result in zip(trials, measurements[len(calibration):]):
        amplitude = result["amplitude"] / scale
        threshold = THRESHOLDS[gate]
        decoded = int(amplitude > threshold)
        margin = (amplitude - threshold) * (1 if expected else -1)
        rows.append({"cycle": cycle, "gate": gate, "inputs": bits, "expected": expected,
                     "decoded": decoded, "correct": decoded == expected, **result,
                     "normalized_amplitude": amplitude, "threshold": threshold,
                     "signed_margin": margin})
    by_gate = {gate: summarize([row for row in rows if row["gate"] == gate]) for gate in TRUTH}
    by_input = {
        f"{gate} {bits}": summarize([row for row in rows if row["gate"] == gate and row["inputs"] == bits])
        for gate, bits, _, _, _ in trials_for_cycle()
    }
    high = [row["amplitude"] for row in rows if row["kind"] == "both" and row["phase_deg"] == ADD_PHASE]
    low = [row["amplitude"] for row in rows if row["kind"] == "both" and row["phase_deg"] == CANCEL_PHASE]
    report = {
        "devices": devices, "frequency_hz": FREQUENCY, "sample_rate_hz": RATE,
        "left_level": LEFT_LEVEL, "right_level": RIGHT_LEVEL, "seed": SEED,
        "constructive_phase_deg": ADD_PHASE, "destructive_phase_deg": CANCEL_PHASE,
        "stream_flags": flags, "missing_input": missing,
        "recording_seconds": total_seconds, "calibration_scale": scale,
        "calibration_controls": controls, "calibration_trials": calibrations,
        "suppression_db_median": 20 * math.log10(median(high) / max(median(low), 1e-12)),
        "suppression_db_worst": 20 * math.log10(min(high) / max(max(low), 1e-12)),
        "overall": summarize(rows), "by_gate": by_gate, "by_input": by_input,
        "errors_by_cycle": {i: sum(not row["correct"] for row in rows if row["cycle"] == i)
                            for i in range(1, args.cycles + 1)},
    }
    (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    with (args.output / "trials.csv").open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({key: value for key, value in report.items()
                      if key not in ("calibration_trials", "by_input")}, indent=2))


if __name__ == "__main__":
    main()
