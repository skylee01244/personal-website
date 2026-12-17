// Inline SVG icons (24x24, stroke = currentColor). Constant markup only: safe for innerHTML.

const P = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4"/><path d="M12 7.5V12l3 2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.01"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  share: '<path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  skip: '<path d="M5 6l8 6-8 6z" fill="currentColor"/><path d="M12 6l7 6-7 6" fill="none"/><path d="M20 5v14"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.8"/><path d="M17.5 14.6c2.3.3 3.8 2 4.2 4.9"/>',
  join: '<path d="M10 17l5-5-5-5"/><path d="M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4"/><circle cx="12" cy="3.5" r="1"/><path d="M9 13v1.5M15 13v1.5"/><path d="M9.5 17.5h5"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0V4z"/><path d="M16 5h3v2a3 3 0 0 1-3 3M8 5H5v2a3 3 0 0 0 3 3"/><path d="M12 13v4"/><path d="M8 21h8"/><path d="M9.5 17h5l.5 4h-6z"/>',
  exit: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M9 16l-4-4 4-4"/><path d="M5 12h11"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  coffee: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3v3M12 3v3"/>',
  coach: '<path d="M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z"/><path d="M9.5 19h5M10.5 21.5h3"/>',
  stack: '<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6"/><path d="M5 10v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-4"/><path d="M5 14v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-4"/>',
  spade: '<path d="M12 3c3 3.6 7 6.2 7 10a3.6 3.6 0 0 1-6.2 2.5L13.5 21h-3l.7-5.5A3.6 3.6 0 0 1 5 13c0-3.8 4-6.4 7-10z" fill="currentColor" stroke="none"/>',
  sound: '<path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  kick: '<circle cx="12" cy="12" r="9"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
};

/** SVG markup string for an icon name. */
export function iconSvg(name, { size = 24, cls = '' } = {}) {
  const body = P[name] || P.info;
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** A <span> wrapping the icon, for use as a child in h(). */
export function icon(name, opts) {
  const span = document.createElement('span');
  span.className = 'ico-wrap';
  span.innerHTML = iconSvg(name, opts);
  return span;
}

/** The brand chip (gold rim, felt centre, spade). The same art as icons/icon.svg; the home screen used it until 0017. */
export function brandChipSvg(size = 72) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="bc-felt" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#2a9a5f"/><stop offset="1" stop-color="#0f4a2c"/></radialGradient>
    <linearGradient id="bc-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6dc98"/><stop offset=".55" stop-color="#d4a84a"/><stop offset="1" stop-color="#9c7529"/></linearGradient>
  </defs>
  <circle cx="50" cy="50" r="48" fill="url(#bc-gold)"/>
  <g fill="#0f3a24">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<rect x="45" y="3" width="10" height="13" rx="2" transform="rotate(${a} 50 50)"/>`).join('')}</g>
  <circle cx="50" cy="50" r="33" fill="url(#bc-felt)" stroke="#f1d48a" stroke-width="2"/>
  <path d="M50 30c5.6 6.8 13 11.6 13 18.6a6.7 6.7 0 0 1-11.4 4.7L53 63h-6l1.4-9.7A6.7 6.7 0 0 1 37 48.6C37 41.6 44.4 36.8 50 30z" fill="#f4d88f"/>
</svg>`;
}

// ------------------------------------------------------------------ home screen hero art (change 0017)
// A fanned A♠ K♥ behind two chip stacks, drawn as an SVG string in the in-game style: the card face, index layout,
// suit curves and colours of js/render/cards.js, and the oblique discs (side band with edge spots, dashed rim,
// inlay, highlight, outline) and denomination colours of js/render/chips.js. The canvas renderer is NOT imported
// (the lobby stays a plain DOM module), so the few numbers below are copied from those two files.

const n2 = (v) => String(Math.round(v * 100) / 100);

/**
 * SVG path data for a suit pip of height s centred at (x, y): the same curves as js/render/cards.js suitPath().
 * suit: 's' | 'h' | 'd' | 'c'.
 */
