"""Test simultaneous acoustic gates and run the physical multiplier in pairs."""
import argparse
from array import array
import json
import math
from pathlib import Path
from random import Random
from statistics import median

from probe_interference import (
    BLOCK, INPUT_DEVICE, OUTPUT_DEVICE, RATE, SEGMENT, capture, render_segments, write_recording,
)
from run_physical_multiplier import KINDS, OFFSET, WINDOW, load_wiring
from test_physical_gates import THRESHOLDS, trials_for_cycle

FREQUENCIES = (2050, 2200, 2450, 2700, 3050, 3350)
LEVEL = 0.055
PHASES = (0, 90, 180, 270)
SILENCE = array("f", [0]) * (SEGMENT * 2)


def detector(frequency):
    omega = math.tau * frequency / RATE
    sine = [math.sin(omega * i) * 2 / WINDOW for i in range(WINDOW)]
    cosine = [math.cos(omega * i) * 2 / WINDOW for i in range(WINDOW)]
    return lambda window: math.hypot(math.sumprod(window, sine), math.sumprod(window, cosine))


def read_window(samples, index):
    start = index * SEGMENT + OFFSET
    return samples[start:start + WINDOW]


def record(path, segments, callback=None, frames_per_buffer=BLOCK):
    playback = array("f")
    for segment in segments:
        playback.extend(segment)
    samples, devices, flags, missing = capture(playback, INPUT_DEVICE, OUTPUT_DEVICE, on_segment=callback, frames_per_buffer=frames_per_buffer)
    write_recording(path, samples)
    if flags or missing:
        raise RuntimeError(f"Invalid stream: flags={flags}, missing={missing}")
    return [read_window(samples, index) for index in range(len(segments))], devices


def survey(output):
    recipe = [("left", 0), ("right", 0)] + [("both", phase) for phase in PHASES]
    segments = [SILENCE] * 3
    for frequency in FREQUENCIES:
        signal = render_segments(recipe, LEVEL, frequency, LEVEL)
        segments.extend(signal[i:i + len(SILENCE)] for i in range(0, len(signal), len(SILENCE)))
    captures, devices = record(output / "survey.wav", segments)
    candidates = []
    for i, frequency in enumerate(FREQUENCIES):
        measure = detector(frequency)
        floor = max(max(map(measure, captures[:3])), 1e-9)
        start = 3 + i * len(recipe)
        left, right, *both = map(measure, captures[start:start + len(recipe)])
        if min(left, right) <= 0:
            continue
        x = both[0] ** 2 - both[2] ** 2
        y = both[1] ** 2 - both[3] ** 2
        scale = min(left, right)
        candidates.append({
            "frequency": frequency, "left": LEVEL * scale / left, "right": LEVEL * scale / right,
            "phase": math.degrees(math.atan2(y, x)) % 360, "survey_signal_to_floor": scale / floor,
            "phase_modulation": min(1, math.hypot(x, y) / (4 * left * right)),
        })
    (output / "survey.json").write_text(json.dumps(candidates, indent=2) + "\n")
    candidates.sort(key=lambda row: row["survey_signal_to_floor"] * row["phase_modulation"], reverse=True)
    selected = [row for row in candidates if row["survey_signal_to_floor"] >= 5 and row["phase_modulation"] >= .4][:2]
    print("Selected carriers:", selected, flush=True)
    if len(selected) < 2:
        raise RuntimeError("The survey could not identify two usable carriers.")
    return selected, devices


def tone_bank(lane):
    return {(kind, invert): render_segments(
        [(kind, (lane["phase"] + 180 * invert) % 360)],
        lane["left"], lane["frequency"], lane["right"],
    ) for kind in KINDS for invert in (False, True)}


def combine(tones):
    if len(tones) == 1:
        return tones[0]
    return array("f", (left + right for left, right in zip(*tones, strict=True)))


def controls(banks):
    return [SILENCE, SILENCE] + [bank[kind, False] for bank in banks
                                 for _ in range(3) for kind in ("left", "right")]


def calibrate(captures, detectors):
    scales, leakage = [], []
    for lane, measure in enumerate(detectors):
        own = 2 + lane * 6
        other = 2 + (1 - lane) * 6
        solo = list(map(measure, captures[own:own + 6]))
        floor = max(max(map(measure, captures[:2])), 1e-9)
        if min(median(solo[::2]), median(solo[1::2])) < 5 * floor:
            raise RuntimeError(f"Lane {lane + 1} failed its independent calibration.")
        scale = median(solo)
        scales.append(scale)
        leak = median(map(measure, captures[other:other + 6]))
        leakage.append(20 * math.log10(max(leak, 1e-12) / scale))
    return scales, leakage


