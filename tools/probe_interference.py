"""Measure laptop speaker interference with PortAudio and the built-in microphone."""
import argparse
import ctypes as ct
import json
import math
import os
import statistics
import struct
import sys
import wave
from array import array
from ctypes.util import find_library
from pathlib import Path

RATE = 48000
BLOCK = 512
SEGMENT = 24576  # 512 ms
PHASES = (0, 180, 90, 270, 30, 210, 120, 300, 60, 240, 150, 330)
MACOS = sys.platform == "darwin"
# PortAudio device names are matched exactly first, then by substring. On Linux,
# ALSA's "default" device follows the PipeWire/PulseAudio default sink and source.
DEFAULT_DEVICE = "MacBook" if MACOS else "default"
INPUT_DEVICE = os.environ.get("PHASE_SHIFT_INPUT", DEFAULT_DEVICE)
OUTPUT_DEVICE = os.environ.get("PHASE_SHIFT_OUTPUT", DEFAULT_DEVICE)


class DeviceInfo(ct.Structure):
    _fields_ = [
        ("version", ct.c_int), ("name", ct.c_char_p), ("host", ct.c_int),
        ("inputs", ct.c_int), ("outputs", ct.c_int),
        ("low_input", ct.c_double), ("low_output", ct.c_double),
        ("high_input", ct.c_double), ("high_output", ct.c_double),
        ("rate", ct.c_double),
    ]


class StreamParameters(ct.Structure):
    _fields_ = [
        ("device", ct.c_int), ("channels", ct.c_int), ("format", ct.c_ulong),
        ("latency", ct.c_double), ("host_info", ct.c_void_p),
    ]


Callback = ct.CFUNCTYPE(ct.c_int, ct.c_void_p, ct.c_void_p, ct.c_ulong,
                        ct.c_void_p, ct.c_ulong, ct.c_void_p)


