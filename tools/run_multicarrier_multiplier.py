"""Run the physical multiplier on several simultaneous MacBook audio carriers."""
import argparse
import json
from pathlib import Path
from queue import SimpleQueue
from threading import Thread

from run_physical_multiplier import write_events
from test_carrier_capacity import multiply

PROFILE = Path(__file__).with_name("macbook_carriers.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("a", type=int)
    parser.add_argument("b", type=int)
    parser.add_argument("--width", type=int, choices=range(4, 9), required=True)
    parser.add_argument("--carriers", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    candidates = json.loads(PROFILE.read_text())
    if not 2 <= args.carriers <= len(candidates):
        parser.error(f"choose between 2 and {len(candidates)} carriers")
    if not all(0 <= n < 2 ** args.width for n in (args.a, args.b)):
        parser.error("operands must fit in the selected bit width")
    args.output.mkdir(parents=True, exist_ok=False)
    events = SimpleQueue()
    writer = Thread(target=write_events, args=(events,), daemon=True)
    writer.start()
    events.put(("calibrating", {}))
    failed = False
    try:
        report = multiply(args.output, candidates, args.carriers, args.a, args.b, args.width, events)
        (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        summary = {key: value for key, value in report.items() if key != "trace"}
        events.put(("complete", {**summary, "gates_completed": report["gates"]}))
    except (ValueError, RuntimeError, OSError) as error:
        events.put(("error", {"message": str(error.__cause__ or error)}))
        failed = True
    finally:
        events.put(None)
        writer.join()
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
