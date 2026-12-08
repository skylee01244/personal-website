// Reusable form controls (segmented radio group, switch toggle, numeric stepper, field wrapper).
// All controls are keyboard accessible and at least 44px tall on touch devices (see css/styles.css).
import { h, nextId } from './dom.js';
import { iconSvg } from './icons.js';

/**
 * Segmented control (a radiogroup of buttons).
 * options: [{ value, label, sub? , title? }]. Returns the group element with .value, .setValue(v), .setOptions(opts).
 */
export function segmented({ name, options, value, onChange, ariaLabel, cls = '' }) {
  const group = h('div', { class: `seg ${cls}`, role: 'radiogroup', 'aria-label': ariaLabel || name || 'Options' });
  let current = value;
  let buttons = [];

  const sync = () => {
    for (const b of buttons) {
      const on = b.dataset.value === String(current);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle('is-on', on);
    }
    if (!buttons.some((b) => b.tabIndex === 0) && buttons[0]) buttons[0].tabIndex = 0;
  };

  const set = (v, fire) => {
    const opt = group._options.find((o) => String(o.value) === String(v));
    if (!opt) return;
    const changed = String(current) !== String(opt.value);
    current = opt.value;
    sync();
    if (fire && changed) onChange?.(opt.value);
  };

  const build = (opts) => {
    group._options = opts;
    buttons = opts.map((o) => h('button', {
      type: 'button', class: 'seg__opt', role: 'radio', 'aria-checked': 'false', title: o.title || null,
      dataset: { value: String(o.value) }, disabled: o.disabled || null,
      onclick: () => set(o.value, true),
    }, h('span', { class: 'seg__label' }, o.label), o.sub ? h('span', { class: 'seg__sub' }, o.sub) : null));
    group.replaceChildren(...buttons);
    sync();
  };

  group.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const enabled = buttons.filter((b) => !b.disabled);
    const i = enabled.findIndex((b) => b.dataset.value === String(current));
    const next = enabled[(i + keys[e.key] + enabled.length) % enabled.length];
    if (next) { next.focus(); next.click(); }
  });

  build(options);
  Object.defineProperty(group, 'value', { get: () => current });
  group.setValue = (v) => set(v, false);
  group.setOptions = (opts, v = current) => { build(opts); set(v, false); };
  return group;
}

/** Switch toggle (checkbox with role=switch). Returns the label element with .checked and .setChecked(bool). */
export function toggle({ label, desc, checked = false, onChange, id = nextId('tg') }) {
  const input = h('input', { type: 'checkbox', role: 'switch', class: 'toggle__input', id, 'aria-describedby': desc ? `${id}-d` : null });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange?.(input.checked));
  const el = h('label', { class: 'toggle', for: id },
    h('span', { class: 'toggle__text' },
      h('span', { class: 'toggle__label' }, label),
      desc ? h('span', { class: 'toggle__desc', id: `${id}-d` }, desc) : null),
    input,
    h('span', { class: 'toggle__track', 'aria-hidden': 'true' }, h('span', { class: 'toggle__thumb' })));
  Object.defineProperty(el, 'checked', { get: () => input.checked });
  el.setChecked = (v) => { input.checked = !!v; };
  el.input = input;
  return el;
}

/**
 * Numeric stepper with -/+ buttons and an editable value.
 * Returns the element with .value, .setValue(v), .setBounds(min, max).
 */
export function stepper({ value, min = 0, max = 100, step = 1, onChange, format = String, ariaLabel = 'Value', bigStep }) {
  let v = value;
  let lo = min;
  let hi = max;
  const input = h('input', { class: 'stepper__input', inputmode: 'numeric', 'aria-label': ariaLabel, autocomplete: 'off', enterkeyhint: 'done' });
  const dec = h('button', { type: 'button', class: 'stepper__btn', 'aria-label': `Decrease ${ariaLabel}`, html: iconSvg('minus') });
  const inc = h('button', { type: 'button', class: 'stepper__btn', 'aria-label': `Increase ${ariaLabel}`, html: iconSvg('plus') });
  const el = h('div', { class: 'stepper' }, dec, input, inc);

  const render = () => {
    input.value = format(v);
    dec.disabled = v <= lo;
    inc.disabled = v >= hi;
  };
  const set = (nv, fire) => {
    const clamped = Math.min(hi, Math.max(lo, Math.round(nv)));
    const changed = clamped !== v;
    v = clamped;
    render();
    if (fire && changed) onChange?.(v);
  };
  const delta = (d) => {
    const s = (bigStep && Math.abs(v) >= bigStep.from) ? bigStep.step : step;
    set(d > 0 ? Math.floor(v / s) * s + s : Math.ceil(v / s) * s - s, true);
  };
  dec.addEventListener('click', () => delta(-1));
  inc.addEventListener('click', () => delta(1));
  input.addEventListener('change', () => {
    const n = Number(String(input.value).replace(/[^\d.-]/g, ''));
    if (Number.isFinite(n)) set(n, true); else render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); delta(1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); delta(-1); }
    else if (e.key === 'Enter') input.blur();
  });
  input.addEventListener('focus', () => input.select());
  render();
  Object.defineProperty(el, 'value', { get: () => v });
  el.setValue = (nv) => set(nv, false);
  el.setBounds = (nmin, nmax) => { lo = nmin; hi = nmax; set(v, true); };
  return el;
}

/** Labelled form row: <div class="field"><label>Label <small>hint</small></label>control</div> */
export function field(label, control, { hint, id, cls = '' } = {}) {
  const lab = h('div', { class: 'field__label', id: id || null }, label, hint ? h('span', { class: 'field__hint' }, hint) : null);
  return h('div', { class: `field ${cls}` }, lab, control);
}

/** Section card with a title. */
export function section(title, ...children) {
  return h('section', { class: 'card-sec' }, title ? h('h3', { class: 'card-sec__title' }, title) : null, ...children);
}
