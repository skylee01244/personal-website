// Tournament info panel: the countdown to the real event's Day 1A, the real event's facts
// (docs/TOURNAMENT-FORMAT.md), this game's settings, the blind structure (current level highlighted) and the
// payout table. Since change 0017 the countdown lives here (it used to be on the home screen).
import { h, setChildren } from './dom.js';
import { segmented } from './controls.js';
import { iconSvg } from './icons.js';
import { chips, krw, krwCompact, blinds, ante, pct, countdownParts } from './format.js';

/** Facts about the target event (official unless listed under `estimates`). Source: docs/TOURNAMENT-FORMAT.md. */
export const EVENT_FACTS = Object.freeze({
  festival: 'Infinity Poker Incheon 2027',
  event: 'Somuchpoker Championship (Event #2)',
  venue: 'Paradise City, Incheon, South Korea',
  dates: '5–6 March 2027',
  buyInKRW: 600000,
  gtdKRW: 50000000,
  startingStack: 30000,
  schedule: [
    ['Day 1A', 'Thu 5 Mar, 12:00'],
    ['Day 1B', 'Thu 5 Mar, 16:00'],
    ['Day 1C (Turbo)', 'Thu 5 Mar, 20:30'],
    ['Final Day', 'Fri 6 Mar, 11:00'],
  ],
  estimates: [
    ['Players per table', '9-handed (6/8/9/10 selectable)'],
    ['Level length', '20 min Day 1A/1B · 15 min 1C Turbo · 25 min Final Day'],
    ['Blind ladder', 'Standard live ladder with a big-blind ante'],
    ['Breaks', '15 minutes after every 4 levels'],
    ['Payouts', 'About 15% paid; pool = max(GTD, entries × buy-in × 85%)'],
    ['Late reg / re-entry', 'Not simulated — field size stands in for total entries'],
  ],
  source: 'somuchpoker.com festival guide (updated 4 Dec 2026). No official structure sheet published yet.',
});

/** Kick-off of Day 1A, 5 Mar 2027 12:00 KST (UTC+9). */
export const EVENT_START_MS = Date.UTC(2027, 2, 5, 3, 0, 0);
/** How often the open panel refreshes the countdown (it shows whole minutes). */
const COUNTDOWN_TICK_MS = 20000;

/**
 * Normalise a payouts list into rows { from, to, amount }, merging consecutive places with equal prizes.
 * Accepts numbers (index = place - 1) or objects { place | from/to | places:[a,b], amount | prize | payout }.
 */
export function normalisePayouts(list) {
  if (!Array.isArray(list)) return [];
  const rows = [];
  list.forEach((x, i) => {
    if (typeof x === 'number') rows.push({ from: i + 1, to: i + 1, amount: x });
    else if (x && typeof x === 'object') {
      const from = x.from ?? x.place ?? (Array.isArray(x.places) ? x.places[0] : undefined) ?? i + 1;
      const to = x.to ?? (Array.isArray(x.places) ? x.places[1] : undefined) ?? from;
      const amount = x.amount ?? x.prize ?? x.payout ?? x.krw ?? 0;
      rows.push({ from, to, amount });
    }
  });
  rows.sort((a, b) => a.from - b.from);
  const merged = [];
  for (const r of rows) {
    const last = merged[merged.length - 1];
    if (last && last.amount === r.amount && last.to + 1 === r.from) last.to = r.to;
    else merged.push({ ...r });
  }
  return merged;
}

function placeLabel(r) {
  return r.from === r.to ? String(r.from) : `${r.from}–${r.to}`;
}

function badge(estimated) {
  return h('span', { class: `badge ${estimated ? 'badge--est' : 'badge--off'}` }, estimated ? 'Est.' : 'Official');
}

function factRow(k, v, est) {
  return h('div', { class: 'fact' }, h('span', { class: 'fact__k' }, k), h('span', { class: 'fact__v' }, v, est != null ? badge(est) : null));
}