export function suitPathD(suit, x, y, s) {
  const P = (dx, dy) => `${n2(x + dx * s)} ${n2(y + dy * s)}`;
  if (suit === 'h') {
    return `M${P(0, 0.46)}C${P(-0.2, 0.28)} ${P(-0.56, 0.02)} ${P(-0.5, -0.22)}C${P(-0.44, -0.5)} ${P(-0.08, -0.52)} ${P(0, -0.24)}`
      + `C${P(0.08, -0.52)} ${P(0.44, -0.5)} ${P(0.5, -0.22)}C${P(0.56, 0.02)} ${P(0.2, 0.28)} ${P(0, 0.46)}Z`;
  }
  if (suit === 'd') {
    return `M${P(0, -0.5)}Q${P(0.14, -0.16)} ${P(0.4, 0)}Q${P(0.14, 0.16)} ${P(0, 0.5)}Q${P(-0.14, 0.16)} ${P(-0.4, 0)}Q${P(-0.14, -0.16)} ${P(0, -0.5)}Z`;
  }
  if (suit === 's') {
    return `M${P(0, -0.5)}C${P(0.2, -0.28)} ${P(0.56, -0.06)} ${P(0.5, 0.16)}C${P(0.44, 0.4)} ${P(0.12, 0.42)} ${P(0.03, 0.2)}`
      + `Q${P(0.08, 0.42)} ${P(0.2, 0.5)}L${P(-0.2, 0.5)}Q${P(-0.08, 0.42)} ${P(-0.03, 0.2)}`
      + `C${P(-0.12, 0.42)} ${P(-0.44, 0.4)} ${P(-0.5, 0.16)}C${P(-0.56, -0.06)} ${P(-0.2, -0.28)} ${P(0, -0.5)}Z`;
  }
  // clubs: three lobes and a stem
  const r = 0.215 * s;
  const lobe = (cx, cy) => `M${n2(cx + r)} ${n2(cy)}A${n2(r)} ${n2(r)} 0 1 0 ${n2(cx - r)} ${n2(cy)}A${n2(r)} ${n2(r)} 0 1 0 ${n2(cx + r)} ${n2(cy)}Z`;
  return lobe(x, y - 0.26 * s) + lobe(x - 0.24 * s, y + 0.07 * s) + lobe(x + 0.24 * s, y + 0.07 * s)
    + `M${P(-0.1, -0.05)}L${P(0.1, -0.05)}L${P(0.1, 0.1)}L${P(-0.1, 0.1)}Z`
    + `M${P(-0.03, 0.05)}Q${P(0.02, 0.38)} ${P(0.2, 0.5)}L${P(-0.2, 0.5)}Q${P(-0.02, 0.38)} ${P(0.03, 0.05)}Z`;
}

const SUIT_INK = { s: '#16161a', c: '#16161a', h: '#d0202e', d: '#d0202e' }; // cards.js COLORS_2
// Two-colour letterpress-style indices and mirrored court illustration.
// Drawn at the lobby's 86 × 120 design size, independent of the table deck.
function cardFaceSvg(rank, suit, width) {
  const ink = SUIT_INK[suit];
  const corner = `<text x="13" y="24" text-anchor="middle" fill="${ink}" font-size="23" font-weight="700" font-family="Georgia,serif">${rank}</text>
    <path d="${suitPathD(suit,13,34,13)}" fill="${ink}"/>`;
  const king = `<g stroke="#242330" stroke-width="1" stroke-linejoin="round">
    <path fill="#ba2837" d="M24 60V13H62V60Z"/>
    <path fill="#203453" d="M24 43L35 39H56L62 42V60H24Z"/>
    <path fill="#e9b64d" d="M24 46L46 60H36L24 53ZM62 38L35 60H46L62 46Z"/>
    <path fill="#f4d68c" d="M33 26Q28 32 32 41L37 39L33 45L43 42L53 46L55 39L59 43Q60 29 52 23Z"/>
    <path fill="#fff0cf" d="M35 25L35 31L32 35L36 36Q36 44 43 45L52 33V25Z"/>
    <path fill="#262834" d="M36 38Q40 34 44 37L47 32L52 31Q54 43 46 48L40 51L42 47Q34 47 36 38Z"/>
    <path fill="none" stroke="#efc76b" d="M37 40L42 40M45 39Q50 40 49 36M46 42L44 45"/>
    <path fill="none" d="M36 30Q39 28 42 30M37 32H40M48 31L50 30"/>
    <path fill="#f4c461" d="M32 26L27 15L36 20L38 14L43 19L49 14L51 20L59 15L55 26Z"/>
    <path d="M32 23H55M29 48L36 52M54 53L60 48" stroke="#413245"/>
    <circle fill="#b61d2b" cx="44" cy="23" r="2.3"/>
    <path d="M26 31V41M29 33V38M59 31V38" stroke="#ffe4a5" />
    <path fill="#fff5d8" d="M27 58L29 55L31 58L29 60ZM55 58L57 55L59 58L57 60Z"/>
  </g>`;
  const ace = `<g transform="translate(-4 0)">
    <path d="${suitPathD(suit,43,59,46)}" fill="#13262a"/>
    <path d="${suitPathD(suit,43,59,39)}" stroke="#ecca86" stroke-width=".8" fill="none"/>
    <path d="${suitPathD(suit,43,59,23)}" stroke="#ecca86" stroke-dasharray="1 1" fill="none"/>
    <path d="M43 48L45 56L51 59L45 61L43 68L41 61L35 59L41 56Z" fill="#f6d396"/>
    <path d="M28 87H38M48 87H58M41 87L43 85L45 87L43 89Z" stroke="#ac7e3d" fill="#ac7e3d"/>
  </g>`;
  return `<g transform="scale(${width / 86})">
    <rect width="86" height="120" rx="7" fill="#fff4db" stroke="#d4bd92"/>
    <rect x="3" y="3" width="80" height="114" rx="5" fill="url(#ha-paper)" stroke="#d4bd92" stroke-width=".55"/>
    ${corner}${rank === 'K' ? king : ace}
    <g transform="rotate(180 43 60)">${corner}${rank === 'K' ? king : ''}</g></g>`;
}

