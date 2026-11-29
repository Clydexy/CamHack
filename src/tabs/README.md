# Tabs

Each demo is a tab. A tab owns one folder, `src/tabs/<id>/`, and optionally one hardware runner, `tools/feature_<id>.py`. Tabs are listed in `registry.ts`; `Shell.tsx` loads a tab on first visit and keeps it mounted afterwards.

## What a tab is

`src/tabs/<id>/index.tsx` default-exports a component that takes `TabProps` (`{ active: boolean }`).

- `active` is `false` while another tab is showing. Pause timers, animation frames and audio then.
- Wrap the page in `<div className="tab-page">` and start it with `<TabHeader>`.
- Put tab styles in `src/tabs/<id>/<id>.css`, imported from `index.tsx`, with every class prefixed by the tab id (`.melody-roll`). The global sheets are `src/style.css` and `src/shared/shared.css`.
- Put logic in plain `.ts` modules next to it, with `*.test.ts` files (vitest).

## Shared code

| File | Gives you |
| --- | --- |
| `src/engine/acoustic.ts` | `acousticGate`, `SimulatedAcousticBackend`, `estimateAmplitude`, `encode`, `idealConfig`, `thresholdFor` |
| `src/engine/circuit.ts` | `buildMultiplier`, `evaluateGate`, `executeCircuit`, `inputValues`, `readOutput`, types `Gate`, `Circuit`, `Trace` |
| `src/engine/reference.ts` | `digitalReference`, `descendants`. Comparison only |
| `src/shared/ui.tsx` | `TabHeader`, `Card`, `Stat`, `ModeBadge`, `Range` |
| `src/shared/shared.css` | `.tab-page`, `.tab-grid`, `.tab-stack`, `.tab-row`, `.card`, `.stat-row`, `.pill`, `.primary-button`, `.ghost-button`, `.tab-select`, `.tab-note`, `.mono` |
| `src/shared/audio.ts` | `playTones`, `renderTones`, `stopAudio`, `setVolume`: stereo tones in the browser |
| `src/shared/music.ts` | `noteFrequency`, `noteName`, `carrierFor`, `snapToGrid`, `pentatonic`, `gridWindow` |
| `src/shared/runStore.ts` | `useMultiplierRun()`: the Multiplier tab's latest run (traces with captures) |
| `src/shared/bridge.ts` | `bridgeAvailable`, `streamTool`, `stopTool`, `decodeSamples`: hardware runners |
| `tools/feature_common.py` | `parse_args`, `emit`, `encode_samples`, `run_capture`, `simulated_capture` |

Colours come from CSS variables: `--cyan` (signal, left channel), `--amber` (right channel), `--purple` (superposition, adders), `--green` (correct), `--red` (divergence), `--muted`, `--line`. Text uses DM Sans; labels and numbers use IBM Plex Mono.

## Rules of the engine

- **Bits come from waves.** Every result bit is decided from sampled signals: encode, superpose, fit the carrier amplitude, threshold. A plain digital computation may exist only to annotate what diverged, in separate code that never feeds the acoustic path.
- **Label the source.** Show `<ModeBadge mode="simulated"/>` or `"physical"` next to results. Never present simulated output as hardware output.
- **Whole cycles.** A capture window must hold a whole number of carrier cycles (`frequency * sampleCount / sampleRate` is an integer). `idealConfig` is 1500 Hz, 256 samples, 48 kHz. Carriers on the 5 Hz grid (`snapToGrid`) need `gridWindow()` = 9600 samples, the 200 ms window the hardware uses; such carriers are orthogonal to each other, so several can share one capture.
- **Gate encoding.** Bit 0 is silence, bit 1 is a unit sine. Left speaker carries input A, right speaker input B. AND and OR add in phase (thresholds 1.5 and 0.5); XOR and NOT use 180° (threshold 0.5).
- `SimulatedAcousticBackend.transmit(left, right, config)` applies gains, delays, phase error (`phase`, degrees, converted to a time shift at `config.frequency`), `drift`, `jitter`, `noise` and muting to any sample arrays, including multi-tone ones.

## Sound

Sound is off until the user turns it on with a control in the tab. Stop it (`stopAudio()`) when `active` becomes false or the run stops.

## Hardware runners

`POST /api/physical/tool` with `{ runId, tool, params }` (use `streamTool`) starts `python3 -B tools/feature_<tool>.py --params '<json>' --output <dir>` and streams the JSON lines it prints. The bridge exists only under `npm run physical`, so offer hardware controls only when `bridgeAvailable()` resolves true.

A runner:

- parses its arguments with `feature_common.parse_args` and validates `params` itself;
- prints `{"event": "calibrating"}`, then its own progress events with `emit`, then `{"event": "complete", ...}`, or `{"event": "error", "message": ...}` and a non-zero exit;
- plays and records through `feature_common.run_capture(playback, on_segment, simulate=args.simulate)`. `playback` is an interleaved stereo `array("f")`; `on_segment(index, samples, playback)` runs after each 512 ms `SEGMENT` and may write later segments, which is how a decoded bit feeds the next gate. Read a segment from `samples[index * SEGMENT + OFFSET : ... + WINDOW]` with `OFFSET = RATE // 4`, `WINDOW = RATE // 5`;
- calibrates every carrier it uses at the start (left-only and right-only tones give the amplitude scale and the phase at which the speakers add), and again with pilots during long runs. `tools/run_physical_multiplier.py` is the model to follow;
- keeps speaker levels at or below 0.08 and frequencies between 200 and 4000 Hz on the 5 Hz grid.

`--simulate` swaps the audio device for a synthetic room with per-speaker delay, gain, noise and optional drift, so a runner can be tested end to end without making a sound.

## Adding a tab

Create `src/tabs/<id>/index.tsx` and add one line to `registry.ts`.
