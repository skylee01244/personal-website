import { h, setChildren } from './dom.js';
import { segmented } from './controls.js';
import { chips, krw, krwCompact, blinds, ante, pct } from './format.js';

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
    this.showTab('event');
    this._render();
  }

  /**
   * data = { preset, levels (from levelsFor(preset)), payouts, prizePool, paidPlaces, entries, levelIndex,
   *          seatCount, format: 'mtt'|'sng', pace: { mode } }
   * Any subset can be passed again later; values merge.
   */
  setData(data = {}) {
    if (data.preset && data.preset.id !== this.data.preset?.id) this.data = {};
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
    const blocks = [];
    if (p) {
      const est = p.estimated || {};
      const sng = p.mode === 'sng';
      // Badges: null = no badge (practice formats and user choices are neither official nor estimated).
      const flag = (estimated) => (sng || p.practice ? null : !!estimated);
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
          factRow('Blind structure', est.structure ? 'Estimated ladder (BB ante)' : p.practice ? 'Practice ladder (BB ante)' : sng ? 'Shared ladder (BB ante)' : 'Official', flag(est.structure)),
          p.breakEveryLevels ? factRow('Breaks', `${p.breakMinutes} min every ${p.breakEveryLevels} levels`, flag(est.breaks)) : null,
          p.buyInKRW ? factRow('Buy-in', krw(p.buyInKRW), sng ? null : false) : null,
          p.gtdKRW ? factRow('Guarantee', krw(p.gtdKRW), false) : null,
          format ? factRow('Format', formatText) : null,
          pace?.mode ? factRow('Pace', PACE_LABEL[pace.mode] || pace.mode) : null,
          prizePool ? factRow('Prize pool', p.practice ? chips(prizePool) + ' pts' : krw(prizePool), flag(est.payouts ?? true)) : null,
          paidPlaces ? factRow('Places paid', chips(paidPlaces), flag(est.payouts ?? true)) : null,
          ...(Array.isArray(p.schedule) ? p.schedule : []).map((line) => {
            const i = String(line).indexOf(': ');
            return i > 0 ? factRow(line.slice(0, i), line.slice(i + 2), false) : factRow('Schedule', line, false);
          })),
        p.notes ? h('p', { class: 'info-note' }, p.notes) : null));
    }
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
    const p = this.data.preset;
    const practice = p?.practice;
    const prize = n => practice ? chips(n) + ' pts' : krwCompact(n);
    const rows = normalisePayouts(payouts);
    if (!rows.length) {
      setChildren(this.panes.payouts, h('p', { class: 'empty' }, 'Payouts are calculated when the tournament starts.'));
      return;
    }
    const pool = prizePool || rows.reduce((s, r) => s + r.amount * (r.to - r.from + 1), 0);
    const paid = paidPlaces || rows[rows.length - 1].to;
    const minCash = rows[rows.length - 1].amount;
    setChildren(this.panes.payouts,
      p?.gtdKRW ? h('div',{class:'payout-context'},
        h('strong',{},'Incheon · '+p.event),
        h('p',{},'Published guarantee '+krw(p.gtdKRW)+' · Buy-in '+krw(p.buyInKRW)),
        h('p',{},'Estimated prizes for this simulation. The model pays about '+pct(p.paidFraction ?? .15,0)+
          ' of entries and assumes '+pct(p.rake ?? .15,0)+' in fees. Actual payouts depend on entries and the organiser’s prize schedule.'),
        h('a',{href:'https://somuchpoker.com/events-calendar/ip/2027/infinity-poker-incheon-2027-schedule-venue-and-event-guide',target:'_blank',rel:'noopener noreferrer'},'Incheon 2027 event guide ↗')) : null,
      h('div', { class: 'pay-summary' },
        h('div', null, h('span', null, 'Prize pool'), h('b', null, prize(pool))),
        h('div', null, h('span', null, 'Paid'), h('b', null, `${chips(paid)}${entries ? ' / ' + chips(entries) : ''}`)),
        h('div', null, h('span', null, 'Min cash'), h('b', null, prize(minCash)))),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl tbl--pay' },
        h('thead', null, h('tr', null, h('th', null, 'Place'), h('th', null, 'Prize'), h('th', null, '% pool'))),
        h('tbody', null, rows.map((r) => h('tr', { class: r.from === 1 ? 'is-first' : null },
          h('td', null, placeLabel(r)), h('td', null, practice ? prize(r.amount) : krw(r.amount)), h('td', null, pool ? pct(r.amount / pool, 1) : '–')))))),
      h('p', { class: 'info-note' }, practice ? 'Points are for practice only and have no cash value.' : p?.gtdKRW ? 'Each row shows the prize per player in that finish range.' : 'Simulated tournament payouts.'));
  }
}
