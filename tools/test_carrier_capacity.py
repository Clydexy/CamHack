"""Measure how many acoustic carriers can independently decode on this MacBook."""
import argparse
from array import array
import ctypes as ct
import json
import math
import sys
import time
from pathlib import Path
from random import Random
from statistics import median

from probe_interference import RATE, SEGMENT, render_segments
from run_physical_multiplier import KINDS, OFFSET, WINDOW, load_wiring
from test_multicarrier import SILENCE, make_batches, read_window, record, tone_bank
from test_physical_gates import THRESHOLDS, trials_for_cycle

FREQUENCIES = (1820, 1935, 2050, 2135, 2200, 2325, 2450, 2575, 2700, 2815,
               2945, 3050, 3190, 3350, 3465, 3625, 3765, 3890, 4055, 4190)
SURVEY_LEVEL = .055
# Preserve headroom even when every tone peaks at once. No clipping or limiter.
CHANNEL_BUDGET = .27
if sys.platform == "darwin":
    _ACCELERATE = ct.CDLL("/System/Library/Frameworks/Accelerate.framework/Accelerate")
    _VADD = _ACCELERATE.vDSP_vadd
    _VADD.argtypes = [ct.c_void_p, ct.c_long, ct.c_void_p, ct.c_long,
                      ct.c_void_p, ct.c_long, ct.c_ulong]
    _VADD.restype = None
    _DOT = _ACCELERATE.vDSP_dotpr
    _DOT.argtypes = [ct.c_void_p, ct.c_long, ct.c_void_p, ct.c_long,
                     ct.POINTER(ct.c_float), ct.c_ulong]
    _DOT.restype = None
    _np = None
else:
    # Accelerate is macOS-only; numpy provides the same float32 add and dot.
    import numpy as _np
EXTRA_FREQUENCIES = (4275, 4385, 4515, 4635, 4780, 4915, 5060, 5225, 5390, 5515, 5665, 5815)


class Detector:
    def __init__(self, frequency):
        angle = math.tau * frequency / RATE
        self.frequency = frequency
        self.sine = array("f", (math.sin(angle * i) * 2 / WINDOW for i in range(WINDOW)))
        self.cosine = array("f", (math.cos(angle * i) * 2 / WINDOW for i in range(WINDOW)))

    def phasor(self, window):
        if _np is not None:
            samples = _np.frombuffer(window, dtype=_np.float32)
            return complex(_np.dot(samples, _np.frombuffer(self.sine, dtype=_np.float32)),
                           _np.dot(samples, _np.frombuffer(self.cosine, dtype=_np.float32)))
        source = window.buffer_info()[0]
        real, imaginary = ct.c_float(), ct.c_float()
        _DOT(source, 1, self.sine.buffer_info()[0], 1, ct.byref(real), WINDOW)
        _DOT(source, 1, self.cosine.buffer_info()[0], 1, ct.byref(imaginary), WINDOW)
        return complex(real.value, imaginary.value)

    def amplitude(self, window):
        return abs(self.phasor(window))


def mix(parts):
    output = array("f", SILENCE)
    if _np is not None:
        total = _np.frombuffer(output, dtype=_np.float32)
        for part in parts:
            _np.add(total, _np.frombuffer(part, dtype=_np.float32), out=total)
        return output
    destination = output.buffer_info()[0]
    for part in parts:
        _VADD(destination, 1, part.buffer_info()[0], 1, destination, 1, len(output))
    return output


def survey(folder, frequencies=FREQUENCIES):
    segments = [SILENCE] * 4
    for frequency in frequencies:
        left = render_segments([("left", 0)], SURVEY_LEVEL, frequency, SURVEY_LEVEL)
        right = render_segments([("right", 0)], SURVEY_LEVEL, frequency, SURVEY_LEVEL)
        segments.extend([left, right, left, right])
    captures, devices = record(folder / "survey.wav", segments)
    candidates = []
    for i, frequency in enumerate(frequencies):
        detector = Detector(frequency)
        floor = max(max(map(detector.amplitude, captures[:4])), 1e-9)
        start = 4 + i * 4
        left, right, left_again, right_again = map(detector.phasor, captures[start:start + 4])
        pairs = [left * right.conjugate(), left_again * right_again.conjugate()]
        coherence = abs(sum(pairs)) / max(sum(map(abs, pairs)), 1e-12)
        phase = math.degrees(math.atan2(sum(pairs).imag, sum(pairs).real)) % 360
        left_level = median([abs(left), abs(left_again)])
        right_level = median([abs(right), abs(right_again)])
        if not min(left_level, right_level):
            continue
        scale = min(left_level, right_level)
        candidates.append({"frequency": frequency, "phase": phase,
                           "left": SURVEY_LEVEL * scale / left_level,
                           "right": SURVEY_LEVEL * scale / right_level,
                           "signal_to_floor": scale / floor, "phase_coherence": coherence})
    candidates.sort(key=lambda x: x["signal_to_floor"] * x["phase_coherence"], reverse=True)
    (folder / "survey.json").write_text(json.dumps(candidates, indent=2) + "\n")
    return [row for row in candidates if row["signal_to_floor"] >= 6 and row["phase_coherence"] >= .93], devices


