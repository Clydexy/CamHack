# PHASE//SHIFT

A browser-based acoustic computing workstation for the **Out of Sync** hackathon. Two unsigned operands, each selectable from 4 to 8 bits, enter a multiplier built from primitive acoustic gates. Every primitive generates independent channel samples, captures their superposition, estimates the carrier amplitude, and thresholds that measurement. The result is assembled from the circuit's output wires.

**Simulated mode** runs in the browser. **MacBook audio mode** uses the built-in speakers and microphone through a local Python bridge.

## Run

Requires Node.js 20.19+ or 22+ and npm.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite. For a production bundle and verification:

```sh
npm test
npm run build
```

The production static application is emitted to `dist/`. Serve it with a static web server; no server-side services are required.

## Run live on a MacBook

With the npm dependencies and PortAudio installed, run:

```sh
npm run physical
```

Open the printed loopback address, choose **MacBook audio**, and press **Run on MacBook**. Allow microphone access for the terminal if macOS prompts. Choose an operand width from **4 to 8 bits** and **1 to 26 simultaneous frequencies**. Single-carrier mode plays 2.2 kHz. Multiple-carrier mode uses the profile measured on this MacBook and recalibrates speaker balance, phase, and amplitude against the built-in microphone before every run. Only gates with resolved inputs share a capture. Larger circuits or more carriers may expose acoustic errors, which remain visible in the trace. The measured carrier profile is specific to this laptop and room setup.

The graph, oscilloscope, and timeline update as Python decodes each gate. Follow the active gate or select a completed gate to inspect its playback buffers and microphone samples. **Export trace** includes the full 200 ms capture for each gate. The bridge binds to localhost, and recordings stay on this machine. Hardware mode offers Start and Stop while the simulation retains its pause, step, and disturbance controls.

## Run live on Linux

The same bridge runs on Linux (tested on Ubuntu 24.04 with PipeWire). Install PortAudio, plus numpy for multiple-carrier mode, then start it the same way:

```sh
sudo apt install libportaudio2 python3-numpy
npm run physical
```

The UI still says **MacBook audio**; it drives this machine's audio. By default the bridge opens ALSA's `default` device, which follows the PipeWire/PulseAudio default output and input. Set those to the built-in speakers and microphone (not headphones, HDMI or Bluetooth) in sound settings. To pick devices explicitly, list them and set environment variables, matched exactly first and then by substring:

```sh
python3 tools/probe_interference.py --list-devices
PHASE_SHIFT_INPUT=pipewire PHASE_SHIFT_OUTPUT=pipewire npm run physical
```

`PHASE_SHIFT_PORTAUDIO=/path/to/libportaudio.so.2` overrides the library location. On Linux the stream uses PortAudio's higher default latency to avoid underruns; the 250 ms capture offset absorbs it (measured round trip on a ThinkPad X9-15: about 186 ms).

The MacBook's fixed speaker phase (300° add, 120° cancel) does not transfer to other laptops: the phase at which two speakers add or cancel depends on where they sit relative to the microphone, and on a ThinkPad it also drifts by tens of degrees over a minute as people and objects move nearby. Off macOS the single-carrier runner therefore:

- measures the constructive phase from its left-only and right-only calibration tones at the start of every run (`--auto-phase`), snapping to 15° steps, and cancels at that phase plus 180°;
- inserts a left/right pilot pair every 8 gates (`--recalibrate-every 8`) and re-measures the amplitude scale and phase from it, so slow drift during a run is tracked. If a speaker briefly drops into the noise during a pilot, that pilot is skipped (listed under `skipped_pilots` in the report) and the previous calibration is kept;
- plays each speaker alone for about 3 seconds before every run (`--auto-balance`) and rebalances their levels so both reach the microphone equally loud, starting from 0.035 (left) and 0.05 (right). Unbalanced speakers cannot cancel below the XOR threshold, and the balance is not stable: on the ThinkPad X9-15 it was even one day and 2.2× the next. If the quieter speaker arrives less than 10× above the background noise, the run stops and asks for more volume;
- stops with a message if the speaker volume changes during the run (read with PipeWire's `wpctl`). Every gate is decoded against levels measured at the start, so a volume change mid-run silently corrupts all later gates.

Runs need the speakers fairly loud: in a noisy room the ThinkPad needed 100% system volume. Set the volume before starting, then keep hands off the laptop and its volume until the run finishes. Reaching for the laptop moves the sound reflections and is the main remaining source of misread gates.

The GUI uses these defaults. Override them for another laptop with `PHASE_SHIFT_LEFT_LEVEL` and `PHASE_SHIFT_RIGHT_LEVEL` (starting levels before balancing), `PHASE_SHIFT_FREQUENCY`, `PHASE_SHIFT_AUTO_PHASE`, `PHASE_SHIFT_AUTO_BALANCE` and `PHASE_SHIFT_RECALIBRATE_EVERY`. macOS defaults are unchanged.

`tools/macbook_carriers.json` was measured on a MacBook, so multiple-carrier mode needs re-profiling with `tools/test_carrier_capacity.py` before it is reliable here.

## Present the demo

1. Choose **Perfect synchronisation**. The 13 × 11 circuit evaluates through measured signals, producing 143. At the default 4-bit width the output is `10001111`.
2. Choose **Computational collapse**. A 125° relative channel phase disturbance corrupts physical samples before detection. Incorrect outputs remain in the circuit.
3. Choose **Localised corruption**. Only a partial-product gate receives a 180° disturbance. The error view follows affected downstream dependencies.
4. Choose **Recovery**, or **Resynchronise & run**, to restore ideal parameters and run afresh.
5. Choose **Wave inspection**, then select gates or expand an adder. Inspect actual channel arrays, microphone capture, frequency spectrum, amplitude, fixed threshold, confidence, and upstream signal sources.

Pause and resume execution, or step one primitive at a time. Phase can target the whole fabric or the selected primitive. Changes apply to gates evaluated after the change; historical captures remain immutable. To inspect a different phase at a gate already evaluated, change the phase and execute a fresh run. Use **Reset** before completion to restart with the current settings. Completed executions restart when Execute is pressed.

The settings icon reveals drift, seeded jitter, carrier/sample-rate settings, propagation delays, microphone failure, and virtual-backend calibration. Speaker gains, mute switches, and background noise are available in the main control panel. Export trace downloads all captured arrays and acoustic parameters as JSON.

## Wave physics

Binary zero encodes silence; binary one encodes a unit sinusoid. Each primitive regenerates carrier signals from its upstream decoded bits: this is a cascade of actively restored acoustic gates, not a single passive wave network.

At each sample the backend applies independent gains and propagation delays, relative right-channel phase, capture-local linear drift, seeded phase jitter, muting, and uniform background noise before combining channels into a simulated microphone capture. Phase and propagation use interpolated circular delay of the finite carrier buffer. Defaults use an integer number of carrier periods (1,500 Hz at 48,000 samples/s, 256 samples). Non-integral carrier windows have a loop-boundary artifact when applying nonzero circular delays; they model a repeated finite buffer rather than an infinite steady sinusoid. The UI preserves any resulting computation errors. The carrier-amplitude estimator itself supports non-integral windows.

The detector fits `a sin(ωt) + b cos(ωt)` to microphone samples with a two-variable least-squares fit. Amplitude is `sqrt(a² + b²)`, independent of the detected carrier phase. RMS fit residual supplies a quality indicator; the displayed confidence is a heuristic fit score, not a calibrated probability. The decoder receives only the measured amplitude, validity, and a fixed threshold. No original input bits are available to it.

| Gate | Relative encoding phase | Ideal amplitudes (00, 01, 10, 11) | Threshold |
| --- | --- | --- | --- |
| AND | 0° | 0, 1, 1, 2 | > 1.5 |
| OR | 0° | 0, 1, 1, 2 | > 0.5 |
| XOR | 180° | 0, 1, 1, 0 | > 0.5 |
| NOT | Input vs. constant unit reference at 180° | Input 0 → 1; input 1 → 0 | > 0.5 |

Noise and disturbances alter samples, never bits directly. Non-finite samples, backend-invalid captures, unidentifiable carriers, or invalid upstream results yield `null` outputs. Dependents are marked invalid and never receive a substitute digital answer. Low-confidence but finite captures retain their measured decision; they are intentionally allowed to cause errors.

## Multiplier architecture

`src/engine/circuit.ts` creates one partial-product AND gate per operand-bit pair. Partial products are reduced into twice the operand width in output columns. Each column reduces triples with full-adders and remaining pairs with half-adders, placing sums in the same column and carries in the next. The resulting column-reduction array is a directed acyclic graph, evaluated in dependency order.

A half-adder contains XOR and AND. A full-adder contains two XORs, two ANDs and one OR. These describe wiring only: all are passed through the same sampled acoustic primitive executor. Output wires are weighted and summed to render an unsigned 8-bit integer; operands are never multiplied by the acoustic engine.

The graph groups adders for readability. Expand a group to select its captured internal primitives. Wire colours track available signals and affected dependency cones. Red gate borders identify actual reference divergence; affected descendants can be highlighted even when a particular descendant happens to decode correctly.

## Computational integrity and verification

- `src/engine/acoustic.ts`: wave encoders, replaceable backend, sample-only detector and decoder.
- `src/engine/circuit.ts`: circuit construction, dependency scheduling, invalid propagation, output-wire rendering.
- `src/engine/reference.ts`: conventional digital verification, imported only by the UI. Its output never feeds acoustic execution.
- `src/engine/engine.test.ts`: gate truth combinations, half/full adders, exhaustive 256 operand pairs, amplitude fitting, cancellation, deterministic noise, corruption/recovery, invalid propagation, and a deliberately silent backend proving outputs depend on samples.

The comparison toggle controls only UI annotations. It does not alter measurements, thresholds, scheduling, or results. Historical trace events retain their exact samples, full configuration, timestamp, inputs, output and validity. Reference comparison is computed separately against the selected operands, which reset the trace whenever changed.

## Replacing the backend with hardware

Implement the `AcousticBackend` interface in `src/engine/acoustic.ts`:

```ts
interface AcousticBackend {
  calibrate(): Promise<CalibrationResult>;
  transmit(
    leftSamples: Float32Array,
    rightSamples: Float32Array,
    config: AcousticConfig
  ): Promise<AcousticCapture>;
}
```

A future `PhysicalAcousticBackend` should:

1. Request explicit opt-in for microphone capture and audio playback, start at comfortable low output gain, and route independent channels to a stereo output.
2. Use an AudioWorklet or equivalent synchronized playback/capture path to transmit each provided channel buffer and return raw microphone samples. Await a complete capture before resolving the promise; the scheduler already awaits transmissions.
3. Calibrate the physical carrier response to unit amplitude, measure channel latency and microphone scale, and align the capture window. Disable browser echo cancellation, noise suppression and automatic gain where available; document any unavoidable processing.
4. Apply desired disturbances once, either in outgoing samples or by physically changing the setup, and record the effective configuration with each capture. Return `valid: false` for missing, clipped, incomplete or unreliable captures.
5. Retain the same normalized amplitude thresholds and sample-only detector. If room response prevents reliable threshold separation, fail calibration rather than substituting digital computation.

Inject the backend instance at the UI's backend construction point. Circuit wiring, primitive scheduling, invalid-result handling, decoder, and inspector consume the interface and captures without needing physical-hardware logic. Current calibration verifies the ideal virtual backend only; it does not compensate user-selected disturbances or measure real hardware.

The physical runner uses PortAudio through a localhost Python bridge. The standalone simulated app needs no account or deployment.