// Thin brass sunburst around the deck.
function rays() {
  let lines = '';
  for (let i = 0; i < 60; i++) {
    const a = i * 6;
    if (a > 110 && a < 250) continue;
    lines += `<path transform="rotate(${a} 140 112)" d="M140 42V${i % 3 === 0 ? 7 : 18}" />`;
  }
  return `<g fill="none" stroke="#f8d48a" stroke-width=".6" opacity=".45">${lines}
    <circle cx="140" cy="112" r="98" stroke-dasharray=".6 3"/></g>
    <path fill="#f7ce80" d="M36 52l2 9 7 2-7 2-2 9-2-9-7-2 7-2zm200 26 2 10 7 2-7 2-2 9-2-9-7-2 7-2zM205 26l1 5 5 1-5 1-1 6-1-6-5-1 5-1ZM23 111l1 6 5 1-5 1-1 6-1-6-5-1 5-1z"/>`;
}

/** A darker shade of a #rrggbb colour (chips.js shade() with a negative amount). */
function darker(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = 1 - amt;
  return `rgb(${(((n >> 16) & 255) * f) | 0},${(((n >> 8) & 255) * f) | 0},${((n & 255) * f) | 0})`;
}

/** Chip colours from js/render/chips.js DENOMS. */
const CHIP = {
  red: { base: '#b02f3a', edge: '#fce5bc', inlay: '#df5642' },
  black: { base: '#142735', edge: '#f2dcac', inlay: '#325161' },
};

/** A point on an ellipse at angle t (canvas convention: y down, angles grow clockwise on screen). */
const onEllipse = (x, y, a, b, t) => `${n2(x + a * Math.cos(t))} ${n2(y + b * Math.sin(t))}`;

