"""Run an elementary cellular automaton on the speakers, one acoustic gate at a time.

Params (JSON object):
  rule         30, 90, 110 or 150 (default 90)
  cells        3 to 32 (default 16)
  generations  1 to 32 (default 8)
  seed         the starting row: "centre", or one 0/1 per cell as a string or a list
  wrap         true joins the two edges; false (default) reads zero beyond them

A gate takes one 512 ms segment on the single carrier, so a run is capped at 512 gates.
With --simulate, "drift" (seconds the right speaker's path grows per second) and "noise"
(microphone noise) shape the synthetic room.

Events: calibrating (with the expected duration), one gate per decoded gate, one row per
finished generation, then complete.
"""
import json
import math
from pathlib import Path
from queue import SimpleQueue
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from feature_common import emit, parse_args, run_capture
from probe_interference import RATE, SEGMENT, write_recording
import run_physical_multiplier as multiplier
from run_physical_multiplier import CALIBRATION, PILOT, AudioSettings, PhysicalRun, setting
from test_physical_gates import ADD_PHASE, FREQUENCY, LEFT_LEVEL, RIGHT_LEVEL

ROOT = Path(__file__).resolve().parent.parent
RULES = (30, 90, 110, 150)
MAX_CELLS = 32
MAX_GENERATIONS = 32
MAX_GATES = 512
MAX_LEVEL = 0.08
ONE = "one"
TRUTH = {"AND": int.__and__, "OR": int.__or__, "XOR": int.__xor__}


class ParamError(ValueError):
    pass


def whole(params, name, default, low, high):
    value = params.get(name, default)
    if type(value) is not int or not low <= value <= high:
        raise ParamError(f"{name} must be a whole number from {low} to {high}.")
    return value


