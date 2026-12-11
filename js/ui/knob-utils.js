/**
 * Quick Drum — Shared Rotary Encoder / Knob Math & SVG Arc Utilities
 * Shared by PadEditor, DrumSynthView, and MasterFxView.
 */

export function valueToNorm(spec, val) {
  const clamped = Math.max(spec.min, Math.min(spec.max, val));
  if (spec.curve === 'log') {
    const minL = Math.log(Math.max(1e-5, spec.min));
    const maxL = Math.log(Math.max(1e-5, spec.max));
    return (Math.log(Math.max(1e-5, clamped)) - minL) / (maxL - minL);
  }
  const lin = (clamped - spec.min) / (spec.max - spec.min);
  if (spec.curve === 'exp') {
    return Math.sqrt(Math.max(0, lin));
  }
  return lin;
}

export function normToValue(spec, norm) {
  const n = Math.max(0, Math.min(1, norm));
  let val;
  if (spec.curve === 'log') {
    const minL = Math.log(Math.max(1e-5, spec.min));
    const maxL = Math.log(Math.max(1e-5, spec.max));
    val = Math.exp(minL + n * (maxL - minL));
  } else {
    const curved = spec.curve === 'exp' ? n * n : n;
    val = spec.min + curved * (spec.max - spec.min);
  }
  if (spec.step) {
    val = Math.round(val / spec.step) * spec.step;
  }
  const snapRatio = spec.bipolarSnap ?? 0.025;
  if (spec.bipolar && Math.abs(val) < (spec.max - spec.min) * snapRatio) {
    val = 0;
  }
  return Math.max(spec.min, Math.min(spec.max, val));
}

export function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

export function describeArc(cx, cy, r, startAngle, endAngle) {
  if (Math.abs(endAngle - startAngle) < 0.5) return '';
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const sweep = endAngle > startAngle ? 1 : 0;
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function updateKnobVisual(ref, val) {
  const norm = valueToNorm(ref.spec, val);
  const angle = -135 + norm * 270;
  ref.pointer.style.transform = `rotate(${angle.toFixed(1)}deg)`;
  ref.readout.textContent = ref.spec.format(val);
  ref.dial.setAttribute('aria-valuenow', String(Number(val.toFixed(3))));
  if (ref.spec.bipolar) {
    ref.arcVal.setAttribute('d', describeArc(27, 27, 23, 0, angle));
  } else {
    ref.arcVal.setAttribute('d', describeArc(27, 27, 23, -135, angle));
  }
}
