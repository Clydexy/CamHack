"""Perform a song on the physical multiplier: each gate is played at the pitch of the next note.

Params (JSON object): a, b (operands), width (bits, default 4), song (id in
src/tabs/melody/songs.json), pilot_every (gates between re-calibrations, default 8,
0 disables). With --simulate only: drift (seconds of extra right-speaker delay per
second), noise and seed of the synthetic room. PHASE_SHIFT_MELODY_LEVEL in the
environment overrides the gate level (default 0.05, at most 0.08).

The run has two captures. The first calibrates every note of the song at once: a chord
on the left speaker alone, then on the right alone, repeated. Per note this gives the
level of each speaker that balances them at the microphone, the amplitude one speaker
then produces (the scale), and the right-channel phase at which the two add. The second
capture plays one gate per 512 ms segment on its note's carrier, feeding each decoded
bit to later gates, with the same left/right chords as pilots to follow drift.
"""
import cmath
from array import array
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
from queue import SimpleQueue
import re
from statistics import median
import subprocess
import sys
from threading import Thread

from feature_common import emit, encode_samples, parse_args, run_capture
from probe_interference import RATE, SEGMENT, write_recording
from run_physical_multiplier import load_wiring

SONGS = Path(__file__).resolve().parent.parent / "src/tabs/melody/songs.json"
WINDOW = RATE // 5
OFFSET = RATE // 4
MAX_LEVEL = 0.08          # per-channel ceiling shared by every runner
GATE_LEVEL = float(os.environ.get("PHASE_SHIFT_MELODY_LEVEL", 0.05))  # level of the weaker speaker during a gate
PHASE_STEP = 15           # degrees; right-channel tones are rendered once per step
SWEEP = (0, 120, 240)     # right-channel phases of the segments that measure each note's phase
THRESHOLDS = {"AND": 1.5, "OR": 0.5, "XOR": 0.5, "NOT": 0.5}
SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
ROOM_KEYS = ("drift", "noise", "seed")
RAMP = int(0.025 * RATE)
ENVELOPE = [min(1.0, i / RAMP, (SEGMENT - 1 - i) / RAMP) for i in range(SEGMENT)]
SILENT = array("f", bytes(4 * SEGMENT))


def carrier_for(name):
    """Note name to Hz on the 5 Hz grid, as src/shared/music.ts carrierFor does."""
    match = re.fullmatch(r"([A-G])([#b]?)(-?\d)", name)
    if not match:
        raise ValueError(f"Unknown note {name}")
    letter, accidental, octave = match.groups()
    midi = 12 * (int(octave) + 1) + SEMITONES[letter] + {"#": 1, "b": -1, "": 0}[accidental]
    return math.floor(440 * 2 ** ((midi - 69) / 12) / 5 + 0.5) * 5


def load_song(song_id):
    """Notes as (name, frequency, segments). A gate needs a whole segment, so shorter notes stretch to one."""
    catalogue = {entry["id"]: entry for entry in json.loads(SONGS.read_text())}
    if song_id not in catalogue:
        raise ValueError(f"Unknown song {song_id!r}. Choose one of: {', '.join(catalogue)}.")
    notes = []
    for token in catalogue[song_id]["notes"].split():
        name, _, beats = token.partition(":")
        notes.append((name, carrier_for(name), max(1, math.floor(float(beats or 1)))))
    return catalogue[song_id]["title"], notes


def mix(tones):
    return array("f", map(sum, zip(*tones, strict=True)))


