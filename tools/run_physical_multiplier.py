"""Execute the app's multiplier wiring using physical speaker/microphone gates."""
import argparse
import base64
import cmath
from dataclasses import dataclass, replace
import json
import math
import os
from pathlib import Path
import re
import shutil
from statistics import median
import subprocess
import sys
from queue import SimpleQueue
from threading import Event, Thread
import time
from tempfile import TemporaryDirectory

from probe_interference import (
    INPUT_DEVICE, OUTPUT_DEVICE, RATE, SEGMENT, analyze, capture, render_segments, write_recording,
)
from test_physical_gates import (
    ADD_PHASE, FREQUENCY, LEFT_LEVEL, RIGHT_LEVEL, THRESHOLDS,
)

KINDS = ("silence", "right", "left", "both")
# Both speakers together at three right-channel phases. Their loudness traces
# |L|² + |R|² + 2|L||R|cos(phase + offset), which gives the constructive phase
# from one segment's own superposition. Comparing a left-only segment with a
# separate right-only one does not: on Linux the stream's timing jitters by a
# few samples between segments, which moved that estimate by up to 180°.
SWEEP = [("both", 0), ("both", 120), ("both", 240)]
SINGLES = 6
CALIBRATION = [("silence", 0)] * 2 + [("left", 0), ("right", 0)] * SINGLES + SWEEP * 2
PILOT = (("left", 0), ("right", 0), *SWEEP)
PHASE_STEP = 15
WINDOW = RATE // 5
OFFSET = RATE // 4
MACOS = sys.platform == "darwin"
MAX_LEVEL = 0.08
BALANCE = [("silence", 0)] * 2 + [("left", 0), ("right", 0)] * 3
# Each speaker must reach the microphone at least this many times above the
# background noise, or gate decisions are mostly noise.
MIN_SNR = 10


def sink_volume():
    """The default speaker volume and mute state from PipeWire, or None if unknown."""
    if MACOS or not shutil.which("wpctl"):
        return None
    try:
        text = subprocess.run(["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"],
                              capture_output=True, text=True, timeout=2).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.match(r"Volume:\s*([0-9.]+)", text)
    return (float(match[1]), "MUTED" in text) if match else None


def describe_volume(volume):
    level, muted = volume
    return f"{round(level * 100)}%" + (" (muted)" if muted else "")


class VolumeChanged(RuntimeError):
    pass


class VolumeGuard:
    """Watch the speaker volume during a run.

    Gates are decoded against amplitudes measured at the start, so a volume
    change mid-run silently corrupts every later gate. Stop the run instead.
    """

    def __init__(self):
        self.initial = sink_volume()
        self.changed = None
        self._stop = Event()
        if self.initial is not None:
            Thread(target=self._poll, daemon=True).start()

    def _poll(self):
        while not self._stop.wait(0.25):
            now = sink_volume()
            if now is not None and now != self.initial:
                self.changed = now
                return

    def check(self):
        if self.changed is not None:
            raise VolumeChanged(
                f"The speaker volume changed during the run ({describe_volume(self.initial)} → "
                f"{describe_volume(self.changed)}), so the calibration no longer holds. "
                "Set the volume before starting and leave it alone until the run finishes.")

    def stop(self):
        self._stop.set()