def settings(candidates, count):
    lanes = candidates[:count]
    factor = min(1, CHANNEL_BUDGET / max(sum(lane[side] for lane in lanes) for side in ("left", "right")))
    adjusted = [{**lane, "left": lane["left"] * factor, "right": lane["right"] * factor}
                for lane in lanes]
    return adjusted, [tone_bank(lane) for lane in adjusted], [Detector(lane["frequency"]) for lane in adjusted]


def calibration(banks):
    left = mix([bank["left", False] for bank in banks])
    right = mix([bank["right", False] for bank in banks])
    return [SILENCE, SILENCE, left, right, left, right]


def get_scales(captures, detectors):
    scales = []
    for detector in detectors:
        floor = max(max(map(detector.amplitude, captures[:2])), 1e-9)
        left, right, left_again, right_again = map(detector.amplitude, captures[2:])
        scale = median([left, right, left_again, right_again])
        if scale < 4 * floor:
            raise ValueError(f"{detector.frequency} Hz is {scale / floor:.2f}× the noise floor, below the 4× calibration minimum.")
        scales.append(scale)
    return scales


def validate(folder, candidates, count, cycles, seed, label):
    lanes, banks, detectors = settings(candidates, count)
    segments = calibration(banks)
    start = len(segments)
    plan = []
    random = Random(seed)
    for _ in range(cycles):
        groups = [trials_for_cycle() for _ in lanes]
        for group in groups:
            random.shuffle(group)
        for cases in zip(*groups, strict=True):
            segments.append(mix([bank[kind, gate in ("XOR", "NOT")]
                                 for bank, (gate, _, _, kind, _) in zip(banks, cases, strict=True)]))
            plan.append(cases)
    samples, _ = record(folder / f"{label}.wav", segments, frames_per_buffer=2048)
    scales = get_scales(samples[:start], detectors)
    errors = []
    minimum = math.inf
    by_lane = [0] * count
    concurrent_nonzero_windows = 0
    for i, (cases, window) in enumerate(zip(plan, samples[start:], strict=True)):
        concurrent_nonzero_windows += all(case[3] != "silence" for case in cases)
        for j, (gate, inputs, expected, _, _) in enumerate(cases):
            amplitude = detectors[j].amplitude(window) / scales[j]
            threshold = THRESHOLDS[gate]
            output = int(amplitude > threshold)
            minimum = min(minimum, (amplitude - threshold) * (1 if expected else -1))
            by_lane[j] += output == expected
            if output != expected:
                errors.append({"window": i, "frequency": lanes[j]["frequency"], "gate": gate,
                               "inputs": inputs, "expected": expected, "output": output,
                               "amplitude": amplitude, "threshold": threshold})
    return {"carriers": count, "correct": sum(by_lane), "trials": len(plan) * count,
            "correct_by_lane": by_lane, "minimum_margin": minimum, "errors": errors,
            "all_carriers_driven_windows": concurrent_nonzero_windows,
            "frequencies": [lane["frequency"] for lane in lanes]}


def stress(folder, candidates, count, buffer_size=512):
    lanes, banks, detectors = settings(candidates, count)
    segments = calibration(banks)
    start = len(segments)
    plan = []
    # All frequencies transmit in every window, including destructive cases
    # whose ideal microphone amplitude is zero.
    cases = [("AND", "left", 0), ("AND", "right", 0), ("AND", "both", 1),
             ("XOR", "both", 0), ("XOR", "left", 1), ("OR", "both", 1)]
    for cycle in range(3):
        patterns = [[case] * count for case in cases]
        patterns += [[cases[(index + step + cycle) % len(cases)] for index in range(count)]
                     for step in range(len(cases))]
        for pattern in patterns:
            segments.append(mix([bank[kind, gate == "XOR"]
                                 for bank, (gate, kind, _) in zip(banks, pattern, strict=True)]))
            plan.append(pattern)
    samples, devices = record(folder / f"all-driven-{count}.wav", segments, frames_per_buffer=buffer_size)
    scales = get_scales(samples[:start], detectors)
    errors = []
    smallest_margin = math.inf
    for index, (window, pattern) in enumerate(zip(samples[start:], plan, strict=True)):
        for lane, (gate, kind, expected) in enumerate(pattern):
            amplitude = detectors[lane].amplitude(window) / scales[lane]
            threshold = THRESHOLDS[gate]
            margin = (amplitude - threshold) * (1 if expected else -1)
            smallest_margin = min(smallest_margin, margin)
            if int(amplitude > threshold) != expected:
                errors.append({"window": index, "carrier": lanes[lane]["frequency"],
                               "gate": gate, "signal": kind, "expected": expected,
                               "amplitude": amplitude, "threshold": threshold})
    return {"devices": devices, "carriers": count, "windows": len(plan), "trials": len(plan) * count,
            "correct": len(plan) * count - len(errors), "minimum_margin": smallest_margin,
            "frequencies": [lane["frequency"] for lane in lanes], "errors": errors}


