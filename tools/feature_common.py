"""Shared plumbing for feature runners (tools/feature_<name>.py) started by the GUI bridge.

A feature runner is launched as
    python3 -B tools/feature_<name>.py --params '<json object>' --output <new dir> [--simulate]
and prints one JSON object per line on stdout: {"event": "calibrating"}, its own
progress events, then {"event": "complete", ...} or {"event": "error", "message": ...}.
"""
import argparse
import base64
import json
from array import array
from pathlib import Path
import sys

from probe_interference import INPUT_DEVICE, OUTPUT_DEVICE, RATE, SEGMENT, capture


def parse_args(description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--params", type=json.loads, default={}, help="JSON object of run parameters")
    parser.add_argument("--output", type=Path, required=True, help="Directory to create for recordings and reports")
    parser.add_argument("--simulate", action="store_true",
                        help="Run against a synthetic room instead of the speakers and microphone")
    args = parser.parse_args()
    if not isinstance(args.params, dict):
        parser.error("--params must be a JSON object")
    return args


def emit(event, **data):
    print(json.dumps({"event": event, **data}, allow_nan=False), flush=True)


def encode_samples(samples):
    """Base64 little-endian float32, as src/shared/bridge.ts decodeSamples expects."""
    samples = array("f", samples)
    if sys.byteorder != "little":
        samples.byteswap()
    return base64.b64encode(samples.tobytes()).decode("ascii")


def simulated_capture(playback, on_segment=None, *, latency=0.186, right_delay=0.00021,
                      left_gain=0.8, right_gain=0.55, noise=2e-4, drift=0.0, seed=1):
    """Stand-in for probe_interference.capture that opens no audio device.

    The microphone hears each speaker through its own delay and gain plus noise,
    so the phase at which the speakers add depends on frequency, as in a room.
    right_delay is the extra path of the right speaker in seconds; drift adds to it
    every second, which rotates the cancel phase during a run. on_segment follows the
    same contract as capture: it is called after every SEGMENT and may write the
    following segments of playback.
    """
    import numpy as np

    frames = len(playback) // 2
    samples = array("f", [0.0]) * frames
    mic = np.frombuffer(samples, dtype=np.float32)
    stereo = np.frombuffer(playback, dtype=np.float32)
    rng = np.random.default_rng(seed)

    def delayed(channel, start, stop, delay):
        position = np.arange(start, stop) - delay * RATE
        whole = np.floor(position).astype(int)
        fraction = position - whole
        source = stereo[channel::2]
        earlier = np.where(whole >= 0, source[np.clip(whole, 0, frames - 1)], 0)
        later = np.where(whole + 1 >= 0, source[np.clip(whole + 1, 0, frames - 1)], 0)
        return earlier * (1 - fraction) + later * fraction

    for index in range(frames // SEGMENT):
        start, stop = index * SEGMENT, (index + 1) * SEGMENT
        extra = right_delay + drift * start / RATE
        mic[start:stop] = (left_gain * delayed(0, start, stop, latency) +
                           right_gain * delayed(1, start, stop, latency + extra) +
                           noise * rng.standard_normal(SEGMENT))
        if on_segment is not None:
            on_segment(index, samples, playback)
    return samples, {"input": "simulated room", "output": "simulated room"}, 0, False


def run_capture(playback, on_segment=None, simulate=False, **room):
    """Play interleaved stereo float32 `playback` and return what capture() returns."""
    if simulate:
        return simulated_capture(playback, on_segment, **room)
    return capture(playback, INPUT_DEVICE, OUTPUT_DEVICE, on_segment=on_segment)