def balance_levels(audio, volume=None):
    """Measure each speaker at the microphone and rebalance levels so both arrive equally loud.

    XOR cancels the two speakers against each other, so an imbalance at the
    microphone leaves a residual that eats the decision margin. The average
    loudness stays as configured; the system volume sets how loud runs are.
    """
    playback = render_segments(BALANCE, audio.left_level, audio.frequency, audio.right_level)
    recorded, _devices, _flags, _missing = capture(playback, INPUT_DEVICE, OUTPUT_DEVICE)
    rows = analyze(recorded, BALANCE, audio.frequency)
    noise = max(row["amplitude"] for row in rows[:2])
    left = median(row["amplitude"] for row in rows[2::2])
    right = median(row["amplitude"] for row in rows[3::2])
    if min(left, right) <= 0:
        raise RuntimeError("A speaker produced no signal at the microphone. Check the output device.")
    target = (left + right) / 2
    levels = [audio.left_level * target / left, audio.right_level * target / right]
    fit = min(1.0, MAX_LEVEL / max(levels))
    levels = [level * fit for level in levels]
    snr = target * fit / max(noise, 1e-9)
    measurement = {
        "noise": noise, "left": left, "right": right, "snr": snr,
        "levels_before": [audio.left_level, audio.right_level], "levels_after": levels,
    }
    if snr < MIN_SNR:
        at = f" at {describe_volume(volume)} volume" if volume else ""
        raise RuntimeError(
            f"The speakers are too quiet at the microphone{at}: only {snr:.0f}× the background noise, "
            f"and reliable gates need {MIN_SNR}×. Raise the speaker volume (or find a quieter spot), "
            "then leave it alone during the run.")
    print(f"Balanced speakers at the microphone: left {left:.4f}, right {right:.4f}, noise {noise:.5f}; "
          f"levels {levels[0]:.4f} / {levels[1]:.4f}, signal {snr:.0f}× noise.", file=sys.stderr, flush=True)
    return replace(audio, left_level=levels[0], right_level=levels[1]), measurement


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
    # Measure the constructive right-channel phase from the calibration tones
    # instead of using add_phase, and refresh it with a left/right pilot pair
    # every recalibrate_every gates (0 disables pilots).
    auto_phase: bool = False
    recalibrate_every: int = 0


