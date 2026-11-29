// Client for feature runners behind the local Python audio bridge (tools/physical_gui.py).
// The bridge only exists under `npm run physical`; in `npm run dev` bridgeAvailable() is false.
export interface ToolEvent { event: string; [key: string]: unknown }

export async function bridgeAvailable(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch('/api/physical', { signal });
    return response.ok && !!response.headers.get('Content-Type')?.includes('application/json') &&
      (await response.json()).available === true;
  } catch { return false; }
}

// Runs tools/feature_<tool>.py with `params` and reports each JSON line it prints.
// Resolves after the runner's `complete` event; rejects on an `error` event or a cut stream.
export async function streamTool(tool: string, params: Record<string, unknown>, runId: string, signal: AbortSignal,
  onEvent: (event: ToolEvent) => void) {
  const response = await fetch('/api/physical/tool', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId, tool, params }), signal,
  });
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message ?? 'Unable to start the physical run.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = ''; let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line) as ToolEvent;
        if (event.event === 'error') throw new Error(String(event.message));
        onEvent(event);
        if (event.event === 'complete') complete = true;
      }
    }
    if (!complete) throw new Error('The audio stream ended before the run finished.');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function stopTool(runId: string) {
  return fetch('/api/physical/stop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId }), keepalive: true,
  });
}

// Runners send sample arrays as base64 little-endian float32.
export function decodeSamples(encoded: string): Float32Array {
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
}
