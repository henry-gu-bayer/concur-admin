export function clampColumnWidth(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function keyboardColumnWidth(key: string, width: number, min: number, max: number) {
  if (key === 'ArrowLeft') return clampColumnWidth(width - 16, min, max);
  if (key === 'ArrowRight') return clampColumnWidth(width + 16, min, max);
  if (key === 'Home') return min;
  if (key === 'End') return max;
  return null;
}