const PACE_LABEL = { live: 'Live-equivalent (~30 hands/hour)', fast: 'Fast (5 hands per level)', clock: 'Real clock', hands: 'Fixed hands per level' };

export class InfoPanel {
  constructor() {
    this.data = {};
    this.tab = 'event';
    this.tabs = segmented({
      name: 'Info section', cls: 'seg--tabs',
      options: [{ value: 'event', label: 'Event' }, { value: 'blinds', label: 'Blinds' }, { value: 'payouts', label: 'Payouts' }],
      value: 'event', onChange: (v) => this.showTab(v),
    });
    this.panes = { event: h('div', { class: 'info-pane' }), blinds: h('div', { class: 'info-pane' }), payouts: h('div', { class: 'info-pane' }) };
    this.el = h('div', { class: 'info' }, this.tabs, this.panes.event, this.panes.blinds, this.panes.payouts);
    this._cdTimer = null;
    this.cd = this._buildCountdown();
    this.showTab('event');
    this._render();
  }

  /**
   * The Day 1A countdown card (moved here from the home screen in change 0017). It sits at the top of the Event
   * tab. showTab() refreshes it (the facade calls showTab whenever the panel opens) and starts a ticker that
   * stops by itself once the panel is closed again (its sheet is aria-hidden), so nothing runs in the background.
   */
  _buildCountdown() {
    const f = EVENT_FACTS;
    const d = h('b'), hrs = h('b'), m = h('b');
    const unit = (b, label) => h('span', { class: 'countdown__unit' }, b, h('small', null, label));
    const units = h('div', { class: 'countdown__units', role: 'timer', 'aria-live': 'off' }, unit(d, 'days'), unit(hrs, 'hours'), unit(m, 'min'));
    const done = h('p', { class: 'countdown__done', hidden: true }, 'Shuffle up and deal: the event is under way.');
    const [day, when] = f.schedule[0];
    const el = h('section', { class: 'info-card info-card--countdown countdown' },
      h('h3', { class: 'info-card__title' }, 'Next live event'),
      h('p', { class: 'countdown__event' }, `${f.event.replace(/ \(Event #\d+\)$/, '')} · ${day}`),
      units, done,
      h('p', { class: 'countdown__where' },
        h('span', { html: iconSvg('calendar', { size: 15 }) }), ` ${when.replace(/^(\w{3} \d+ \w{3}),/, `$1 ${new Date(EVENT_START_MS).getUTCFullYear()},`)}`,
        h('span', { class: 'dot', 'aria-hidden': 'true' }, '·'),
        h('span', { html: iconSvg('pin', { size: 15 }) }), ` ${f.venue.split(',')[0]}`));
    return { el, d, hrs, m, units, done, day };
  }

  _tickCountdown(now = Date.now()) {
    const c = this.cd;
    const p = countdownParts(EVENT_START_MS, now);
    c.units.hidden = p.done;
    c.done.hidden = !p.done;
    c.d.textContent = String(p.days);
    c.hrs.textContent = String(p.hours).padStart(2, '0');
    c.m.textContent = String(p.minutes).padStart(2, '0');
    c.units.setAttribute('aria-label', `${p.days} days, ${p.hours} hours and ${p.minutes} minutes until ${c.day}`);
    if (this._cdTimer && (p.done || !this.el.isConnected || this.el.closest('[aria-hidden="true"]'))) {
      clearInterval(this._cdTimer);
      this._cdTimer = null;
    }
  }

  _startCountdown() {
    this._tickCountdown();
    // Not while the panel is still being built (the facade calls showTab just before it opens the sheet).
    if (this._cdTimer || this.cd.units.hidden || !this.el.isConnected) return;
    this._cdTimer = setInterval(() => this._tickCountdown(), COUNTDOWN_TICK_MS);
  }