def capture(playback, input_name, output_name, list_devices=False, on_segment=None, frames_per_buffer=BLOCK):
    lib_path = os.environ.get("PHASE_SHIFT_PORTAUDIO") or find_library("portaudio")
    if not lib_path:
        lib_path = next((str(path) for path in (
            Path("/opt/homebrew/lib/libportaudio.dylib"),
            Path("/usr/local/lib/libportaudio.dylib"),
            Path("/usr/lib/x86_64-linux-gnu/libportaudio.so.2"),
            Path("/usr/lib/aarch64-linux-gnu/libportaudio.so.2"),
        ) if path.exists()), None)
    if not lib_path:
        raise RuntimeError("PortAudio not found. On macOS, run brew install portaudio. "
                           "On Debian/Ubuntu, run sudo apt install libportaudio2.")
    pa = ct.CDLL(lib_path)
    pa.Pa_GetErrorText.argtypes = [ct.c_int]
    pa.Pa_GetErrorText.restype = ct.c_char_p
    pa.Pa_GetDeviceInfo.argtypes = [ct.c_int]
    pa.Pa_GetDeviceInfo.restype = ct.POINTER(DeviceInfo)
    pa.Pa_OpenStream.argtypes = [
        ct.POINTER(ct.c_void_p), ct.POINTER(StreamParameters), ct.POINTER(StreamParameters),
        ct.c_double, ct.c_ulong, ct.c_ulong, Callback, ct.c_void_p,
    ]
    for name in ("Pa_StartStream", "Pa_IsStreamActive", "Pa_CloseStream"):
        getattr(pa, name).argtypes = [ct.c_void_p]
    pa.Pa_Sleep.argtypes = [ct.c_long]

    def check(code):
        if code < 0:
            raise RuntimeError(pa.Pa_GetErrorText(code).decode())
        return code

    check(pa.Pa_Initialize())
    stream = ct.c_void_p()
    samples = array("f", [0.0]) * (len(playback) // 2)
    out_addr = playback.buffer_info()[0]
    in_addr = samples.buffer_info()[0]
    position = 0
    status_flags = 0
    missing_input = False
    callback_error = None

    @Callback
    def transfer(source, target, frames, _time, flags, _user):
        nonlocal position, status_flags, missing_input, callback_error
        count = min(frames, len(samples) - position)
        ct.memset(target, 0, frames * 8)
        ct.memmove(target, out_addr + position * 8, count * 8)
        if source:
            ct.memmove(in_addr + position * 4, source, count * 4)
        else:
            missing_input = True
        status_flags |= flags
        position += count
        if on_segment is not None:
            try:
                if frames != frames_per_buffer or flags or not source:
                    raise RuntimeError(f"Audio stream interrupted (frames={frames}, flags={flags}).")
                if position % SEGMENT == 0:
                    on_segment(position // SEGMENT - 1, samples, playback)
            except Exception as error:
                callback_error = error
                return 2  # paAbort
        return int(position == len(samples))

    try:
        devices_by_index = {
            index: pa.Pa_GetDeviceInfo(index).contents
            for index in range(check(pa.Pa_GetDeviceCount()))
        }
        if list_devices:
            for index, info in devices_by_index.items():
                print(f"{index}: {info.name.decode()} ({info.inputs} in, {info.outputs} out)")
            return None

        def select_device(name, direction, minimum):
            usable = {index: info.name.decode().casefold() for index, info in devices_by_index.items()
                      if getattr(info, direction) >= minimum}
            matches = [index for index, device in usable.items() if device == name.casefold()]
            if not matches:
                matches = [index for index, device in usable.items() if name.casefold() in device]
            if len(matches) != 1:
                raise RuntimeError(f"Expected one {direction} device matching {name!r}. Use --list-devices.")
            return matches[0]

        mic_index = select_device(input_name, "inputs", 1)
        speaker_index = select_device(output_name, "outputs", 2)
        mic = pa.Pa_GetDeviceInfo(mic_index).contents
        speaker = pa.Pa_GetDeviceInfo(speaker_index).contents
        devices = {"input": mic.name.decode(), "output": speaker.name.decode()}
        print(f"Input: {devices['input']} | Output: {devices['output']}", file=sys.stderr, flush=True)
        if speaker.outputs < 2:
            raise RuntimeError("The selected output does not provide two channels.")
        # Linux sound servers underrun more readily at PortAudio's low-latency
        # defaults. The 250 ms capture offset tolerates the higher latency.
        input_latency = mic.low_input if MACOS else mic.high_input
        output_latency = speaker.low_output if MACOS else speaker.high_output
        input_params = StreamParameters(mic_index, 1, 1, input_latency, None)
        output_params = StreamParameters(speaker_index, 2, 1, output_latency, None)
        check(pa.Pa_OpenStream(ct.byref(stream), ct.byref(input_params), ct.byref(output_params),
                               RATE, frames_per_buffer, 0, transfer, None))
        check(pa.Pa_StartStream(stream))
        print("Recording probe tones. Keep the laptop and room still.", file=sys.stderr, flush=True)
        while check(pa.Pa_IsStreamActive(stream)):
            pa.Pa_Sleep(100)
    finally:
        if stream:
            pa.Pa_CloseStream(stream)
        pa.Pa_Terminate()
    if callback_error is not None:
        raise RuntimeError("Acoustic gate stream aborted") from callback_error
    return samples, devices, status_flags, missing_input


def stimulus(level, frequency, right_level=None):
    right_level = level if right_level is None else right_level
    segments = []
    for phase_order in (PHASES, PHASES[::-1]):
        segments += [("silence", 0), ("left", 0), ("right", 0)]
        segments += [("both", phase) for phase in phase_order]
    segments.append(("silence", 0))
    return render_segments(segments, level, frequency, right_level), segments


def render_segments(segments, level, frequency, right_level):
    signal = array("f")
    ramp = int(0.025 * RATE)
    omega = math.tau * frequency / RATE
    for kind, phase in segments:
        offset = math.radians(phase)
        for i in range(SEGMENT):
            envelope = min(1.0, i / ramp, (SEGMENT - 1 - i) / ramp)
            signal.append(level * envelope * math.sin(omega * i) if kind in ("left", "both") else 0)
            signal.append(right_level * envelope * math.sin(omega * i + offset) if kind in ("right", "both") else 0)
    return signal


def analyze(samples, segments, frequency):
    # Skip edges to tolerate I/O latency and tone ramps. The 200 ms
    # window contains whole cycles for integer frequencies divisible by 5.
    size = RATE // 5
    offset = RATE // 4
    basis = [(math.sin(math.tau * frequency * i / RATE),
              math.cos(math.tau * frequency * i / RATE)) for i in range(size)]
    rows = []
    for index, (kind, phase) in enumerate(segments):
        start = index * SEGMENT + offset
        window = samples[start:start + size]
        a = sum(x * s for x, (s, _) in zip(window, basis)) * 2 / size
        b = sum(x * c for x, (_, c) in zip(window, basis)) * 2 / size
        rows.append({"kind": kind, "phase_deg": phase, "amplitude": math.hypot(a, b),
                     "rms": math.sqrt(sum(x*x for x in window) / size)})
    return rows


def write_recording(path, recorded):
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(b"".join(struct.pack("<h", round(max(-1, min(1, x))*32767)) for x in recorded))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list-devices", action="store_true")
    parser.add_argument("--input-device", default=INPUT_DEVICE)
    parser.add_argument("--output-device", default=OUTPUT_DEVICE)
    parser.add_argument("--frequency", type=int, default=1500)
    parser.add_argument("--level", type=float, default=0.018, help="Digital amplitude per channel")
    parser.add_argument("--right-level", type=float, help="Override the right-channel amplitude")
    parser.add_argument("--output", type=Path, default=Path("probe-results"))
    args = parser.parse_args()
    if args.list_devices:
        capture(array("f"), args.input_device, args.output_device, list_devices=True)
        return
    if not 200 <= args.frequency <= 4000 or args.frequency % 5:
        parser.error("frequency must be a multiple of 5 Hz between 200 and 4000 Hz")
    right_level = args.level if args.right_level is None else args.right_level
    if not (0 < args.level <= 0.08 and 0 < right_level <= 0.08):
        parser.error("level must be greater than zero and at most 0.08")
    args.output.mkdir(parents=True, exist_ok=True)
    playback, segments = stimulus(args.level, args.frequency, right_level)
    recorded, devices, flags, missing = capture(playback, args.input_device, args.output_device)
    rows = analyze(recorded, segments, args.frequency)
    write_recording(args.output / "microphone.wav", recorded)
    controls = {kind: statistics.median(row["amplitude"] for row in rows if row["kind"] == kind)
                for kind in ("silence", "left", "right")}
    phase_data = {phase: [row["amplitude"] for row in rows
                         if row["kind"] == "both" and row["phase_deg"] == phase] for phase in PHASES}
    constructive = max(PHASES, key=lambda phase: min(phase_data[phase]))
    destructive = min(PHASES, key=lambda phase: max(phase_data[phase]))
    high = min(phase_data[constructive])
    low = max(phase_data[destructive])
    solo_low = min(row["amplitude"] for row in rows if row["kind"] in ("left", "right"))
    solo_high = max(row["amplitude"] for row in rows if row["kind"] in ("left", "right"))
    silence_high = max(row["amplitude"] for row in rows if row["kind"] == "silence")
    floor = max(silence_high, 1e-9)
    depth = 20 * math.log10(max(high, 1e-9) / max(low, floor))
    observed = not missing and not flags and solo_low > 5 * floor and depth >= 6
    # One calibration scale must support both fixed thresholds and both repeats.
    scale_min = max(solo_high / 1.5, 2 * low, 2 * silence_high)
    scale_max = min(high / 1.5, 2 * solo_low)
    valid_thresholds = observed and scale_min < scale_max
    report = {
        "devices": devices, "frequency_hz": args.frequency, "playback_level": args.level,
        "right_playback_level": right_level,
        "stream_flags": flags, "missing_input": missing, "controls": controls,
        "constructive_phase_deg": constructive, "destructive_phase_deg": destructive,
        "constructive_min": high, "destructive_max": low, "suppression_db": depth,
        "interference_observed": observed, "and_xor_thresholds_feasible": valid_thresholds,
        "calibration_interval": [scale_min, scale_max], "segments": rows,
    }
    (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({key: value for key, value in report.items() if key != "segments"}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error))