/** A column of n oblique discs of radius rc; the bottom disc's top face is centred at (x, y). chips.js paintDisc(). */
function chipStackSvg(d, n, x, y, rc, variant = 0) {
  const ry = rc * 0.55;
  const th = rc * 0.34;
  const side = darker(d.base, 0.32);
  // contact shadow, as in ChipArt.pile()
  let out = `<ellipse cx="${n2(x + rc * 0.12)}" cy="${n2(y + th + ry * 0.35)}" rx="${n2(rc * 1.02)}" ry="${n2(ry * 0.9)}" fill="rgba(0,0,0,.3)"/>`;
  for (let i = 0; i < n; i++) {
    const cy = y - i * th;
    // side band
    out += `<ellipse cx="${n2(x)}" cy="${n2(cy + th)}" rx="${n2(rc)}" ry="${n2(ry)}" fill="${side}"/>`
      + `<rect x="${n2(x - rc)}" y="${n2(cy)}" width="${n2(rc * 2)}" height="${n2(th)}" fill="${side}"/>`;
    // edge spots on the side band
    const phase = ((variant + i * 7) % 3) * (Math.PI / 12);
    for (let k = 0; k < 8; k++) {
      const a = phase + (k * Math.PI) / 4;
      const s = Math.sin(a);
      if (s <= 0.12) continue;
      const w = Math.max(0.6, rc * 0.28 * s);
      out += `<rect x="${n2(x + rc * Math.cos(a) - w / 2)}" y="${n2(cy + ry * s)}" width="${n2(w)}" height="${n2(th * 0.95)}" fill="${d.edge}"/>`;
    }
    // thin dark seam at the bottom of the disc
    out += `<path d="M${onEllipse(x, cy + th, rc, ry, 0.05)}A${n2(rc)} ${n2(ry)} 0 0 1 ${onEllipse(x, cy + th, rc, ry, Math.PI - 0.05)}" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="${n2(th * 0.18)}"/>`;
  }
  // the top disc's face (each lower face is hidden by the disc above it)
  const ty = y - (n - 1) * th;
  const per = Math.PI * 2 * Math.sqrt((rc * rc + ry * ry) / 2) * 0.86;
  out += `<ellipse cx="${n2(x)}" cy="${n2(ty)}" rx="${n2(rc)}" ry="${n2(ry)}" fill="${d.base}"/>`
    + `<ellipse cx="${n2(x)}" cy="${n2(ty)}" rx="${n2(rc * 0.84)}" ry="${n2(ry * 0.84)}" fill="none" stroke="${d.edge}" stroke-width="${n2(rc * 0.2)}" stroke-dasharray="${n2(per / 16)} ${n2(per / 16)}"/>`
    + `<ellipse cx="${n2(x)}" cy="${n2(ty)}" rx="${n2(rc * 0.55)}" ry="${n2(ry * 0.55)}" fill="${d.inlay}" stroke="rgba(0,0,0,.25)" stroke-width="${n2(rc * 0.05)}"/>`
    + `<path d="M${onEllipse(x, ty, rc * 0.96, ry * 0.94, Math.PI * 1.05)}A${n2(rc * 0.96)} ${n2(ry * 0.94)} 0 0 1 ${onEllipse(x, ty, rc * 0.96, ry * 0.94, Math.PI * 1.7)}" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="${n2(rc * 0.06)}"/>`
    + `<ellipse cx="${n2(x)}" cy="${n2(ty)}" rx="${n2(rc)}" ry="${n2(ry)}" fill="none" stroke="rgba(0,0,0,.55)" stroke-width="${n2(rc * 0.07)}"/>`;
  return out;
}

/**
 * The home screen's hero art: A♠ and K♥ fanned behind a red and a black chip stack, on a soft gold glow.
 * viewBox 0 0 280 200. Hooks for the entrance animation (css/styles.css, "home"): each card's inner
 * <g class="ha-card"> carries --ha-from (the counter-rotation that stands it upright), so the pair fans out;
 * each <g class="ha-chips"> settles from above. Without CSS (or with reduced motion) the art is simply static.
 */
export function heroArtSvg() {
  const W = 86;
  const H = W * 1.4;
  const base = 168; // the cards' bottom edge before they are fanned
  const px = 140, py = 214; // the fan's pivot, below the cards
  const card = (rank, suit, cx, angle) => `<g transform="rotate(${angle} ${px} ${py})">`
    + `<g class="ha-card" style="--ha-from:${-angle}deg">`
    + `<rect x="${n2(cx - W / 2 + 2)}" y="${n2(base - H + 5)}" width="${n2(W)}" height="${n2(H)}" rx="${n2(W * 0.1)}" fill="rgba(0,0,0,.4)" filter="url(#ha-soft)"/>`
    + `<g transform="translate(${n2(cx - W / 2)} ${n2(base - H)})">${cardFaceSvg(rank, suit, W)}</g></g></g>`;
  return `<svg class="hero-art" viewBox="0 0 280 200" role="img" aria-label="An ace and a king with two stacks of chips" focusable="false">`
    + '<defs>'
    + '<radialGradient id="ha-glow"><stop offset="0" stop-color="#f4d88f" stop-opacity=".2"/><stop offset=".55" stop-color="#d9b45b" stop-opacity=".06"/><stop offset="1" stop-color="#d9b45b" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="ha-floor"><stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="ha-paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".06"/></linearGradient>'
    + '<filter id="ha-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.2"/></filter>'
    + '</defs>'
    + '<ellipse cx="140" cy="96" rx="138" ry="96" fill="url(#ha-glow)"/>'
    + '<ellipse cx="140" cy="186" rx="124" ry="13" fill="url(#ha-floor)"/>'
    + rays()
    + card('A', 's', 118, -12)
    + card('K', 'h', 162, 10)
    + `<g class="ha-chips ha-chips--l">${chipStackSvg(CHIP.red, 4, 59, 170, 22, 0)}</g>`
    + `<g class="ha-chips ha-chips--r">${chipStackSvg(CHIP.black, 6, 217, 173, 22, 1)}</g>`
    + '</svg>';
}