@dataclass
class Voice:
    """One pitch of the song: its detector, its calibration and its rendered tones."""
    name: str
    frequency: int
    sine: array = field(init=False)      # one enveloped segment of sin and cos; every tone is a mix of the two
    cosine: array = field(init=False)
    detect_sine: list = field(init=False)
    detect_cosine: list = field(init=False)
    floor: float = 0.0                   # amplitude this detector reports in silence
    left_level: float = 0.0
    right_level: float = 0.0
    scale: float = 0.0                   # microphone amplitude of one speaker playing a gate tone
    add_phase: int = 0                   # right-channel phase, degrees, at which the speakers add
    signal_to_floor: float = 0.0
    left_tone: array = None
    right_tones: dict = None             # phase in degrees -> segment

    def __post_init__(self):
        omega = math.tau * self.frequency / RATE
        self.sine = array("f", (ENVELOPE[i] * math.sin(omega * i) for i in range(SEGMENT)))
        self.cosine = array("f", (ENVELOPE[i] * math.cos(omega * i) for i in range(SEGMENT)))
        self.detect_sine = [math.sin(omega * i) * 2 / WINDOW for i in range(WINDOW)]
        self.detect_cosine = [math.cos(omega * i) * 2 / WINDOW for i in range(WINDOW)]

    def phasor(self, window):
        return complex(math.sumprod(window, self.detect_cosine), -math.sumprod(window, self.detect_sine))

    def tone(self, level, phase=0):
        """A segment of level * sin(wt + phase)."""
        along, across = level * math.cos(math.radians(phase)), level * math.sin(math.radians(phase))
        return array("f", [along * s + across * c for s, c in zip(self.sine, self.cosine)])

    def render(self):
        self.left_tone = self.tone(self.left_level)
        self.right_tones = {phase: self.tone(self.right_level, phase) for phase in range(0, 360, PHASE_STEP)}


def put_segment(playback, index, left, right):
    start = index * SEGMENT * 2
    playback[start:start + SEGMENT * 2:2] = left
    playback[start + 1:start + SEGMENT * 2:2] = right


def read_window(samples, index):
    start = index * SEGMENT + OFFSET
    return samples[start:start + WINDOW]


def sweep_phase(heard):
    """Constructive right-channel phase from {phase: phasor} of both-speaker SWEEP segments.

    Loudness² at phase p is c + m·cos(p - constructive), so weighting by e^(ip) leaves the
    constructive phase. Both speakers share each segment, so stream timing jitter between
    segments cannot bias it (comparing left-only with right-only segments did). Returns
    None when the speakers barely interfere, i.e. one is inaudible.
    """
    weighted = sum(abs(z) ** 2 * cmath.exp(1j * math.radians(p)) for p, z in heard.items())
    if 2 * abs(weighted) < 0.2 * sum(abs(z) ** 2 for z in heard.values()):
        return None
    return round(math.degrees(cmath.phase(weighted)) / PHASE_STEP) * PHASE_STEP % 360


def calibrate(voices, simulate, room):
    """First capture: silence, then each note in turn at gate level, like an orchestra tuning:
    left only, right only, then both speakers at each SWEEP phase."""
    plan = [(None, "silence", 0)] * 2
    for voice in voices:
        plan += [(voice, "left", 0), (voice, "right", 0)] + [(voice, "both", phase) for phase in SWEEP]
    playback = array("f", bytes(8 * SEGMENT * len(plan)))
    for index, (voice, kind, phase) in enumerate(plan):
        if voice is not None:
            put_segment(playback, index, voice.tone(GATE_LEVEL) if kind != "right" else SILENT,
                        voice.tone(GATE_LEVEL, phase) if kind != "left" else SILENT)
    recording, devices, flags, missing = run_capture(playback, simulate=simulate, **room)
    if flags or missing:
        raise RuntimeError(f"The audio stream glitched during calibration (flags={flags}, missing input={missing}).")
    windows = [read_window(recording, index) for index in range(len(plan))]
    for voice in voices:
        voice.floor = max(max(abs(voice.phasor(windows[index])) for index in (0, 1)), 1e-9)
        heard = {(kind, phase): voice.phasor(windows[index])
                 for index, (owner, kind, phase) in enumerate(plan) if owner is voice}
        left, right = abs(heard[("left", 0)]), abs(heard[("right", 0)])
        if min(left, right) <= 5 * voice.floor:
            raise ValueError(f"{voice.name} ({voice.frequency} Hz) is too close to the noise floor on one speaker. "
                             "Raise the system volume or pick another song.")
        add_phase = sweep_phase({phase: heard[("both", phase)] for phase in SWEEP})
        if add_phase is None:
            raise ValueError(f"The speakers barely interfere at {voice.name} ({voice.frequency} Hz). Pick another song.")
        # Turn the louder speaker down until both arrive equally strong.
        weaker = min(left, right)
        voice.left_level = GATE_LEVEL * weaker / left
        voice.right_level = GATE_LEVEL * weaker / right
        voice.scale = weaker
        voice.add_phase = add_phase
        voice.signal_to_floor = weaker / voice.floor
    return min(GATE_LEVEL, MAX_LEVEL / len(voices)), devices, len(plan)


