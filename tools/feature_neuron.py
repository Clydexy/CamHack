"""Run the Neuron tab's digit classifier on the speakers: ten class scores as a ten-note arpeggio.

Params (JSON object): pixels (64 brightnesses from 0 to 1, row by row) and captures (how
many times to play and read the chord, default 3). With --simulate only: drift (seconds of
extra right-speaker delay per second), noise and seed of the synthetic room.

Every digit has its own carrier and its own segment, so each score gets the whole speaker
level (ten tones at once were too quiet to hear over a room). The left speaker plays that
digit's excitation (its positive weights times the pixels) plus a fixed offset, the right
speaker its inhibition (the magnitudes of its negative weights times the pixels), timed to
arrive in antiphase, so the microphone hears excitation + offset - inhibition: the
subtraction is done by the air, and the offset keeps the result positive so a plain
amplitude carries the sign.

The first capture calibrates the carriers two at a time: left alone, right alone, then both
speakers at three relative phases, whose loudness gives the phase at which they cancel.
"""
import json
import math
from pathlib import Path
from queue import SimpleQueue
from statistics import median
import sys
from threading import Thread

import numpy as np

from feature_common import emit, parse_args, run_capture
from probe_interference import RATE, SEGMENT, write_recording

WEIGHTS = Path(__file__).resolve().parent.parent / "src/tabs/neuron/weights.json"
WINDOW = RATE // 5
OFFSET = RATE // 4
MAX_LEVEL = 0.08          # per-channel ceiling shared by every runner; a chord's peak stays under it
GROUP = 2                 # carriers calibrated together; more would split the level too thinly to hear
SWEEP = (0, 120, 240)     # right-channel phases of the both-speaker calibration segments
ROOM_KEYS = ("drift", "noise", "seed")
RAMP = int(0.025 * RATE)
ENVELOPE = np.minimum(1.0, np.minimum(np.arange(SEGMENT), SEGMENT - 1 - np.arange(SEGMENT)) / RAMP)
# Major pentatonic from C6 on the 5 Hz grid, as pentatonic('C6', 10) in src/shared/music.ts.
# src/tabs/neuron/hardware.test.ts pins the browser's carriers to the same list.
CARRIERS = (1045, 1175, 1320, 1570, 1760, 2095, 2350, 2635, 3135, 3520)