  /**
   * data = { preset, levels (from levelsFor(preset)), payouts, prizePool, paidPlaces, entries, levelIndex,
   *          seatCount, format: 'mtt'|'sng', pace: { mode } }
   * Any subset can be passed again later; values merge.
   */
  setData(data = {}) {
    Object.assign(this.data, data);
    this._render();
  }

  /** Highlight the current level (1-based Level.index). */
  setLevel(levelIndex) {
    this.data.levelIndex = levelIndex;
    this._renderBlinds();
  }

  showTab(name) {
    this.tab = name;
    this.tabs.setValue(name);
    for (const [k, el] of Object.entries(this.panes)) el.hidden = k !== name;
    if (name === 'event') this._startCountdown();
    const scroller = this.el.closest('.sheet__body');
    if (scroller) scroller.scrollTop = 0;
    if (name === 'blinds') requestAnimationFrame(() => this.panes.blinds.querySelector('.is-current')?.scrollIntoView({ block: 'center' }));
  }

  _render() {
    this._renderEvent();
    this._renderBlinds();
    this._renderPayouts();
  }

  _renderEvent() {
    const { preset: p, seatCount, entries, format, pace, prizePool, paidPlaces } = this.data;
    const blocks = [this.cd.el];
    if (p) {
      const est = p.estimated || {};
      const sng = p.mode === 'sng';
      // Badges: null = no badge (practice formats and user choices are neither official nor estimated).
      const flag = (estimated) => (sng ? null : !!estimated);
      const field = entries || p.defaultFieldSize || 0;
      const formatText = format === 'sng' ? 'Single-table sit & go'
        : p.survivorRate ? `MTT simulation · ${chips(field)} left of ≈ ${chips(Math.round(field / p.survivorRate))} entries`
          : `MTT simulation · ${chips(field)} entries`;
      blocks.push(h('section', { class: 'info-card' },
        h('h3', { class: 'info-card__title' }, 'This game'),
        h('p', { class: 'info-card__lead' }, h('b', null, p.name), h('br'), [p.event, p.flight].filter(Boolean).join(' · ')),
        h('div', { class: 'facts' },
          factRow(p.survivorRate ? 'Average starting bag' : 'Starting stack', chips(p.startingStack), flag(est.startingStack)),
          p.startLevel > 1 ? factRow('Starts at', `Level ${p.startLevel}`, flag(est.startLevel)) : null,
          p.levelMinutes ? factRow('Level length', `${p.levelMinutes} min`, flag(est.levelMinutes)) : null,
          factRow('Players per table', `${seatCount || p.seatsPerTable || 9}-handed`, seatCount && seatCount !== p.seatsPerTable ? null : flag(est.seats)),
          factRow('Blind structure', est.structure ? 'Estimated ladder (BB ante)' : sng ? 'Shared ladder (BB ante)' : 'Official', flag(est.structure)),
          p.breakEveryLevels ? factRow('Breaks', `${p.breakMinutes} min every ${p.breakEveryLevels} levels`, flag(est.breaks)) : null,
          p.buyInKRW ? factRow('Buy-in', krw(p.buyInKRW), sng ? null : false) : null,
          p.gtdKRW ? factRow('Guarantee', krw(p.gtdKRW), false) : null,
          format ? factRow('Format', formatText) : null,
          pace?.mode ? factRow('Pace', PACE_LABEL[pace.mode] || pace.mode) : null,
          prizePool ? factRow('Prize pool', krw(prizePool), flag(est.payouts ?? true)) : null,
          paidPlaces ? factRow('Places paid', chips(paidPlaces), flag(est.payouts ?? true)) : null,
          ...(Array.isArray(p.schedule) ? p.schedule : []).map((line) => {
            const i = String(line).indexOf(': ');
            return i > 0 ? factRow(line.slice(0, i), line.slice(i + 2), false) : factRow('Schedule', line, false);
          })),
        p.notes ? h('p', { class: 'info-note' }, p.notes) : null));
    }
    const f = EVENT_FACTS;
    blocks.push(h('section', { class: 'info-card info-card--event' },
      h('h3', { class: 'info-card__title' }, 'The real event'),
      h('p', { class: 'info-card__lead' }, h('b', null, f.event), h('br'), `${f.festival} · ${f.venue}`),
      h('div', { class: 'facts' },
        factRow('Dates', f.dates, false),
        factRow('Buy-in', krw(f.buyInKRW), false),
        factRow('Guarantee', krw(f.gtdKRW), false),
        factRow('Starting stack', chips(f.startingStack), false),
        ...f.schedule.map(([k, v]) => factRow(k, v, false)))));
    blocks.push(h('section', { class: 'info-card' },
      h('h3', { class: 'info-card__title' }, 'Not yet published — app assumptions'),
      h('div', { class: 'facts' }, ...f.estimates.map(([k, v]) => factRow(k, v, true))),
      h('p', { class: 'info-note' }, f.source)));
    setChildren(this.panes.event, ...blocks);
  }

