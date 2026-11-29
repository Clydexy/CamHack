"""Single-carrier multiplier that retries doubtful gates from a reserved budget of spare segments.

The playback schedule cannot grow once the stream has started, so the run reserves
`spare_segments` extra segments in advance. A gate whose amplitude lands within `margin` of
its threshold is captured again, up to `max_retries` times, for as long as spares remain;
unused spares play silence at the end. Left/right pilot pairs every `recalibrate_every`
gates track the phase at which the two speakers add, as tools/run_physical_multiplier.py does.

    python3 -B tools/feature_robustness.py --simulate --output /tmp/run \\
        --params '{"a": 13, "b": 11, "room": {"drift": 4e-6, "noise": 0.05}}'

`room` (drift in seconds of delay per second, noise, right_delay, seed, ...) configures the
synthetic room and is accepted only with --simulate.
"""
from array import array
import cmath
from functools import lru_cache
import json
import math
from queue import SimpleQueue
from statistics import median
import sys
from threading import Thread

from feature_common import emit, parse_args, run_capture
from probe_interference import RATE, SEGMENT, render_segments, write_recording
from run_physical_multiplier import load_wiring

KINDS = ("silence", "right", "left", "both")
CALIBRATION = [("silence", 0)] * 2 + [("left", 0), ("right", 0)] * 6
PHASE_STEP = 15
WINDOW = RATE // 5
OFFSET = RATE // 4
THRESHOLDS = {"AND": 1.5, "OR": 0.5, "XOR": 0.5, "NOT": 0.5}
REFERENCE = {"AND": int.__and__, "OR": int.__or__, "XOR": int.__xor__}

DEFAULTS = {
    "a": 13, "b": 11, "frequency": 2200, "left_level": 0.035, "right_level": 0.05,
    "margin": 0.35, "max_retries": 2, "spare_segments": 16, "combine": "strongest",
    "recalibrate_every": 8, "pilot_blend": 0.4, "room": {},
}
ROOM_KEYS = {"latency", "right_delay", "left_gain", "right_gain", "noise", "drift", "seed"}


def validate(params, simulate):
    unknown = set(params) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"Unknown parameters: {', '.join(sorted(unknown))}.")
    settings = {**DEFAULTS, **params}
    whole = lambda name, low, high: (isinstance(settings[name], int) and not isinstance(settings[name], bool)
                                     and low <= settings[name] <= high)
    number = lambda name: isinstance(settings[name], (int, float)) and not isinstance(settings[name], bool)
    if not (whole("a", 0, 15) and whole("b", 0, 15)):
        raise ValueError("a and b must be whole numbers from 0 to 15.")
    if not whole("frequency", 200, 4000) or settings["frequency"] % 5:
        raise ValueError("frequency must be a multiple of 5 Hz between 200 and 4000 Hz.")
    if not all(number(name) and 0 < settings[name] <= 0.08 for name in ("left_level", "right_level")):
        raise ValueError("Speaker levels must be greater than 0 and at most 0.08.")
    if not (number("margin") and 0 <= settings["margin"] < 0.5):
        raise ValueError("margin must be at least 0 and below 0.5.")
    if not (whole("max_retries", 0, 5) and whole("spare_segments", 0, 64) and whole("recalibrate_every", 0, 64)):
        raise ValueError("max_retries must be 0 to 5; spare_segments and recalibrate_every 0 to 64.")
    if not (number("pilot_blend") and 0 < settings["pilot_blend"] <= 1):
        raise ValueError("pilot_blend must be greater than 0 and at most 1.")
    if settings["combine"] not in ("strongest", "mean"):
        raise ValueError("combine must be 'strongest' or 'mean'.")
    room = settings["room"]
    if not isinstance(room, dict) or set(room) - ROOM_KEYS:
        raise ValueError(f"room accepts only {', '.join(sorted(ROOM_KEYS))}.")
    if room and not simulate:
        raise ValueError("room parameters describe the synthetic room and need --simulate.")
    return settings


@lru_cache(maxsize=None)
def rendered_tones(levels):
    return {(kind, phase): render_segments([(kind, phase)], *levels)
            for kind in KINDS[1:] for phase in range(0, 360, PHASE_STEP)}