def balance_for_run(folder, lanes, banks, detectors):
    """Adjust the stored profile to the current room and speaker levels."""
    captures, _ = record(folder / "preflight.wav", calibration(banks),
                         frames_per_buffer=2048)
    get_scales(captures, detectors)
    tuned = []
    for lane, detector in zip(lanes, detectors, strict=True):
        left, right, left_again, right_again = map(detector.phasor, captures[2:])
        response = left * right.conjugate() + left_again * right_again.conjugate()
        left_level = (abs(left) + abs(left_again)) / 2
        right_level = (abs(right) + abs(right_again)) / 2
        if min(left_level, right_level) <= 0 or abs(response) <= 0:
            raise ValueError(f"Unable to balance {lane['frequency']} Hz.")
        target = min(left_level, right_level)
        tuned.append({**lane, "phase": math.degrees(math.atan2(response.imag, response.real)) % 360,
                      "left": lane["left"] * target / left_level,
                      "right": lane["right"] * target / right_level})
    return tuned, [tone_bank(lane) for lane in tuned]


def multiply(folder, candidates, count, a=13, b=11, width=4, events=None):
    lanes, banks, detectors = settings(candidates, count)
    if events is not None:
        lanes, banks = balance_for_run(folder, lanes, banks, detectors)
    wiring = load_wiring(width)
    batches = make_batches(wiring, count)
    setup = calibration(banks)
    initial = {"zero": 0, **{f"{label}{i}": operand >> i & 1
                             for label, operand in zip("ab", (a, b)) for i in range(width)}}
    values = initial.copy()
    controls = []
    scale = []
    trace = []

    def handle(index, samples, playback):
        window = read_window(samples, index)
        batch = index - len(setup)
        if batch < 0:
            controls.append(window)
            if batch == -1:
                scale.extend(get_scales(controls, detectors))
        else:
            if events is not None:
                start = index * len(SILENCE) + OFFSET * 2
                channels = playback[start:start + WINDOW * 2]
                left_samples, right_samples = channels[::2], channels[1::2]
            for lane, gate in enumerate(batches[batch]):
                amplitude = detectors[lane].amplitude(window) / scale[lane]
                threshold = THRESHOLDS[gate["type"]]
                output = int(amplitude > threshold)
                values[gate["id"]] = output
                inputs = [values[wire] for wire in gate["inputs"]]
                carrier = lanes[lane]
                phase = (carrier["phase"] + 180 * (gate["type"] == "XOR")) % 360
                row = {"gate": gate["id"], "batch": batch + 1, "lane": lane,
                       "inputs": inputs, "frequency": carrier["frequency"], "speaker_phase_deg": phase,
                       "normalized_amplitude": amplitude, "threshold": threshold, "output": output}
                trace.append(row)
                if events is not None:
                    events.put(("gate", {**row, "timestamp": round(time.time() * 1000),
                                         "sample_rate": RATE, "calibration_scale": scale[lane],
                                         "left_level": carrier["left"], "right_level": carrier["right"],
                                         "microphone": window, "left": left_samples, "right": right_samples}))
        if -1 <= batch < len(batches) - 1:
            next_signals = []
            if events is not None:
                events.put(("batch", {"number": batch + 2,
                                      "gates": [gate["id"] for gate in batches[batch + 1]]}))
            for bank, gate in zip(banks, batches[batch + 1]):
                a, b = (values[wire] for wire in gate["inputs"])
                next_signals.append(bank[KINDS[2 * a + b], gate["type"] == "XOR"])
            start = (index + 1) * len(SILENCE)
            playback[start:start + len(SILENCE)] = mix(next_signals)

    recording_name = "microphone.wav" if events is not None else "capacity-multiplier.wav"
    _, devices = record(folder / recording_name, setup + [SILENCE] * len(batches), handle,
                        frames_per_buffer=2048)
    expected = initial.copy()
    operations = {"AND": int.__and__, "OR": int.__or__, "XOR": int.__xor__}
    for gate in wiring["gates"]:
        expected[gate["id"]] = operations[gate["type"]](*(expected[w] for w in gate["inputs"]))
    binary = "".join(str(values[wire]) for wire in reversed(wiring["outputs"]))
    return {"operands": [a, b], "width": width, "binary": binary, "decimal": int(binary, 2), "gates": len(trace),
            "devices": devices, "frequencies": [lane["frequency"] for lane in lanes],
            "calibration_seconds": len(setup) * (2 if events is not None else 1) * SEGMENT / RATE,
            "batches": len(batches), "largest_batch": max(map(len, batches)),
            "gate_seconds": len(batches) * SEGMENT / RATE,
            "divergences": [row["gate"] for row in trace if row["output"] != expected[row["gate"]]],
            "trace": trace}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--survey-from", type=Path, help="Reuse a survey from the same audio setup")
    parser.add_argument("--stress-count", type=int, help="Run only the all-carriers-driven test")
    parser.add_argument("--with-multiplier", action="store_true", help="Run the multiplier after stress testing")
    parser.add_argument("--extend-survey", action="store_true", help="Survey extra frequencies above 4.2 kHz")
    parser.add_argument("--minimum-count", type=int, default=1)
    parser.add_argument("--verify-all-driven", action="store_true")
    parser.add_argument("--stress-buffer", type=int, choices=(512, 1024, 2048), default=512)
    args = parser.parse_args()
    if args.minimum_count < 1:
        parser.error("--minimum-count must be positive")
    if args.stress_count is not None and (not args.survey_from or args.stress_count < 1):
        parser.error("--stress-count requires a positive count and --survey-from")
    folder = args.output
    folder.mkdir(parents=True, exist_ok=False)
    if args.survey_from:
        survey_data = json.loads(args.survey_from.read_text())
        candidates = [row for row in survey_data if row["signal_to_floor"] >= 6 and row["phase_coherence"] >= .93]
        devices = {"input": "MacBook Pro Microphone", "output": "MacBook Pro Speakers"}
    else:
        print(f"Surveying {len(FREQUENCIES)} carriers.", flush=True)
        candidates, devices = survey(folder)
    if args.extend_survey:
        extra, devices = survey(folder, EXTRA_FREQUENCIES)
        candidates = sorted(candidates + extra,
                            key=lambda x: x["signal_to_floor"] * x["phase_coherence"], reverse=True)
    if args.stress_count is not None:
        if args.stress_count > len(candidates):
            parser.error("stress count exceeds the number of qualified carriers")
        report = stress(folder, candidates, args.stress_count, args.stress_buffer)
        (folder / "stress.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps({key: value for key, value in report.items() if key != "errors"}, indent=2), flush=True)
        if args.with_multiplier:
            result = multiply(folder, candidates, args.stress_count)
            (folder / "multiplier.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps({key: value for key, value in result.items() if key != "trace"}, indent=2), flush=True)
        return
    report = {"devices": devices, "eligible_carriers": len(candidates), "screens": []}

    def save():
        (folder / "capacity.json").write_text(json.dumps(report, indent=2) + "\n")

    def trial(count, cycles=1, seed=42, prefix="screen"):
        label = f"{prefix}-{count}"
        print(f"Testing {count} carriers at once.", flush=True)
        try:
            result = validate(folder, candidates, count, cycles, seed, label)
        except ValueError as error:
            result = {"carriers": count, "calibration_error": str(error), "trials": 0, "correct": 0}
        passed = result["trials"] > 0 and result["correct"] == result["trials"]
        result["passed"] = passed
        report["screens"].append(result)
        print(f"{count}: {result['correct']}/{result['trials']} correct.", flush=True)
        save()
        return passed

    # Try the largest eligible group first, then locate a passing count.
    print(f"{len(candidates)} carriers qualified for simultaneous testing.", flush=True)
    save()
    best = 0
    for count in range(len(candidates), args.minimum_count - 1, -1):
        if trial(count):
            best = count
            break
    while best and not trial(best, cycles=3, seed=2027, prefix="confirmation"):
        best = next((count for count in range(best - 1, args.minimum_count - 1, -1)
                     if trial(count, prefix="fallback")), 0)
    report["verified_carriers"] = best
    save()
    if best:
        if args.verify_all_driven:
            print(f"Stress-testing all {best} carriers driven.", flush=True)
            report["all_driven"] = stress(folder, candidates, best, args.stress_buffer)
            save()
        report["multiplier"] = multiply(folder, candidates, best)
        save()
        print(f"Multiplier: {report['multiplier']['decimal']}; "
              f"{len(report['multiplier']['divergences'])} divergent gates.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, ValueError) as error:
        raise SystemExit(str(error.__cause__ or error)) from error