class PhysicalRun:
    def __init__(self, circuit, a, b, audio=AudioSettings(), events=None, guard=None):
        self.events = events
        self.guard = guard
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
        self.pilot = {}
        self.calibrations = []
        self.skipped_pilots = []
        self.scale = None
        self.noise_floor = None
        self.current = None
        omega = math.tau * audio.frequency / RATE
        self.sine = [math.sin(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        self.cosine = [math.cos(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        phases = (range(0, 360, PHASE_STEP) if audio.auto_phase
                  else sorted({self.add_phase, self.cancel_phase, *(phase for _, phase in SWEEP)}))
        self.tones = {
            (kind, phase): render_segments([(kind, phase)], audio.left_level, audio.frequency, audio.right_level)
            for kind in KINDS for phase in phases
        }
        # Segment roles in playback order: calibration, then gates with
        # optional pilots (left, right and the sweep) between them.
        self.roles = [("calibration", index) for index in range(len(CALIBRATION))]
        for gate_index in range(len(self.gates)):
            if audio.recalibrate_every and gate_index and gate_index % audio.recalibrate_every == 0:
                self.roles += [("pilot", index) for index in range(len(PILOT))]
            self.roles.append(("gate", gate_index))
        self.playback = render_segments(CALIBRATION, audio.left_level, audio.frequency, audio.right_level)
        for role, detail in self.roles[len(CALIBRATION):]:
            self.playback.extend(self.tones[PILOT[detail] if role == "pilot" else ("silence", phases[0])])

    def calibrate(self, lefts, rights, sweep, index, pilot=False):
        """Set the amplitude scale from single-speaker phasors and, if automatic,
        the phase from (right-channel phase in degrees, phasor) pairs of SWEEP segments."""
        left = median(abs(z) for z in lefts)
        right = median(abs(z) for z in rights)
        if min(left, right) <= 5 * max(self.noise_floor, 1e-9):
            if not pilot:
                raise ValueError("Single-channel carriers are too close to the calibration noise floor.")
            # A speaker briefly faded into the noise at the microphone, e.g. when
            # someone moved near the laptop. Keep the previous scale and phase
            # rather than aborting the run or calibrating against noise.
            self.skipped_pilots.append({
                "segment": index, "left": left, "right": right, "noise_floor": self.noise_floor,
            })
            print(f"Skipped pilot at segment {index}: a speaker was too close to the noise floor; "
                  "keeping the previous calibration.", file=sys.stderr, flush=True)
            return
        self.scale = median(abs(z) for z in lefts + rights)
        if self.audio.auto_phase:
            # Loudness² at phases 0°, 120°, 240° is c + m·cos(phase - constructive);
            # weighting each by e^(i·phase) cancels c and leaves the constructive phase.
            weighted = sum(abs(z) ** 2 * cmath.exp(1j * math.radians(phase)) for phase, z in sweep)
            # Modulation depth m/c: near 0 when one speaker is inaudible.
            depth = 2 * abs(weighted) / max(sum(abs(z) ** 2 for _, z in sweep), 1e-18)
            if depth > 0.2:
                measured = math.degrees(cmath.phase(weighted)) % 360
                self.add_phase = round(measured / PHASE_STEP) * PHASE_STEP % 360
                self.cancel_phase = (self.add_phase + 180) % 360
            elif not pilot:
                raise ValueError("The speakers barely interfere at the microphone; cannot find their phase.")
        self.calibrations.append({
            "segment": index, "scale": self.scale, "left": left, "right": right,
            "constructive_phase_deg": self.add_phase, "destructive_phase_deg": self.cancel_phase,
        })

    def segment_complete(self, index, samples, playback):
        if self.guard is not None:
            self.guard.check()
        start = index * SEGMENT + OFFSET
        window = samples[start:start + WINDOW]
        phasor = complex(math.sumprod(window, self.cosine), -math.sumprod(window, self.sine))
        amplitude = abs(phasor)
        if not math.isfinite(amplitude):
            raise ValueError("The microphone amplitude is invalid.")
        role, detail = self.roles[index]
        if role == "calibration":
            self.controls.append(phasor)
            if detail == len(CALIBRATION) - 1:
                self.noise_floor = max(abs(z) for z in self.controls[:2])
                singles = self.controls[2:2 + 2 * SINGLES]
                sweep = [(phase, z) for (_, phase), z in zip(CALIBRATION[2 + 2 * SINGLES:], self.controls[2 + 2 * SINGLES:])]
                self.calibrate(singles[0::2], singles[1::2], sweep, index)
        elif role == "pilot":
            self.pilot[detail] = phasor
            if detail == len(PILOT) - 1:
                sweep = [(PILOT[k][1], self.pilot[k]) for k in range(2, len(PILOT))]
                self.calibrate([self.pilot[0]], [self.pilot[1]], sweep, index, pilot=True)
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

        following = index + 1
        if following < len(self.roles) and self.roles[following][0] == "gate":
            gate_index = self.roles[following][1]
            gate = self.gates[gate_index]
            inputs = [self.values[wire] for wire in gate["inputs"]]
            phase = self.cancel_phase if gate["type"] == "XOR" else self.add_phase
            kind = KINDS[2 * inputs[0] + inputs[1]]
            next_sample = following * SEGMENT * 2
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


def setting(name, default, kind=float):
    value = os.environ.get(f"PHASE_SHIFT_{name}")
    return default if value is None else kind(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("a", type=int)
    parser.add_argument("b", type=int)
    parser.add_argument("--output", type=Path, required=True)
    # macOS defaults are the MacBook measurements. Elsewhere, levels balance the
    # ThinkPad X9-15 speakers at 2.2 kHz and the phase is measured every run.
    # PHASE_SHIFT_* environment variables override defaults, e.g. for the GUI.
    parser.add_argument("--frequency", type=int, default=setting("FREQUENCY", FREQUENCY, int))
    parser.add_argument("--left-level", type=float, default=setting("LEFT_LEVEL", LEFT_LEVEL if MACOS else 0.035))
    parser.add_argument("--right-level", type=float, default=setting("RIGHT_LEVEL", RIGHT_LEVEL if MACOS else 0.05))
    parser.add_argument("--constructive-phase", type=float, default=setting("CONSTRUCTIVE_PHASE", ADD_PHASE),
                        help="Fixed right-channel phase; ignored with --auto-phase")
    parser.add_argument("--auto-phase", action=argparse.BooleanOptionalAction,
                        default=setting("AUTO_PHASE", not MACOS, lambda value: value.lower() not in ("0", "false", "no")),
                        help="Measure the constructive phase from the calibration tones")
    parser.add_argument("--recalibrate-every", type=int, default=setting("RECALIBRATE_EVERY", 0 if MACOS else 8, int),
                        help="Insert a left/right pilot pair every N gates to track drift (0 disables)")
    parser.add_argument("--auto-balance", action=argparse.BooleanOptionalAction,
                        default=setting("AUTO_BALANCE", not MACOS, lambda value: value.lower() not in ("0", "false", "no")),
                        help="Measure both speakers first and rebalance levels so they arrive equally loud")
    parser.add_argument("--width", type=int, choices=range(4, 9), default=4)
    parser.add_argument("--stream", action="store_true", help="Emit live JSON lines to stdout")
    args = parser.parse_args()
    if not all(0 <= operand < (1 << args.width) for operand in (args.a, args.b)):
        parser.error(f"both operands must be between 0 and {(1 << args.width) - 1}")
    if not 200 <= args.frequency <= 4000 or args.frequency % 5:
        parser.error("frequency must be a multiple of 5 Hz between 200 and 4000 Hz")
    if not all(0 < level <= MAX_LEVEL for level in (args.left_level, args.right_level)):
        parser.error(f"speaker levels must be greater than 0 and at most {MAX_LEVEL}")
    if not math.isfinite(args.constructive_phase):
        parser.error("constructive phase must be finite")
    if args.recalibrate_every < 0:
        parser.error("--recalibrate-every must be zero or positive")
    audio = AudioSettings(args.frequency, args.left_level, args.right_level,
                          args.constructive_phase % 360, args.auto_phase, args.recalibrate_every)
    args.output.mkdir(parents=True, exist_ok=False)
    circuit = load_wiring(args.width)
    events = SimpleQueue() if args.stream else None
    if events is not None:
        writer = Thread(target=write_events, args=(events,), daemon=True)
        writer.start()
        events.put(("calibrating", {}))
    guard = VolumeGuard()
    balance = None
    try:
        if args.auto_balance:
            audio, balance = balance_levels(audio, guard.initial)
            guard.check()
        run = PhysicalRun(circuit, args.a, args.b, audio, events, guard)
        print(f"Running {args.a} × {args.b}, {len(run.gates)} acoustic gates, "
              f"{len(run.playback) / 2 / RATE:.1f} seconds including calibration.", file=sys.stderr, flush=True)
        recording, devices, flags, missing = capture(
            run.playback, INPUT_DEVICE, OUTPUT_DEVICE, on_segment=run.segment_complete,
        )
        guard.check()
    except RuntimeError as error:
        if events is not None:
            events.put(("error", {"message": str(error.__cause__ or error)}))
        raise
    finally:
        guard.stop()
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
        "speaker_volume": guard.initial and describe_volume(guard.initial),
        "balance": balance,
        "constructive_phase_deg": run.add_phase, "destructive_phase_deg": run.cancel_phase,
        "binary": bits, "decimal": result, "digital_reference": reference, "matches_reference": result == reference,
        "gate_divergences": divergences,
        "closest_threshold": min(run.trace, key=lambda row: row["threshold_margin"]),
        "calibration_scale": run.scale, "stream_flags": flags, "missing_input": missing,
        "auto_phase": audio.auto_phase, "recalibrate_every": audio.recalibrate_every,
        "calibrations": run.calibrations,
        "skipped_pilots": run.skipped_pilots,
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