  _renderBlinds() {
    const { levels, levelIndex, preset } = this.data;
    if (!Array.isArray(levels) || !levels.length) {
      setChildren(this.panes.blinds, h('p', { class: 'empty' }, 'The blind structure appears when a tournament is selected.'));
      return;
    }
    const rows = levels.map((l) => {
      if (l.isBreak) {
        return h('tr', { class: 'is-break' }, h('td', { colspan: '4' },
          `Break · ${l.minutes} min${l.colorUp ? ` · colour-up T${chips(l.colorUp)}` : ''}`));
      }
      const cur = l.index === levelIndex;
      return h('tr', { class: cur ? 'is-current' : (levelIndex && l.index < levelIndex ? 'is-past' : null), 'aria-current': cur ? 'true' : null },
        h('td', null, String(l.index)), h('td', null, blinds(l)), h('td', null, l.ante ? ante(l) : '–'), h('td', null, l.minutes ? String(l.minutes) : '–'));
    });
    const est = preset?.estimated?.structure;
    setChildren(this.panes.blinds,
      est ? h('p', { class: 'info-note info-note--warn' }, 'Estimated ladder: the official structure sheet has not been published.') : null,
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, h('th', null, 'Lvl'), h('th', null, 'Blinds'), h('th', null, 'BB ante'), h('th', null, 'Min'))),
        h('tbody', null, rows))));
    if (this.tab === 'blinds' && this.panes.blinds.isConnected) {
      requestAnimationFrame(() => this.panes.blinds.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' }));
    }
  }

  _renderPayouts() {
    const { payouts, prizePool, paidPlaces, entries } = this.data;
    const rows = normalisePayouts(payouts);
    if (!rows.length) {
      setChildren(this.panes.payouts, h('p', { class: 'empty' }, 'Payouts are calculated when the tournament starts.'));
      return;
    }
    const pool = prizePool || rows.reduce((s, r) => s + r.amount * (r.to - r.from + 1), 0);
    const paid = paidPlaces || rows[rows.length - 1].to;
    const minCash = rows[rows.length - 1].amount;
    setChildren(this.panes.payouts,
      h('div', { class: 'pay-summary' },
        h('div', null, h('span', null, 'Prize pool'), h('b', null, krwCompact(pool))),
        h('div', null, h('span', null, 'Paid'), h('b', null, `${chips(paid)}${entries ? ' / ' + chips(entries) : ''}`)),
        h('div', null, h('span', null, 'Min cash'), h('b', null, krwCompact(minCash)))),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl tbl--pay' },
        h('thead', null, h('tr', null, h('th', null, 'Place'), h('th', null, 'Prize'), h('th', null, '% pool'))),
        h('tbody', null, rows.map((r) => h('tr', { class: r.from === 1 ? 'is-first' : null },
          h('td', null, placeLabel(r)), h('td', null, krw(r.amount)), h('td', null, pool ? pct(r.amount / pool, 1) : '–')))))),
      h('p', { class: 'info-note' }, 'Estimated payout curve (the official table is published on the day).'));
  }
}
