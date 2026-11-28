"""Execute the app's multiplier wiring using physical speaker/microphone gates."""
import argparse
import base64
from dataclasses import dataclass
import json
import math
from pathlib import Path
from statistics import median
import subprocess
import sys
from queue import SimpleQueue
from threading import Thread
import time
from tempfile import TemporaryDirectory

from probe_interference import RATE, SEGMENT, capture, render_segments, write_recording
from test_physical_gates import (
    ADD_PHASE, FREQUENCY, LEFT_LEVEL, RIGHT_LEVEL, THRESHOLDS,
)

KINDS = ("silence", "right", "left", "both")
CALIBRATION = [("silence", 0)] * 2 + [("left", 0), ("right", 0)] * 6
WINDOW = RATE // 5
OFFSET = RATE // 4


def load_wiring(width=4):
    root = Path(__file__).resolve().parent.parent
    with TemporaryDirectory() as staging:
        bundle = Path(staging) / "circuit.cjs"
        subprocess.run([
            str(root / "node_modules/.bin/esbuild"), "src/engine/circuit.ts", "--bundle",
            "--platform=node", "--format=cjs", f"--outfile={bundle}", "--log-level=error",
        ], cwd=root, check=True)
        raw = subprocess.check_output([
            "node", "-e", "console.log(JSON.stringify(require(process.argv[1]).buildMultiplier(Number(process.argv[2]))))",
            str(bundle), str(width),
        ], text=True)
    return json.loads(raw)


@dataclass(frozen=True)
class AudioSettings:
    frequency: int = FREQUENCY
    left_level: float = LEFT_LEVEL
    right_level: float = RIGHT_LEVEL
    add_phase: float = ADD_PHASE