def validate(output, banks, detectors):
    segments = controls(banks)
    count = len(segments)
    plan = []
    random = Random(2026)
    for _ in range(3):
        groups = [trials_for_cycle(), trials_for_cycle()]
        for group in groups:
            random.shuffle(group)
        for pair in zip(*groups, strict=True):
            segments.append(combine([bank[kind, gate in ("NOT", "XOR")]
                                     for bank, (gate, _, _, kind, _) in zip(banks, pair, strict=True)]))
            plan.append(pair)
    captures, _ = record(output / "simultaneous-gates.wav", segments)
    scales, leakage = calibrate(captures[:count], detectors)
    rows = []
    for index, (pair, window) in enumerate(zip(plan, captures[count:], strict=True)):
        for lane, (gate, bits, expected, kind, _) in enumerate(pair):
            level = detectors[lane](window) / scales[lane]
            threshold = THRESHOLDS[gate]
            rows.append({"window": index, "lane": lane, "gate": gate, "inputs": bits, "signal": kind,
                         "expected": expected, "output": int(level > threshold), "amplitude": level,
                         "margin": (level - threshold) * (1 if expected else -1)})
    return rows, leakage


def make_batches(wiring, width):
    pending = list(wiring["gates"])
    ready_wires = {"zero", *(f"{label}{i}" for label in "ab" for i in range(len(wiring["outputs"]) // 2))}
    batches = []
    while pending:
        ready = [gate for gate in pending if all(wire in ready_wires for wire in gate["inputs"])][:width]
        if not ready:
            raise ValueError("Circuit has unavailable dependencies.")
        batches.append(ready)
        for gate in ready:
            ready_wires.add(gate["id"])
            pending.remove(gate)
    return batches


def multiplier(output, banks, detectors, a, b):
    wiring = load_wiring()
    batches = make_batches(wiring, len(banks))
    setup = controls(banks)
    calibration, readings = [], []
    inputs = {f"{label}{i}": number >> i & 1
              for label, number in (("a", a), ("b", b)) for i in range(4)}
    inputs["zero"] = 0
    values = inputs.copy()
    scales = None

    def measured(index, samples, playback):
        nonlocal scales
        window = read_window(samples, index)
        batch = index - len(setup)
        if batch < 0:
            calibration.append(window)
            if batch == -1:
                scales, _ = calibrate(calibration, detectors)
        else:
            for lane, gate in enumerate(batches[batch]):
                amplitude = detectors[lane](window) / scales[lane]
                threshold = THRESHOLDS[gate["type"]]
                result = int(amplitude > threshold)
                readings.append({"gate": gate["id"], "batch": batch, "lane": lane,
                                 "inputs": [values[wire] for wire in gate["inputs"]],
                                 "type": gate["type"], "amplitude": amplitude,
                                 "threshold": threshold, "output": result})
                values[gate["id"]] = result
        if -1 <= batch < len(batches) - 1:
            signals = []
            for bank, gate in zip(banks, batches[batch + 1]):
                left, right = [values[wire] for wire in gate["inputs"]]
                signals.append(bank[KINDS[left * 2 + right], gate["type"] == "XOR"])
            start = (index + 1) * len(SILENCE)
            playback[start:start + len(SILENCE)] = combine(signals)

    record(output / "multiplier.wav", setup + [SILENCE] * len(batches), measured)
    bits = "".join(str(values[wire]) for wire in reversed(wiring["outputs"]))
    # Reference values are evaluated only after every microphone capture.
    check = inputs.copy()
    operations = {"AND": int.__and__, "OR": int.__or__, "XOR": int.__xor__}
    for gate in wiring["gates"]:
        check[gate["id"]] = operations[gate["type"]](*(check[wire] for wire in gate["inputs"]))
    return {"operands": [a, b], "binary": bits, "decimal": int(bits, 2), "expected": a * b,
            "gates": len(readings), "batches": len(batches),
            "parallel_batches": sum(len(batch) == 2 for batch in batches),
            "gate_seconds": len(batches) * SEGMENT / RATE,
            "divergences": [row for row in readings if row["output"] != check[row["gate"]]],
            "trace": readings}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=False)
    print("Surveying six carriers.", flush=True)
    lanes, devices = survey(output)
    detectors = [detector(lane["frequency"]) for lane in lanes]
    banks = [tone_bank(lane) for lane in lanes]
    print("Testing 42 simultaneous gate pairs.", flush=True)
    rows, leakage = validate(output, banks, detectors)
    correct = [sum(row["output"] == row["expected"] for row in rows if row["lane"] == lane)
               for lane in range(2)]
    report = {"devices": devices, "lanes": lanes, "trials": len(rows), "correct_by_lane": correct,
              "solo_leakage_db": leakage, "closest_signed_margin": min(row["margin"] for row in rows),
              "gate_trials": rows}
    target = output / "report.json"
    target.write_text(json.dumps(report, indent=2) + "\n")
    print(f"Simultaneous gates: {sum(correct)}/{len(rows)}. Running the real multiplier.", flush=True)
    report["multiplier"] = multiplier(output, banks, detectors, 13, 11)
    target.write_text(json.dumps(report, indent=2) + "\n")
    summary = {key: value for key, value in report.items() if key != "gate_trials"}
    summary["multiplier"] = {key: value for key, value in report["multiplier"].items() if key != "trace"}
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