def pentatonic(count=10, root_midi=84):
    steps = (0, 2, 4, 7, 9)
    return tuple(math.floor(440 * 2 ** ((root_midi + steps[i % 5] + 12 * (i // 5) - 69) / 12) / 5 + 0.5) * 5
                 for i in range(count))


assert pentatonic() == CARRIERS

ANGLES = 2 * np.pi * np.outer(CARRIERS, np.arange(SEGMENT)) / RATE   # carrier x sample
DETECT = np.exp(-1j * ANGLES[:, :WINDOW]) * 2j / WINDOW              # a tone A·sin(wt + p) reads A·e^(ip)


def chord(levels, phases=None):
    """One segment: carrier k at levels[k], advanced by phases[k] radians, with fades."""
    phases = np.zeros(len(CARRIERS)) if phases is None else np.asarray(phases)
    tones = np.asarray(levels)[:, None] * np.sin(ANGLES + phases[:, None])
    return (ENVELOPE * tones.sum(axis=0)).astype(np.float32)


SILENT = np.zeros(SEGMENT, dtype=np.float32)


def interleave(segments):
    """[(left, right), ...] as the interleaved stereo float32 array run_capture plays."""
    from array import array
    stereo = np.empty(2 * SEGMENT * len(segments), dtype=np.float32)
    for index, (left, right) in enumerate(segments):
        stereo[2 * SEGMENT * index:2 * SEGMENT * (index + 1):2] = left
        stereo[2 * SEGMENT * index + 1:2 * SEGMENT * (index + 1):2] = right
    return array("f", stereo.tobytes())


def phasors(samples, index):
    """Complex amplitude of every carrier in the capture window of segment `index`."""
    start = index * SEGMENT + OFFSET
    return DETECT @ np.frombuffer(samples, dtype=np.float32)[start:start + WINDOW]


def read_params(params):
    unknown = set(params) - {"pixels", "captures", *ROOM_KEYS}
    if unknown:
        raise ValueError(f"Unknown parameters: {', '.join(sorted(unknown))}.")
    pixels = params.get("pixels")
    if (not isinstance(pixels, list) or len(pixels) != 64 or
            any(type(value) not in (int, float) or not 0 <= value <= 1 for value in pixels)):
        raise ValueError("pixels must be 64 numbers from 0 to 1.")
    captures = params.get("captures", 1)
    if type(captures) is not int or captures not in range(1, 9):
        raise ValueError("captures must be an integer from 1 to 8.")
    room = {key: params[key] for key in ROOM_KEYS if key in params}
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in room.values()):
        raise ValueError("drift, noise and seed must be numbers.")
    return np.array(pixels, dtype=float), captures, room


def mix_drives(pixels):
    """Per digit, in score units: excitation for the left speaker, inhibition for the right.

    The same split as src/tabs/neuron/drives.ts: positive weights and a positive bias excite,
    negative ones inhibit, and their difference is the classifier's score.
    """
    model = json.loads(WEIGHTS.read_text())
    weights, bias = np.array(model["weights"]), np.array(model["bias"])
    excitation = np.maximum(weights, 0) @ pixels + np.maximum(bias, 0)
    inhibition = np.maximum(-weights, 0) @ pixels + np.maximum(-bias, 0)
    return excitation, inhibition


def offset_for(model):
    """A fixed left-speaker offset larger than any inhibition the weights allow for pixels in [0, 1].

    With it the microphone hears excitation + offset - inhibition, which is always positive, so
    its plain amplitude carries the score's sign. It depends on the weights only, never the pixels.
    """
    weights, bias = np.array(model["weights"]), np.array(model["bias"])
    most = (np.maximum(-weights, 0).sum(axis=1) + np.maximum(-bias, 0)).max()
    return 1.1 * float(most)


def calibrate(simulate, room):
    """First capture: silence, then GROUP carriers at a time: left only, right only, then both
    speakers at each SWEEP phase. Loudness² over the sweep gives each carrier's cancel phase
    from one segment's own superposition, which stream timing jitter cannot bias."""
    level = MAX_LEVEL / GROUP
    groups = [list(range(first, min(first + GROUP, len(CARRIERS)))) for first in range(0, len(CARRIERS), GROUP)]
    plan = [("silence", [], 0)] * 2
    for group in groups:
        plan += [("left", group, 0), ("right", group, 0)] + [("both", group, phase) for phase in SWEEP]
    segments = []
    for kind, group, phase in plan:
        levels = np.zeros(len(CARRIERS))
        levels[group] = level
        segments.append((chord(levels) if kind != "right" else SILENT,
                         chord(levels, np.full(len(CARRIERS), math.radians(phase))) if kind != "left" else SILENT))
    recording, devices, flags, missing = run_capture(interleave(segments), simulate=simulate, **room)
    if flags or missing:
        raise RuntimeError(f"The audio stream glitched during calibration (flags={flags}, missing input={missing}).")
    heard = [phasors(recording, index) for index in range(len(plan))]
    floor = np.maximum(np.abs(np.array(heard[:2])).max(axis=0), 1e-9)
    left, right = np.zeros(len(CARRIERS)), np.zeros(len(CARRIERS))
    for index, (kind, group, phase) in enumerate(plan):
        for k in group:
            if kind == "left":
                left[k] = abs(heard[index][k]) / level      # microphone amplitude per unit of speaker level
            elif kind == "right":
                right[k] = abs(heard[index][k]) / level
    weighted = np.zeros(len(CARRIERS), dtype=complex)
    total = np.zeros(len(CARRIERS))
    for index, (kind, group, phase) in enumerate(plan):
        if kind == "both":
            for k in group:
                weighted[k] += abs(heard[index][k]) ** 2 * np.exp(1j * math.radians(phase))
                total[k] += abs(heard[index][k]) ** 2
    # Below 1.5x the floor a speaker is effectively silent; between that and 5x its score is
    # noisy but usable, so warn and carry on rather than abort a live demo.
    weak = np.minimum(left, right) * level <= 1.5 * floor
    if weak.any():
        raise ValueError(f"{CARRIERS[int(np.argmax(weak))]} Hz is too close to the noise floor on one speaker. "
                         "Raise the system volume.")
    for k in np.flatnonzero(np.minimum(left, right) * level <= 5 * floor):
        print(f"{CARRIERS[k]} Hz is quiet on one speaker; digit {k}'s score will be noisy.", file=sys.stderr, flush=True)
    flat = 2 * np.abs(weighted) < 0.2 * total
    if flat.any():
        raise ValueError(f"The speakers barely interfere at {CARRIERS[int(np.argmax(flat))]} Hz.")
    # Loudness² at phase p is c + m·cos(p - constructive); weighting by e^(ip) leaves the constructive phase.
    cancel = np.angle(weighted) + np.pi
    return {"left": left, "right": right, "cancel": cancel, "floor": floor, "level": level,
            "signal_to_floor": np.minimum(left, right) * level / floor, "segments": len(plan), "devices": devices}


class Inference:
    """Second capture: two segments per digit and round, on that digit's carrier, so every score
    gets the whole speaker level. First the offset alone on the left speaker, as a reference;
    then left: excitation + offset, right: inhibition in antiphase. Reading the second against
    the first cancels the speakers' loudness wobbling from one half-second to the next."""

    def __init__(self, excitation, inhibition, offset, calibration, captures, events):
        self.events = events
        self.captures = captures
        self.offset = offset
        self.readings = []
        self.current = np.zeros(len(CARRIERS))
        # The quieter speaker is driven harder so that equal drives arrive equally loud.
        balance = calibration["left"] / calibration["right"]
        drive_left, drive_right = excitation + offset, inhibition * balance
        self.gain = MAX_LEVEL / np.maximum(np.maximum(drive_left, drive_right), 1e-9)
        self.left_levels, self.right_levels = drive_left * self.gain, drive_right * self.gain
        self.reference = np.zeros(len(CARRIERS))
        segments = []
        for _ in range(captures):
            for k in range(len(CARRIERS)):
                reference, left, right = (np.zeros(len(CARRIERS)) for _ in range(3))
                reference[k] = offset * self.gain[k]
                left[k], right[k] = self.left_levels[k], self.right_levels[k]
                segments += [(chord(reference), SILENT), (chord(left), chord(right, calibration["cancel"]))]
        self.playback = interleave(segments)

    def segment_complete(self, index, samples, _playback):
        round_index, rest = divmod(index, 2 * len(CARRIERS))
        k, drive = divmod(rest, 2)
        heard = abs(phasors(samples, index)[k])
        if not drive:
            self.reference[k] = heard
            return
        score = self.offset * (heard / max(self.reference[k], 1e-12) - 1)
        if not math.isfinite(score):
            raise ValueError("The microphone amplitude is invalid.")
        self.current[k] = score
        if k == len(CARRIERS) - 1:
            scores = self.current.copy()
            self.readings.append(scores)
            self.events.put(("capture", {"index": round_index, "scores": scores.tolist(),
                                         "prediction": int(np.argmax(scores))}))


def write_events(events):
    """Print from a thread of its own so the audio callback never waits on stdout."""
    while (event := events.get()) is not None:
        emit(event[0], **event[1])


def perform(args, events):
    pixels, captures, room = read_params(args.params)
    if room and not args.simulate:
        raise ValueError("drift, noise and seed describe the synthetic room and need --simulate.")
    args.output.mkdir(parents=True, exist_ok=False)
    excitation, inhibition = mix_drives(pixels)
    offset = offset_for(json.loads(WEIGHTS.read_text()))

    calibration = calibrate(args.simulate, room)
    run = Inference(excitation, inhibition, offset, calibration, captures, events)
    if max(run.left_levels.max(), run.right_levels.max()) > MAX_LEVEL * (1 + 1e-9):
        raise RuntimeError("The drive chords would exceed the speaker level limit.")
    events.put(("calibrated", {
        "captures": captures, "seconds": 2 * captures * len(CARRIERS) * SEGMENT / RATE, "offset": offset,
        "carriers": [{"digit": digit, "frequency": frequency, "left": float(calibration["left"][digit]),
                      "right": float(calibration["right"][digit]),
                      "cancel_phase_deg": float(np.degrees(calibration["cancel"][digit]) % 360),
                      "signal_to_floor": float(calibration["signal_to_floor"][digit]),
                      "left_level": float(run.left_levels[digit]), "right_level": float(run.right_levels[digit])}
                     for digit, frequency in enumerate(CARRIERS)],
    }))
    if args.simulate and "drift" in room:
        # The synthetic room restarts with each capture; carry on from where calibration left it.
        room = {**room, "right_delay": 0.00021 + room["drift"] * calibration["segments"] * SEGMENT / RATE}
    recording, devices, flags, missing = run_capture(run.playback, run.segment_complete, simulate=args.simulate, **room)
    if len(run.readings) != captures:
        raise RuntimeError("The capture finished before every chord was read.")

    scores = [median(reading[digit] for reading in run.readings) for digit in range(len(CARRIERS))]
    # Digital comparison, made only after the sound has been read.
    reference = (excitation - inhibition).tolist()
    prediction, expected = int(np.argmax(scores)), int(np.argmax(reference))
    summary = {
        "scores": scores, "prediction": prediction, "reference": reference, "reference_prediction": expected,
        "matches_reference": prediction == expected, "captures": captures, "simulated": args.simulate,
        "largest_score_error": max(abs(score - exact) for score, exact in zip(scores, reference)),
        "frequencies": list(CARRIERS), "devices": devices, "stream_flags": flags, "missing_input": missing,
    }
    events.put(("complete", summary))
    (args.output / "report.json").write_text(json.dumps(
        {**summary, "pixels": pixels.tolist(), "readings": [reading.tolist() for reading in run.readings]}, indent=2) + "\n")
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
    except (ValueError, RuntimeError, OSError) as error:
        events.put(("error", {"message": str(error.__cause__ or error)}))
        failed = True
    finally:
        events.put(None)
        writer.join()
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