def read_params(params, simulate):
    rule = params.get("rule", 90)
    if type(rule) is not int or rule not in RULES:
        raise ParamError(f"rule must be one of {', '.join(map(str, RULES))}.")
    cells = whole(params, "cells", 16, 3, MAX_CELLS)
    generations = whole(params, "generations", 8, 1, MAX_GENERATIONS)
    wrap = params.get("wrap", False)
    if type(wrap) is not bool:
        raise ParamError("wrap must be true or false.")

    seed = params.get("seed", "centre")
    if seed == "centre":
        start = [int(cell == cells // 2) for cell in range(cells)]
    else:
        start = [int(bit) if bit in ("0", "1") else bit for bit in seed] if isinstance(seed, (str, list)) else None
        if start is None or len(start) != cells or any(type(bit) is not int or bit not in (0, 1) for bit in start):
            raise ParamError(f'seed must be "centre" or {cells} bits, one per cell.')

    room = {}
    for name in ("drift", "noise"):
        if name not in params:
            continue
        value = params[name]
        if not simulate:
            raise ParamError(f"{name} only applies to the synthetic room; add --simulate.")
        if type(value) not in (int, float) or not math.isfinite(value) or (name == "noise" and value < 0):
            raise ParamError(f"{name} must be a finite number.")
        room[name] = float(value)
    return rule, cells, generations, wrap, start, room


def load_wiring(rule, cells, generations, wrap):
    """The gate list the Automaton tab draws, built by the tab's own TypeScript."""
    script = ("const [file, rule, cells, generations, edge] = process.argv.slice(1);"
              "console.log(JSON.stringify(require(file).buildAutomaton(Number(rule), Number(cells), Number(generations), edge)))")
    with TemporaryDirectory() as staging:
        bundle = Path(staging) / "rules.cjs"
        subprocess.run([
            str(ROOT / "node_modules/.bin/esbuild"), "src/tabs/automaton/rules.ts", "--bundle",
            "--platform=node", "--format=cjs", f"--outfile={bundle}", "--log-level=error",
        ], cwd=ROOT, check=True)
        raw = subprocess.check_output(
            ["node", "-e", script, str(bundle), str(rule), str(cells), str(generations), "wrap" if wrap else "zero"],
            cwd=ROOT, text=True)
    return json.loads(raw)


def two_input(gates):
    """PhysicalRun plays two-input gates, so NOT x becomes x XOR 1 on a constant-one wire."""
    return [{**gate, "type": "XOR", "inputs": [gate["inputs"][0], ONE]} if gate["type"] == "NOT" else gate
            for gate in gates]


def audio_settings(simulate):
    """The multiplier runner's defaults and PHASE_SHIFT_* overrides.

    The synthetic room has its own speaker delays, so a simulated run always measures the
    phase and follows it with pilots unless the environment says otherwise.
    """
    measured = simulate or not multiplier.MACOS
    flag = lambda value: value.lower() not in ("0", "false", "no")
    audio = AudioSettings(
        setting("FREQUENCY", FREQUENCY, int),
        setting("LEFT_LEVEL", 0.035 if measured else LEFT_LEVEL),
        setting("RIGHT_LEVEL", 0.05 if measured else RIGHT_LEVEL),
        setting("CONSTRUCTIVE_PHASE", ADD_PHASE) % 360,
        setting("AUTO_PHASE", measured, flag),
        setting("RECALIBRATE_EVERY", 8 if measured else 0, int),
    )
    if not 200 <= audio.frequency <= 4000 or audio.frequency % 5:
        raise ParamError("The carrier must be a multiple of 5 Hz between 200 and 4000 Hz.")
    if not all(0 < level <= MAX_LEVEL for level in (audio.left_level, audio.right_level)):
        raise ParamError(f"Speaker levels must be greater than 0 and at most {MAX_LEVEL}.")
    if audio.recalibrate_every < 0:
        raise ParamError("PHASE_SHIFT_RECALIBRATE_EVERY must be zero or positive.")
    balance = not simulate and setting("AUTO_BALANCE", not multiplier.MACOS, flag)
    return audio, balance


def segment_count(gates, recalibrate_every):
    """Segments PhysicalRun plays: calibration, the gates, and a pilot pair between batches."""
    pilots = (gates - 1) // recalibrate_every if recalibrate_every and gates else 0
    return len(CALIBRATION) + gates + len(PILOT) * pilots


def reference_rows(rule, start, generations, wrap):
    """The automaton computed digitally. Only compared with the acoustic rows afterwards."""
    rows = [start]
    for _ in range(generations):
        previous, count = rows[-1], len(start)
        read = lambda cell: previous[cell % count] if wrap or 0 <= cell < count else 0
        rows.append([rule >> (read(cell - 1) << 2 | read(cell) << 1 | read(cell + 1)) & 1 for cell in range(count)])
    return rows


class Progress:
    """Turns PhysicalRun's gate events into this runner's gate and row events."""

    def __init__(self, circuit):
        self.gates = circuit["gates"]
        self.per_cell = circuit["gatesPerCell"]
        self.cells = circuit["cells"]
        self.done = 0
        self.row = []
        self.rows = []

    def gate(self, data):
        gate = self.gates[self.done]
        self.done += 1
        emit("gate", gate=gate["id"], type=data["type"], generation=gate["row"], cell=gate["column"],
             inputs=data["inputs"], output=data["output"],
             normalized_amplitude=data["normalized_amplitude"], threshold=data["threshold"],
             speaker_phase_deg=data["speaker_phase_deg"], number=self.done, total=len(self.gates))
        if self.done % self.per_cell == 0:
            self.row.append(data["output"])
        if len(self.row) == self.cells:
            self.rows.append(self.row)
            emit("row", generation=gate["row"], cells=self.row)
            self.row = []


def write_events(events, progress):
    # Printing happens here, not in the audio callback that decodes the gates.
    while (event := events.get()) is not None:
        kind, data = event
        if kind == "gate":
            progress.gate(data)
        elif kind != "batch":
            emit(kind, **data)


def main():
    args = parse_args(__doc__)
    try:
        rule, cells, generations, wrap, start, room = read_params(args.params, args.simulate)
        audio, balance_first = audio_settings(args.simulate)
        circuit = load_wiring(rule, cells, generations, wrap)
        if len(circuit["gates"]) > MAX_GATES:
            raise ParamError(f"Rule {rule} with {cells} cells and {generations} generations is {len(circuit['gates'])} "
                             f"gates; the speakers take at most {MAX_GATES}. Use fewer cells or generations.")
        args.output.mkdir(parents=True, exist_ok=False)
    except ParamError as error:
        emit("error", message=str(error))
        return 2
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        emit("error", message=f"Could not prepare the automaton run: {error}")
        return 1

    gates = two_input(circuit["gates"])
    segments = segment_count(len(gates), audio.recalibrate_every)
    events = SimpleQueue()
    progress = Progress(circuit)
    writer = Thread(target=write_events, args=(events, progress), daemon=True)
    writer.start()
    events.put(("calibrating", {
        "rule": rule, "cells": cells, "generations": generations, "wrap": wrap, "start": start,
        "gates": len(gates), "segments": segments, "expected_seconds": round(segments * SEGMENT / RATE, 1),
        "carrier_hz": audio.frequency, "recalibrate_every": audio.recalibrate_every, "simulated": args.simulate,
    }))

    guard = balance = failure = None
    try:
        if not args.simulate:
            guard = multiplier.VolumeGuard()
            if balance_first:
                audio, balance = multiplier.balance_levels(audio, guard.initial)
                guard.check()
        run = PhysicalRun({"gates": gates, "outputs": []}, 0, 0, audio, events, guard)
        # PhysicalRun fills its wires from multiplier operands; the automaton's wires are the
        # starting row and the two constants.
        run.values = {"zero": 0, ONE: 1, **{f"g0c{cell}": bit for cell, bit in enumerate(start)}}
        recording, devices, flags, missing = run_capture(
            run.playback, run.segment_complete, simulate=args.simulate, **room)
        if guard is not None:
            guard.check()
        if len(run.trace) != len(gates):
            raise RuntimeError("The capture finished before the automaton did.")
    except (RuntimeError, ValueError, OSError) as error:
        failure = str(error.__cause__ or error)
    finally:
        if guard is not None:
            guard.stop()
        events.put(None)
        writer.join()
    if failure is not None:
        emit("error", message=failure)
        return 1

    # Compare only after the sound-driven automaton is complete.
    rows = [start, *progress.rows]
    reference = reference_rows(rule, start, generations, wrap)
    gate_errors = [
        {"gate": row["gate"], "inputs": row["inputs"], "decoded": row["output"]}
        for row in run.trace if row["output"] != TRUTH[row["type"]](*row["inputs"])
    ]
    summary = {
        "rule": rule, "cells": cells, "generations": generations, "wrap": wrap,
        "rows": rows, "reference": reference, "matches_reference": rows == reference,
        "cells_wrong": sum(a != b for decoded, expected in zip(rows, reference) for a, b in zip(decoded, expected)),
        "gates_completed": len(run.trace), "gate_errors": gate_errors,
        "closest_threshold": min(run.trace, key=lambda row: row["threshold_margin"]),
        "carrier_hz": audio.frequency, "speaker_levels": [audio.left_level, audio.right_level], "balance": balance,
        "constructive_phase_deg": run.add_phase, "destructive_phase_deg": run.cancel_phase,
        "calibrations": run.calibrations, "skipped_pilots": run.skipped_pilots,
        "duration_seconds": len(run.playback) / 2 / RATE, "simulated": args.simulate,
        "devices": devices, "stream_flags": flags, "missing_input": missing,
    }
    (args.output / "report.json").write_text(json.dumps({**summary, "trace": run.trace}, indent=2) + "\n")
    emit("complete", **summary)
    write_recording(args.output / "microphone.wav", recording)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