class RobustRun:
    """Decides, after every captured segment, what the next segment plays."""

    def __init__(self, circuit, settings, events=None):
        self.settings = settings
        self.events = events
        self.gates = circuit["gates"]
        self.outputs = circuit["outputs"]
        self.values = {f"{label}{i}": settings[label] >> i & 1 for label in "ab" for i in range(len(self.outputs) // 2)}
        self.values["zero"] = 0
        omega = math.tau * settings["frequency"] / RATE
        self.sine = [math.sin(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        self.cosine = [math.cos(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        # Segments are written from inside the audio callback, so every tone is rendered now.
        levels = settings["left_level"], settings["frequency"], settings["right_level"]
        self.tones = rendered_tones(levels)
        every = settings["recalibrate_every"]
        self.pilot_gates = set(range(every, len(self.gates), every)) if every else set()
        self.total_segments = (len(CALIBRATION) + len(self.gates) + 2 * len(self.pilot_gates)
                               + settings["spare_segments"])
        self.playback = render_segments(CALIBRATION, *levels)
        self.playback.extend(array("f", [0.0]) * (2 * SEGMENT * (self.total_segments - len(CALIBRATION))))
        self.roles = [("calibration", index) for index in range(len(CALIBRATION))]
        self.controls = []
        self.pilot_left = None
        self.alignment = None   # unit phasor of the right-speaker phase that makes the speakers add
        self.add_phase = 0
        self.scale = None
        self.noise_floor = None
        self.calibrations = []
        self.spares_left = settings["spare_segments"]
        self.gate_index = 0
        self.amplitudes = []
        self.trace = []

    # -- calibration ---------------------------------------------------------------------

    def calibrate(self, lefts, rights, index, blend):
        left, right = median(abs(z) for z in lefts), median(abs(z) for z in rights)
        if min(left, right) <= 5 * max(self.noise_floor, 1e-9):
            if self.alignment is None:
                raise ValueError("Single-channel carriers are too close to the calibration noise floor.")
            return  # a speaker faded into the noise; keep the previous calibration
        # A right-channel phase shift of theta turns its microphone phasor by theta,
        # so theta = arg(left / right) brings the two speakers into step.
        measured = sum(l / r / abs(l / r) for l, r in zip(lefts, rights)) / len(lefts)
        blended = measured if self.alignment is None else (1 - blend) * self.alignment + blend * measured
        self.alignment = blended / abs(blended)
        scale = median(abs(z) for z in lefts + rights)
        self.scale = scale if self.scale is None else (1 - blend) * self.scale + blend * scale
        self.add_phase = round(math.degrees(cmath.phase(self.alignment)) / PHASE_STEP) * PHASE_STEP % 360
        row = {"segment": index, "scale": self.scale, "left": left, "right": right,
               "measured_phase_deg": math.degrees(cmath.phase(measured)) % 360,
               "constructive_phase_deg": self.add_phase}
        self.calibrations.append(row)
        self.report("calibrated" if len(self.calibrations) == 1 else "pilot", row)

    # -- gates ---------------------------------------------------------------------------

    def combined(self, gate):
        if self.settings["combine"] == "mean":
            return sum(self.amplitudes) / len(self.amplitudes)
        # A phase error only weakens interference: keep the deepest cancellation of an XOR
        # and the strongest reinforcement of an AND or OR.
        return min(self.amplitudes) if gate["type"] == "XOR" else max(self.amplitudes)

    def gate_captured(self, index, amplitude):
        """Returns True when the gate needs another capture."""
        gate = self.gates[self.gate_index]
        threshold = THRESHOLDS[gate["type"]]
        self.amplitudes.append(amplitude / self.scale)
        evidence = self.combined(gate)
        doubtful = abs(evidence - threshold) < self.settings["margin"]
        if doubtful and len(self.amplitudes) <= self.settings["max_retries"] and self.spares_left > 0:
            self.spares_left -= 1
            self.report("retry", {"gate": gate["id"], "attempt": len(self.amplitudes), "amplitude": self.amplitudes[-1],
                                  "spares_left": self.spares_left})
            return True
        output = int(evidence > threshold)
        self.values[gate["id"]] = output
        row = {"gate": gate["id"], "type": gate["type"], "number": self.gate_index + 1,
               "inputs": [self.values[wire] for wire in gate["inputs"]], "output": output,
               "amplitudes": self.amplitudes, "evidence": evidence, "threshold": threshold,
               "threshold_margin": abs(evidence - threshold), "doubtful": doubtful,
               "attempts": len(self.amplitudes), "last_segment": index}
        self.trace.append(row)
        self.report("gate", row)
        self.gate_index += 1
        self.amplitudes = []
        return False

    def gate_tone(self):
        gate = self.gates[self.gate_index]
        inputs = [self.values[wire] for wire in gate["inputs"]]
        phase = (self.add_phase + 180) % 360 if gate["type"] == "XOR" else self.add_phase
        kind = KINDS[2 * inputs[0] + inputs[1]]
        return None if kind == "silence" else self.tones[(kind, phase)]

    # -- the audio callback --------------------------------------------------------------

    def segment_complete(self, index, samples, playback):
        start = index * SEGMENT + OFFSET
        window = samples[start:start + WINDOW]
        phasor = complex(math.sumprod(window, self.cosine), -math.sumprod(window, self.sine))
        if not math.isfinite(abs(phasor)):
            raise ValueError("The microphone amplitude is invalid.")
        role, detail = self.roles[index]
        retry = False
        if role == "calibration":
            self.controls.append(phasor)
            if detail == len(CALIBRATION) - 1:
                self.noise_floor = max(abs(z) for z in self.controls[:2])
                self.calibrate(self.controls[2::2], self.controls[3::2], index, 1)
            else:
                return  # the next calibration segment is already in the playback buffer
        elif role == "pilot":
            if detail == "left":
                self.pilot_left = phasor
            else:
                self.calibrate([self.pilot_left], [phasor], index, self.settings["pilot_blend"])
        elif role == "gate":
            retry = self.gate_captured(index, abs(phasor))
        self.write_next(index + 1, playback, role, detail, retry)

    def write_next(self, following, playback, role, detail, retry):
        if self.gate_index >= len(self.gates):
            role, tone = ("idle", None), None  # finished: the unused spares stay silent
        elif role == "pilot" and detail == "left":
            role, tone = ("pilot", "right"), self.tones[("right", 0)]
        elif not retry and role != "pilot" and self.gate_index in self.pilot_gates and not self.amplitudes:
            role, tone = ("pilot", "left"), self.tones[("left", 0)]
        else:
            role, tone = ("gate", self.gate_index), self.gate_tone()
        if following >= self.total_segments:
            if role[0] != "idle":
                raise RuntimeError("The schedule ran out of segments before the circuit finished.")
            return
        self.roles.append(role)
        if tone is not None:
            playback[following * SEGMENT * 2:(following + 1) * SEGMENT * 2] = tone

    def report(self, kind, data):
        if self.events is not None:
            self.events.put((kind, data))


def write_events(events):
    # Printing from the audio callback could stall it, so events are written by this thread.
    while (event := events.get()) is not None:
        emit(event[0], **event[1])


@lru_cache(maxsize=None)
def wiring():
    return load_wiring(4)


def execute(settings, output, simulate, stream=True):
    """Runs one multiplication and returns the report; raises on any failure."""
    circuit = wiring()
    events = SimpleQueue() if stream else None
    run = RobustRun(circuit, settings, events)
    writer = Thread(target=write_events, args=(events,), daemon=True) if stream else None
    if stream:
        writer.start()
        events.put(("calibrating", {"segments": run.total_segments, "seconds": run.total_segments * SEGMENT / RATE}))
    try:
        recording, devices, flags, missing = run_capture(
            run.playback, run.segment_complete, simulate=simulate, **(settings["room"] if simulate else {}))
    finally:
        if stream:
            events.put(None)
            writer.join()
    if len(run.trace) != len(run.gates):
        raise RuntimeError("The capture finished before the circuit did.")
    write_recording(output / "microphone.wav", recording)

    bits = "".join(str(run.values[wire]) for wire in reversed(run.outputs))
    # The digital reference is consulted only now, after the sound-driven circuit is complete.
    a, b = settings["a"], settings["b"]
    expected = {f"{label}{i}": operand >> i & 1 for label, operand in (("a", a), ("b", b)) for i in range(4)}
    expected["zero"] = 0
    divergences = []
    for gate, measured in zip(run.gates, run.trace, strict=True):
        expected[gate["id"]] = REFERENCE[gate["type"]](*(expected[wire] for wire in gate["inputs"]))
        if measured["output"] != expected[gate["id"]]:
            divergences.append({"gate": gate["id"], "expected": expected[gate["id"]], "decoded": measured["output"]})
    retries = sum(row["attempts"] - 1 for row in run.trace)
    used = len(CALIBRATION) + len(run.gates) + 2 * len(run.pilot_gates) + retries
    report = {
        "simulated": simulate, "operands": [a, b], "binary": bits, "decimal": int(bits, 2),
        "digital_reference": a * b, "matches_reference": int(bits, 2) == a * b, "gate_divergences": divergences,
        "retries_used": retries, "retried_gates": sum(row["attempts"] > 1 for row in run.trace),
        "spare_segments": settings["spare_segments"], "spares_unused": run.spares_left,
        "gates_left_doubtful": sum(row["doubtful"] for row in run.trace),
        "segments_scheduled": run.total_segments, "segments_used": used,
        "seconds_scheduled": run.total_segments * SEGMENT / RATE, "seconds_used": used * SEGMENT / RATE,
        "carrier_hz": settings["frequency"], "calibrations": run.calibrations, "devices": devices,
        "stream_flags": flags, "missing_input": missing,
        "settings": {key: value for key, value in settings.items() if key != "room"}, "room": settings["room"],
        "trace": run.trace,
    }
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def main():
    args = parse_args(__doc__)
    try:
        settings = validate(args.params, args.simulate)
        args.output.mkdir(parents=True, exist_ok=False)
        report = execute(settings, args.output, args.simulate)
    except Exception as error:  # every failure reaches the GUI as one event
        emit("error", message=str(getattr(error, "__cause__", None) or error))
        sys.exit(1)
    emit("complete", **{key: value for key, value in report.items() if key != "trace"})


if __name__ == "__main__":
    main()