class Performance:
    """Second capture: the gates, the rests that keep the rhythm, and the pilots."""

    def __init__(self, circuit, a, b, notes, voices, chord_level, pilot_every, events):
        self.gates = circuit["gates"]
        self.outputs = circuit["outputs"]
        self.events = events
        self.voices = {voice.frequency: voice for voice in voices}
        self.notes = [notes[index % len(notes)] for index in range(len(self.gates))]
        self.values = {f"{label}{i}": operand >> i & 1
                       for label, operand in (("a", a), ("b", b)) for i in range(len(self.outputs) // 2)}
        self.values["zero"] = 0
        self.trace = []
        self.pilots = []
        self.pending = None
        self.played = (SILENT, SILENT)
        # A pilot is every note at once on both speakers, balanced and scaled to fit under MAX_LEVEL,
        # with the right speaker at each SWEEP phase in turn.
        self.pilot_gain = chord_level / GATE_LEVEL
        left_chord = mix([voice.tone(voice.left_level * self.pilot_gain) for voice in voices])
        right_chords = {phase: mix([voice.tone(voice.right_level * self.pilot_gain, phase) for voice in voices])
                        for phase in SWEEP}
        self.heard_sweep = {}

        # Segment roles in playback order. A note of n beats is its gate followed by n - 1 rests.
        # The silent lead-in gives the first callback a chance to write the first gate.
        self.roles = [("lead", None)]
        for index, (_, _, segments) in enumerate(self.notes):
            if pilot_every and index and index % pilot_every == 0:
                self.roles += [("pilot", phase) for phase in SWEEP]
            self.roles += [("gate", index)] + [("rest", None)] * (segments - 1)
        self.playback = array("f", bytes(8 * SEGMENT * len(self.roles)))
        for index, (role, side) in enumerate(self.roles):
            if role == "pilot":
                put_segment(self.playback, index, left_chord, right_chords[side])

    def segment_complete(self, index, samples, playback):
        role, detail = self.roles[index]
        window = read_window(samples, index)
        if role == "gate":
            self.decode(index, window)
        elif role == "pilot":
            self.heard_sweep[detail] = {frequency: voice.phasor(window) for frequency, voice in self.voices.items()}
            if detail == SWEEP[-1]:
                self.recalibrate(index)
        following = index + 1
        if following < len(self.roles) and self.roles[following][0] == "gate":
            self.play_gate(following, playback)

    def play_gate(self, segment, playback):
        """Write the tones of the gate in `segment` from the bits decoded so far."""
        index = self.roles[segment][1]
        gate, voice = self.gates[index], self.voices[self.notes[index][1]]
        inputs = [self.values[wire] for wire in gate["inputs"]]
        inverted = gate["type"] in ("XOR", "NOT")
        phase = (voice.add_phase + 180 * inverted) % 360
        right_on = 1 if gate["type"] == "NOT" else inputs[1]
        self.played = (voice.left_tone if inputs[0] else SILENT, voice.right_tones[phase] if right_on else SILENT)
        put_segment(playback, segment, *self.played)
        self.pending = inputs, phase

    def decode(self, segment, window):
        index = self.roles[segment][1]
        gate, (name, frequency, _) = self.gates[index], self.notes[index]
        voice = self.voices[frequency]
        inputs, phase = self.pending
        amplitude = abs(voice.phasor(window))
        if not math.isfinite(amplitude):
            raise ValueError("The microphone amplitude is invalid.")
        threshold = THRESHOLDS[gate["type"]]
        normalized = amplitude / voice.scale
        output = int(normalized > threshold)
        self.values[gate["id"]] = output
        row = {
            "index": index, "gate": gate["id"], "type": gate["type"], "input_wires": gate["inputs"],
            "inputs": inputs, "output": output, "note": name, "frequency": frequency,
            "amplitude": amplitude, "normalized_amplitude": normalized, "threshold": threshold,
            "threshold_margin": abs(normalized - threshold), "speaker_phase_deg": phase,
            "calibration_scale": voice.scale, "segment": segment,
        }
        self.trace.append(row)
        # The event also carries what was played and heard, for the Multiplier tab's scope.
        # Raw arrays here; the writer thread encodes them so the audio callback never waits.
        voice_left, voice_right = self.played
        self.events.put(("gate", {**row, "samples": {
            "left": voice_left[OFFSET:OFFSET + WINDOW], "right": voice_right[OFFSET:OFFSET + WINDOW],
            "microphone": array("f", window)}}))

    def recalibrate(self, segment):
        """Refresh every note's scale and adding phase from the pilot sweep that just ended."""
        updated, skipped = [], []
        for frequency, voice in self.voices.items():
            heard = {phase: self.heard_sweep[phase][frequency] for phase in SWEEP}
            # Balanced speakers each arrive at sqrt(mean loudness² / 2).
            each = math.sqrt(sum(abs(z) ** 2 for z in heard.values()) / len(SWEEP) / 2)
            add_phase = sweep_phase(heard)
            if add_phase is None or each <= 3 * voice.floor:
                # A speaker faded into the noise, e.g. someone moved near the laptop.
                # Keep the previous calibration instead of calibrating against noise.
                skipped.append(frequency)
                continue
            voice.scale = each / self.pilot_gain
            voice.add_phase = add_phase
            updated.append({"note": voice.name, "frequency": frequency, "scale": voice.scale,
                            "constructive_phase_deg": voice.add_phase})
        pilot = {"segment": segment, "after_gates": len(self.trace), "notes": updated, "skipped": skipped}
        self.pilots.append(pilot)
        self.events.put(("pilot", pilot))


def write_events(events):
    """Print from a thread of its own so the audio callback never waits on stdout."""
    while (event := events.get()) is not None:
        name, data = event
        if "samples" in data:
            data = {**{key: value for key, value in data.items() if key != "samples"},
                    **{key: encode_samples(value) for key, value in data["samples"].items()}}
        emit(name, **data)


def read_params(params):
    unknown = set(params) - {"a", "b", "width", "song", "pilot_every", *ROOM_KEYS}
    if unknown:
        raise ValueError(f"Unknown parameters: {', '.join(sorted(unknown))}.")
    width = params.get("width", 4)
    if type(width) is not int or width not in range(2, 9):
        raise ValueError("width must be an integer from 2 to 8.")
    operands = [params.get("a"), params.get("b")]
    if any(type(value) is not int or not 0 <= value < 2 ** width for value in operands):
        raise ValueError(f"a and b must be integers from 0 to {2 ** width - 1}.")
    pilot_every = params.get("pilot_every", 16)
    if type(pilot_every) is not int or pilot_every < 0:
        raise ValueError("pilot_every must be zero or a positive integer.")
    song = params.get("song", "jingle")
    if not isinstance(song, str):
        raise ValueError("song must be the id of a song.")
    room = {key: params[key] for key in ROOM_KEYS if key in params}
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in room.values()):
        raise ValueError("drift, noise and seed must be numbers.")
    return operands, width, song, pilot_every, room


def reference_divergences(gates, trace, a, b, width):
    """Digital comparison, made only after the sound-driven circuit has finished."""
    values = {f"{label}{i}": operand >> i & 1 for label, operand in (("a", a), ("b", b)) for i in range(width)}
    values["zero"] = 0
    logic = {"AND": lambda x, y: x & y, "XOR": lambda x, y: x ^ y, "OR": lambda x, y: x | y, "NOT": lambda x: 1 - x}
    divergences = []
    for gate, measured in zip(gates, trace, strict=True):
        expected = logic[gate["type"]](*(values[wire] for wire in gate["inputs"]))
        values[gate["id"]] = expected
        if measured["output"] != expected:
            divergences.append({"gate": gate["id"], "expected": expected, "decoded": measured["output"]})
    return divergences


def perform(args, events):
    (a, b), width, song_id, pilot_every, room = read_params(args.params)
    if room and not args.simulate:
        raise ValueError("drift, noise and seed describe the synthetic room and need --simulate.")
    if not 0 < GATE_LEVEL <= MAX_LEVEL:
        raise ValueError(f"PHASE_SHIFT_MELODY_LEVEL must be greater than 0 and at most {MAX_LEVEL}.")
    title, notes = load_song(song_id)
    args.output.mkdir(parents=True, exist_ok=False)
    circuit = load_wiring(width)
    names = {frequency: name for name, frequency, _ in notes}
    if not all(200 <= frequency <= 4000 for frequency in names):
        raise ValueError("Every note must lie between 200 and 4000 Hz.")
    voices = [Voice(name, frequency) for frequency, name in sorted(names.items())]

    chord_level, devices, calibration_segments = calibrate(voices, args.simulate, room)
    for voice in voices:
        voice.render()
    run = Performance(circuit, a, b, notes, voices, chord_level, pilot_every, events)
    events.put(("calibrated", {
        "song": song_id, "title": title, "gates": len(run.gates), "segments": len(run.roles),
        "seconds": len(run.roles) * SEGMENT / RATE,
        "notes": [{"note": voice.name, "frequency": voice.frequency, "scale": voice.scale,
                   "left_level": voice.left_level, "right_level": voice.right_level,
                   "constructive_phase_deg": voice.add_phase, "signal_to_floor": voice.signal_to_floor}
                  for voice in voices],
    }))
    if args.simulate and "drift" in room:
        # The synthetic room restarts with each capture; carry on from where calibration left it.
        room = {**room, "right_delay": 0.00021 + room["drift"] * calibration_segments * SEGMENT / RATE}
    recording, devices, flags, missing = run_capture(run.playback, run.segment_complete, simulate=args.simulate, **room)
    if len(run.trace) != len(run.gates):
        raise RuntimeError("The capture finished before the circuit did.")

    bits = "".join(str(run.values[wire]) for wire in reversed(run.outputs))
    product = int(bits, 2)
    summary = {
        "song": song_id, "title": title, "operands": [a, b], "width": width, "simulated": args.simulate,
        "devices": devices, "gates_completed": len(run.trace), "segments": len(run.roles),
        "product": product, "binary": bits, "digital_reference": a * b, "matches_reference": product == a * b,
        "gate_divergences": reference_divergences(run.gates, run.trace, a, b, width),
        "closest_threshold": min(run.trace, key=lambda row: row["threshold_margin"]),
        "pilots": len(run.pilots), "skipped_pilot_notes": sum(len(pilot["skipped"]) for pilot in run.pilots),
        "stream_flags": flags, "missing_input": missing,
    }
    events.put(("complete", summary))
    (args.output / "report.json").write_text(json.dumps({**summary, "pilot_log": run.pilots, "trace": run.trace}, indent=2) + "\n")
    write_recording(args.output / "microphone.wav", recording)


def main():
    args = parse_args(__doc__)
    events = SimpleQueue()
    writer = Thread(target=write_events, args=(events,), daemon=True)
    writer.start()
    events.put(("calibrating", {}))
    failed = False
    try:
        perform(args, events)
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        events.put(("error", {"message": str(error.__cause__ or error)}))
        failed = True
    finally:
        events.put(None)
        writer.join()
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
