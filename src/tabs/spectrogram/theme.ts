// Canvas colours, mirroring the CSS variables in src/style.css.
export const theme = {
  plot: '#060a11',
  grid: '#1b2938',
  line: '#202c3c',
  muted: '#7e90a6',
  text: '#b6c7db',
  bright: '#e2eef8',
  cyan: '#63d5ee',
  amber: '#e8b56a',
  purple: '#ac8ef4',
  green: '#6bdab0',
  red: '#ff7489',
};

export const monoFont = (pixels: number, weight = 400) => `${weight} ${pixels}px "IBM Plex Mono", ui-monospace, monospace`;