class PhysicalRun:
    def __init__(self, circuit, a, b, audio=AudioSettings(), events=None):
        self.events = events
        self.frequency = audio.frequency
        self.audio = audio
        self.add_phase = audio.add_phase
        self.cancel_phase = (audio.add_phase + 180) % 360
        self.gates = circuit["gates"]
        self.values = {f"{label}{i}": operand >> i & 1
                       for label, operand in (("a", a), ("b", b)) for i in range(len(circuit["outputs"]) // 2)}
        self.values["zero"] = 0
        self.trace = []
        self.controls = []
        self.scale = None
        self.current = None
        omega = math.tau * audio.frequency / RATE
        self.sine = [math.sin(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        self.cosine = [math.cos(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        self.tones = {
            (kind, phase): render_segments([(kind, phase)], audio.left_level, audio.frequency, audio.right_level)
            for kind in KINDS for phase in (self.add_phase, self.cancel_phase)
        }
        self.playback = render_segments(CALIBRATION, audio.left_level, audio.frequency, audio.right_level)
        self.playback.extend(self.tones[("silence", self.add_phase)] * len(self.gates))

    def segment_complete(self, index, samples, playback):
        start = index * SEGMENT + OFFSET
        window = samples[start:start + WINDOW]
        amplitude = math.hypot(math.sumprod(window, self.sine), math.sumprod(window, self.cosine))
        if not math.isfinite(amplitude):
            raise ValueError("The microphone amplitude is invalid.")
        gate_index = index - len(CALIBRATION) + 1
        if gate_index <= 0:
            self.controls.append(amplitude)
            if gate_index < 0:
                return
            self.scale = median(self.controls[2:])
            noise_floor = max(self.controls[:2], default=0.0)
            left = median(self.controls[2::2])
            right = median(self.controls[3::2])
            if min(left, right) <= 5 * max(noise_floor, 1e-9):
                raise ValueError("Single-channel carriers are too close to the calibration noise floor.")
        else:
            gate, inputs, phase = self.current
            threshold = THRESHOLDS[gate["type"]]
            normalized = amplitude / self.scale
            output = int(normalized > threshold)
            self.values[gate["id"]] = output
            row = {
                "gate": gate["id"], "type": gate["type"], "input_wires": gate["inputs"],
                "inputs": inputs, "output": output, "speaker_phase_deg": phase,
                "amplitude": amplitude, "normalized_amplitude": normalized,
                "threshold": threshold, "threshold_margin": abs(normalized - threshold),
                "capture_window_seconds": [(start + extra) / RATE for extra in (0, WINDOW)],
            }
            self.trace.append(row)
            if self.events is not None:
                channels = playback[start * 2:(start + WINDOW) * 2]
                self.events.put(("gate", {
                    **row, "timestamp": round(time.time() * 1000),
                    "sample_rate": RATE, "frequency": self.frequency,
                    "calibration_scale": self.scale,
                    "left_level": self.audio.left_level, "right_level": self.audio.right_level,
                    "left": channels[::2], "right": channels[1::2], "microphone": window,
                }))

        if gate_index < len(self.gates):
            gate = self.gates[gate_index]
            inputs = [self.values[wire] for wire in gate["inputs"]]
            phase = self.cancel_phase if gate["type"] == "XOR" else self.add_phase
            kind = KINDS[2 * inputs[0] + inputs[1]]
            next_sample = (index + 1) * SEGMENT * 2
            playback[next_sample:next_sample + SEGMENT * 2] = self.tones[(kind, phase)]
            self.current = gate, inputs, phase
            if self.events is not None:
                self.events.put(("batch", {"gates": [gate["id"]], "number": gate_index + 1}))


def write_events(events):
    while (event := events.get()) is not None:
        kind, data = event
        if kind == "gate":
            for channel in ("left", "right", "microphone"):
                samples = data[channel]
                if sys.byteorder != "little":
                    samples.byteswap()
                data[channel] = base64.b64encode(samples.tobytes()).decode("ascii")
        print(json.dumps({"event": kind, **data}, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("a", type=int)
    parser.add_argument("b", type=int)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--frequency", type=int, default=FREQUENCY)
    parser.add_argument("--left-level", type=float, default=LEFT_LEVEL)
    parser.add_argument("--right-level", type=float, default=RIGHT_LEVEL)
    parser.add_argument("--constructive-phase", type=float, default=ADD_PHASE)
    parser.add_argument("--width", type=int, choices=range(4, 9), default=4)
    parser.add_argument("--stream", action="store_true", help="Emit live JSON lines to stdout")
    args = parser.parse_args()
    if not all(0 <= operand < (1 << args.width) for operand in (args.a, args.b)):
        parser.error(f"both operands must be between 0 and {(1 << args.width) - 1}")
    if not 200 <= args.frequency <= 4000 or args.frequency % 5:
        parser.error("frequency must be a multiple of 5 Hz between 200 and 4000 Hz")
    if not all(0 < level <= 0.08 for level in (args.left_level, args.right_level)):
        parser.error("speaker levels must be greater than 0 and at most 0.08")
    if not math.isfinite(args.constructive_phase):
        parser.error("constructive phase must be finite")
    audio = AudioSettings(args.frequency, args.left_level, args.right_level,
                          args.constructive_phase % 360)
    args.output.mkdir(parents=True, exist_ok=False)
    circuit = load_wiring(args.width)
    events = SimpleQueue() if args.stream else None
    run = PhysicalRun(circuit, args.a, args.b, audio, events)
    print(f"Running {args.a} × {args.b}, {len(run.gates)} acoustic gates, "
          f"{len(run.playback) / 2 / RATE:.1f} seconds including calibration.", file=sys.stderr, flush=True)
    if events is not None:
        writer = Thread(target=write_events, args=(events,), daemon=True)
        writer.start()
        events.put(("calibrating", {}))
    try:
        recording, devices, flags, missing = capture(
            run.playback, "MacBook", "MacBook", on_segment=run.segment_complete,
        )
    except RuntimeError as error:
        if events is not None:
            events.put(("error", {"message": str(error.__cause__ or error)}))
        raise
    finally:
        if events is not None:
            events.put(None)
            writer.join()
    write_recording(args.output / "microphone.wav", recording)
    if len(run.trace) != len(run.gates):
        raise RuntimeError("The capture finished before the circuit did.")
    bits = "".join(str(run.values[wire]) for wire in reversed(circuit["outputs"]))
    result = int(bits, 2)
    # Compare only after the sound-driven circuit is complete.
    reference = args.a * args.b
    reference_values = {f"{label}{i}": operand >> i & 1
                        for label, operand in (("a", args.a), ("b", args.b)) for i in range(len(circuit["outputs"]) // 2)}
    reference_values["zero"] = 0
    reference_gate = {"AND": int.__and__, "XOR": int.__xor__, "OR": int.__or__}
    divergences = []
    for gate, measured in zip(run.gates, run.trace, strict=True):
        expected = reference_gate[gate["type"]](*(reference_values[wire] for wire in gate["inputs"]))
        reference_values[gate["id"]] = expected
        if measured["output"] != expected:
            divergences.append({"gate": gate["id"], "expected": expected, "decoded": measured["output"]})
    report = {
        "operands": [args.a, args.b], "devices": devices, "gates_completed": len(run.trace),
        "carrier_hz": audio.frequency, "sample_rate_hz": RATE,
        "speaker_levels": [audio.left_level, audio.right_level],
        "constructive_phase_deg": run.add_phase, "destructive_phase_deg": run.cancel_phase,
        "binary": bits, "decimal": result, "digital_reference": reference, "matches_reference": result == reference,
        "gate_divergences": divergences,
        "closest_threshold": min(run.trace, key=lambda row: row["threshold_margin"]),
        "calibration_scale": run.scale, "stream_flags": flags, "missing_input": missing,
        "trace": run.trace,
    }
    (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    summary = {key: value for key, value in report.items() if key != "trace"}
    if args.stream:
        print(json.dumps({"event": "complete", **summary}), flush=True)
    else:
        print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
