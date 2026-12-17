import { h } from './dom.js';
import { iconSvg } from './icons.js';
import { field, segmented } from './controls.js';
import { paintAvatar } from '../render/portrait.js';
import { TONES, HAIRSTYLES, HAIR_COLORS } from '../config/avatar.js';

const pencil = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m4 16 12-12 4 4-12 12-5 1zM13 7l4 4"/></svg>';

function portrait(settings) {
  const canvas = h('canvas', { class: 'portrait', width: 128, height: 128, 'aria-hidden': 'true' });
  const update = () => paintAvatar(canvas, settings.value('avatar'));
  update();
  settings.onChange((_, keys) => { if (keys.includes('avatar')) update(); });
  return canvas;
}

// In setup the name stays editable inline. A single native modal manages focus,
// Escape and the avatar controls for every lobby route.
export function profileButton(settings, name = null) {
  const label = h('span', { class: 'profile__label' });
  function sync() {
    label.textContent = settings.value('playerName') || 'Your profile';
  }
  settings.onChange((_, keys) => { if (keys.includes('playerName')) sync(); });
  sync();
  return h('button', { type: 'button', class: 'profile', 'aria-label': 'Edit profile', onclick: () => openProfile(settings, name) },
    portrait(settings), name ? null : label, h('span', { class: 'profile__edit', html: pencil }));
}

export function identity(settings, input) {
  return h('div', { class: 'identity' }, profileButton(settings, input), input);
}

function openProfile(settings, input) {
  const a = { ...settings.value('avatar') };
  const preview = h('canvas', { width: 128, height: 128, class: 'portrait', 'aria-hidden': 'true' });
  const redraw = () => paintAvatar(preview, a);
  redraw();
  const nickname = h('input', { class: 'input', id: 'profile-name', maxlength: 16, autocomplete: 'nickname',
    placeholder: 'Player', value: input?.value ?? settings.value('playerName') });
  const face = segmented({ name: 'Appearance', value: a.face,
    options: ['Neutral', 'Male', 'Female'].map(label => ({ label, value: label.toLowerCase() })),
    onChange: v => { a.face = v; redraw(); },
  });
  function swatches(key, title, palette, names) {
    const buttons = palette.map((color, i) => h('button', {
      type: 'button', class: 'swatch', title: names[i], 'aria-label': names[i],
      'aria-pressed': String(i === a[key]), style: { backgroundColor: color },
      onclick: () => {
        a[key] = i;
        buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
        redraw();
      },
    }));
    return field(title, h('div', { class: 'swatches', role: 'group', 'aria-label': title }, buttons));
  }
  const cut = h('select', { class: 'input', 'aria-label': 'Hairstyle', onchange: () => { a.cut = Number(cut.value); redraw(); } },
    HAIRSTYLES.map((text, i) => h('option', { value: i, selected: i === a.cut }, text)));
  const dialog = h('dialog', { class: 'profile-modal', 'aria-label': 'Your profile' },
    h('form', { onsubmit: e => {
      e.preventDefault();
      const playerName = nickname.value.trim();
      settings.set({ playerName, avatar: a });
      if (input) { input.value = playerName; input.dispatchEvent(new Event('input')); }
      dialog.close();
    } },
    h('header', null, h('h2', null, 'Your profile'), h('button', { type: 'button', class: 'icon-btn',
      'aria-label': 'Close', html: iconSvg('close'), onclick: () => dialog.close() })),
    h('div', { class: 'identity' }, preview, field(h('label', { for: nickname.id }, 'Display name'), nickname)),
    field('Appearance', face), field('Hairstyle', cut),
    swatches('color', 'Hair colour', HAIR_COLORS, ['Black', 'Brown', 'Auburn', 'Blond', 'Silver', 'Plum']),
    swatches('tone', 'Skin tone', TONES, TONES.map((_, i) => 'Tone ' + (i + 1))),
    h('button', { type: 'submit', class: 'btn btn--gold btn--block btn--lg' }, 'Save profile')));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
