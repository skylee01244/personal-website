// Tournament HUD: level, blinds/ante, next level and when, players left / entries, average stack,
// hero stack in chips + BB + M, and ITM / bubble / final-table badges.
// Phone: two compact lines + tool buttons; tap to open the full "Tournament status" panel.
// Desktop: one row of labelled stat cells. Landscape phone: stacked lines in the right column.
import { h, Emitter, setChildren } from './dom.js';
import { iconSvg } from './icons.js';
import { chips, compact, bb as bbLabel, mRatio, mLabel, blinds, ante, mmss, plural, ordinal, krw } from './format.js';

function cell(name, label) {
  const k = h('span', { class: 'hud__k' }, label);
  const v = h('span', { class: 'hud__v' });
  const el = h('span', { class: `hud__cell hud__${name}` }, k, v);
  return { el, k, v };
}

export class Hud extends Emitter {
  constructor() {
    super();
    this.opts = { anteType: 'bb', showM: true };
    this.data = { summary: null, level: null, nextLevel: null, hero: null, progress: null };
    this._endsAt = null;
    this._timer = null;

    this.c = {
      lvl: cell('lvl', 'Level'),
      blinds: cell('blinds', 'Blinds · Ante'),
      next: cell('next', 'Next level'),
      field: cell('field', 'Players'),
      avg: cell('avg', 'Average'),
      paid: cell('paid', 'Paid'),
      hero: cell('hero', 'Your stack'),
    };
    this.badge = h('span', { class: 'hud__badge badge', hidden: true });
    // Two sibling controls. The transparent status button fills the stats area
    // except at Paid, which opens the prize ladder in one tap.
    this.statusButton = h('button', {
      type:'button', class:'hud__status', 'aria-haspopup':'dialog', 'aria-controls':'panel-status',
      onclick: () => this.emit('expand'),
    });
    const paid = this.c.paid;
    paid.el = h('button', {
      type:'button', class:'hud__cell hud__paid', 'aria-haspopup':'dialog', 'aria-controls':'panel-info',
      title:'Show payouts', 'aria-label':'Show payouts', onclick:()=>this.emit('payouts'),
    }, paid.k, paid.v, h('span',{class:'hud__pay-icon',html:iconSvg('info',{size:14})}));
    this.main = h('div', { class:'hud__main' }, this.statusButton,
    h('span', { class: 'hud__row hud__row--a' }, this.c.lvl.el, this.c.blinds.el, this.c.next.el),
    h('span', { class: 'hud__row hud__row--b' }, this.badge, this.c.field.el, this.c.avg.el, this.c.paid.el, this.c.hero.el));

    const tool = (panel, ico, label, cls = '') => h('button', {
      type: 'button', class: `icon-btn hud__tool ${cls}`, 'aria-label': label, title: label,
      dataset: { panel }, html: iconSvg(ico), onclick: () => this.emit('tool', panel),
    });
    this.tools = h('div', { class: 'hud__tools' },
      tool('history', 'history', 'Hand history', 'hud__tool--history'),
      tool('info', 'info', 'Tournament info', 'hud__tool--wide'),
      tool('settings', 'settings', 'Settings', 'hud__tool--wide'),
      tool('menu', 'menu', 'Menu'));
    this.el = h('header', { class: 'hud', 'data-badge': '' }, this.main, this.tools);
    this.details = h('div', { class: 'status' });
    this._renderEmpty();
  }

  /** Options: { anteType: 'bb'|'all'|'none', showM: boolean }. */
  setOptions(opts) {
    Object.assign(this.opts, opts);
    this._render();
  }

  /**
   * Update everything. Only `summary` is required when it comes from TournamentDirector.summary(), which already
   * carries level, nextLevel, heroStack, heroRank and handsUntilNextLevel; the other arguments override it.
   * summary  = { playersLeft, totalEntries, avgStack, paidPlaces, prizePool, isBubble, isITM?, isFinalTable, heroRank?,
   *              level?, nextLevel?, heroStack?, handsUntilNextLevel? }
   * level    = { index, sb, bb, ante, minutes }                (default summary.level)
   * nextLevel= Level | { isBreak:true, minutes } | null         (default summary.nextLevel)
   * hero     = { stack, m?, tablePlayers?, busted? }            (default { stack: summary.heroStack })
   * progress = { handsToNext?, msToNext?, nextIsBreak? }        (default { handsToNext: summary.handsUntilNextLevel })
   */
  update(summary, level, nextLevel, hero, progress) {
    const s = summary || null;
    const lvl = level !== undefined ? level : (s?.level ?? null);
    const next = nextLevel !== undefined ? nextLevel : (s?.nextLevel ?? null);
    let me = hero;
    if (me === undefined) {
      if (s && Number.isFinite(s.heroStack)) me = { stack: s.heroStack };
      else if (s && s.heroPlace) me = { busted: true };
      else me = null;
    }
    Object.assign(this.data, { summary: s, level: lvl || null, nextLevel: next || null, hero: me || null });
    let prog = progress;
    if (prog === undefined && s && Number.isFinite(s.handsUntilNextLevel)) prog = { handsToNext: s.handsUntilNextLevel };
    if (prog !== undefined) this._setProgress(prog);
    this._render();
  }

  /** The preset's levelsFor() list, used to tell whether a break comes before the next level. */
  setLevels(levels) {
    this._levels = Array.isArray(levels) ? levels : null;
    this._render();
  }

  /** Update only the "time/hands to next level" part (e.g. every hand, or with a clock pace). */
  setProgress(progress) {
    this._setProgress(progress);
    this._render();
  }

  /** Update only the hero's stack (e.g. after each pot). */
  setHero(hero) {
    this.data.hero = hero;
    this._render();
  }

  _setProgress(progress) {
    this.data.progress = progress || null;
    clearInterval(this._timer);
    this._timer = null;
    this._endsAt = null;
    if (progress && Number.isFinite(progress.msToNext)) {
      this._endsAt = Date.now() + progress.msToNext;
      this._timer = setInterval(() => this._renderNext(), 1000);
    }
  }

  /** short: "4 hands" / "last hand" / "12:34"; long: "in 4 hands" / "after this hand" / "in 12:34". */
  _progressText(short) {
    const p = this.data.progress;
    if (!p) return '';
    if (this._endsAt != null) return (short ? '' : 'in ') + mmss(this._endsAt - Date.now());
    if (Number.isFinite(p.handsToNext)) {
      if (p.handsToNext <= 0) return short ? 'last hand' : 'after this hand';
      return short ? plural(p.handsToNext, 'hand') : `in ${plural(p.handsToNext, 'hand')}`;
    }
    return '';
  }

  _nextIsBreak() {
    if (this.data.progress?.nextIsBreak || this.data.nextLevel?.isBreak) return true;
    const idx = this.data.level?.index;
    return !!(this._levels && idx != null && this._levels.some((l) => l.isBreak && l.afterLevel === idx));
  }

  _isItm(s) {
    return !!s && (s.isITM ?? (s.paidPlaces > 0 && s.playersLeft <= s.paidPlaces));
  }

  _renderNext() {
    const n = this.data.nextLevel;
    const sw = this._progressText(true);
    const lw = this._progressText(false);
    const { v } = this.c.next;
    const ph = h('span', { class: 'ph' });
    const dt = h('span', { class: 'dt' });
    if (this._nextIsBreak()) {
      ph.append(h('span', { class: 'hud__nextlbl' }, 'Break'), sw ? h('span', { class: 'hud__when' }, ` · ${sw}`) : '');
      dt.append('Break', lw ? h('span', { class: 'hud__when' }, ` · ${lw}`) : '');
    } else if (n) {
      ph.append(h('span', { class: 'hud__nextlbl', 'aria-hidden': 'true' }, '↑ '), blinds(n, { short: n.bb >= 1000 }),
        sw ? h('span', { class: 'hud__when' }, ` · ${sw}`) : '');
      dt.append(blinds(n), n.ante ? h('span', { class: 'hud__ante' }, ` (${ante(n)})`) : '', lw ? h('span', { class: 'hud__when' }, ` · ${lw}`) : '');
    } else {
      ph.append(sw || '—');
      dt.append(lw || '—');
    }
    setChildren(v, ph, dt);
    if (this.details.isConnected && this._endsAt != null) this._renderDetails();
  }

  _renderEmpty() {
    for (const c of Object.values(this.c)) c.v.textContent = '—';
    this.statusButton.setAttribute('aria-label', 'Tournament status');
  }

  _render() {
    const { summary: s, level: l, hero } = this.data;
    if (!l && !s) { this._renderEmpty(); this._renderDetails(); return; }

    // Level & blinds. The big-blind ante is shown everywhere, like the live clock: "100/200 (200)" (QA-06).
    // Phones use the compact form from a 1,000 big blind ("1.5K/3K (3K)") so the row still fits at 360 px.
    if (l) {
      setChildren(this.c.lvl.v, h('span', { class: 'hud__lvltag' }, 'Lv'), String(l.index ?? '–'));
      const short = l.bb >= 1000;
      setChildren(this.c.blinds.v,
        h('span', { class: 'ph' }, h('b', null, blinds(l, { short })),
          l.ante ? h('span', { class: 'hud__ante' }, ` (${ante(l, { short })})`) : null),
        h('span', { class: 'dt' }, h('b', null, blinds(l)),
          l.ante ? h('span', { class: 'hud__ante' }, ` (${ante(l)})`) : null));
    }
    this._renderNext();

    // Field
    if (s) {
      setChildren(this.c.field.v, h('b', null, chips(s.playersLeft)), h('span', { class: 'hud__dim' }, '/' + chips(s.totalEntries)));
      setChildren(this.c.avg.v, h('span', { class: 'hud__avglbl' }, 'avg '), compact(s.avgStack),
        l ? h('span', { class: 'hud__avgbb' }, ` · ${bbLabel(s.avgStack, l.bb)}`) : null);
      // phones: "23 paid" next to the field (QA-06); wide: a labelled "Paid · 23 places" cell
      this.c.paid.el.setAttribute('aria-label', 'Show payouts · '+chips(s.paidPlaces || 0)+' paid');
      setChildren(this.c.paid.v, s.paidPlaces
        ? [h('span', { class: 'ph' }, `${chips(s.paidPlaces)} paid`), h('span', { class: 'dt' }, plural(s.paidPlaces, 'place'))]
        : '—');
    }

    // Hero. While the hero is all-in their chips are in the pot: "All-in · 66,000 in pot", not a red
    // "0 · 0 BB · M 0" that looks like a bust (QA-18).
    if (hero && hero.allIn) {
      setChildren(this.c.hero.v, h('b', { class: 'hud__stack hud__allin' }, 'All-in'),
        Number.isFinite(hero.inPot) && hero.inPot > 0 ? h('span', { class: 'hud__bb' }, ` · ${chips(hero.inPot)} in pot`) : null);
      this.el.classList.remove('is-short');
    } else if (hero && Number.isFinite(hero.stack)) {
      const m = Number.isFinite(hero.m) ? hero.m : mRatio(hero.stack, l, { anteType: this.opts.anteType, players: hero.tablePlayers || 9 });
      const parts = [h('b', { class: 'hud__stack' }, chips(hero.stack))];
      if (l) parts.push(h('span', { class: 'hud__bb' }, ' · ' + bbLabel(hero.stack, l.bb)));
      if (this.opts.showM && m != null) parts.push(h('span', { class: 'hud__m' }, ` · M ${mLabel(m)}`));
      setChildren(this.c.hero.v, ...parts);
      this.el.classList.toggle('is-short', l ? hero.stack / l.bb < 10 : false);
    } else {
      this.c.hero.v.textContent = hero?.busted ? 'Busted' : '—';
    }

    // Badge
    let badge = '';
    if (s?.isFinalTable) badge = 'ft';
    else if (s?.isBubble) badge = 'bubble';
    else if (this._isItm(s)) badge = 'itm';
    this.el.dataset.badge = badge;
    this.badge.hidden = !badge;
    this.badge.className = `hud__badge badge badge--${badge}`;
    const badgeText = badge === 'ft' ? 'Final table' : badge === 'bubble' ? 'Bubble' : badge === 'itm' ? 'ITM' : '';
    setChildren(this.badge, h('span', { class: 'ph' }, badge === 'ft' ? 'FT' : badgeText), h('span', { class: 'dt' }, badgeText));
    this.badge.title = badgeText;

    const label = [
      l ? `Level ${l.index}, blinds ${blinds(l)}${l.ante ? ', ante ' + ante(l) : ''}` : '',
      s ? `${s.playersLeft} of ${s.totalEntries} players left${s.paidPlaces ? `, ${s.paidPlaces} paid` : ''}` : '',
      hero && hero.allIn ? `you are all-in with ${chips(hero.inPot || 0)} in the pot`
        : hero && l && Number.isFinite(hero.stack) ? `your stack ${chips(hero.stack)}, ${bbLabel(hero.stack, l.bb)}` : '',
      badgeText,
    ].filter(Boolean).join('; ');
    this.statusButton.setAttribute('aria-label', `Tournament status: ${label}. Open details.`);
    this._renderDetails();
  }

  /** The element rendered in the "Tournament status" panel (kept up to date). */
  _renderDetails() {
    const { summary: s, level: l, nextLevel: n, hero } = this.data;
    const rows = [];
    const row = (k, v, cls = '') => rows.push(h('div', { class: `stat ${cls}` }, h('span', { class: 'stat__k' }, k), h('span', { class: 'stat__v' }, v)));
    if (!l && !s) {
      setChildren(this.details, h('p', { class: 'empty' }, 'Tournament status appears once the game starts.'));
      return;
    }
    if (hero && hero.allIn) {
      row('Your stack', `All-in · ${chips(hero.inPot || 0)} in the pot`, 'stat--big stat--gold stat--wide');
    } else if (hero && Number.isFinite(hero.stack)) {
      const m = Number.isFinite(hero.m) ? hero.m : mRatio(hero.stack, l, { anteType: this.opts.anteType, players: hero.tablePlayers || 9 });
      row('Your stack', `${chips(hero.stack)}${l ? ' · ' + bbLabel(hero.stack, l.bb) : ''}`, 'stat--big stat--gold');
      if (m != null) row('M-ratio', `${mLabel(m)} · ${m < 5 ? 'red zone' : m < 10 ? 'orange zone' : m < 20 ? 'yellow zone' : 'green zone'}`, 'stat--big');
    }
    if (l) {
      row('Level', String(l.index ?? '–'), 'stat--big');
      row('Blinds', blinds(l), 'stat--big');
      row('Big-blind ante', l.ante ? ante(l) : 'none');
      if (l.minutes) row('Level length', `${l.minutes} min`);
    }
    const when = this._progressText(false);
    if (this._nextIsBreak()) row('Next', `Break ${when}`.trim(), 'stat--wide');
    else if (n) row('Next level', `${blinds(n)}${n.ante ? ' (' + ante(n) + ')' : ''}${when ? ' · ' + when : ''}`, 'stat--wide');
    if (s) {
      row('Players left', `${chips(s.playersLeft)} / ${chips(s.totalEntries)}`);
      row('Average stack', `${compact(s.avgStack)}${l ? ' · ' + bbLabel(s.avgStack, l.bb) : ''}`);
      if (Number.isFinite(s.heroRank)) row('Your rank', `${ordinal(s.heroRank)} of ${chips(s.playersLeft)}`);
      if (s.paidPlaces) row('Places paid', h('button',{type:'button',class:'status-payouts',
        onclick:()=>this.emit('payouts')},chips(s.paidPlaces)+' · View payouts'));
      if (s.prizePool) row('Prize pool', s.practice ? chips(s.prizePool) + ' pts' : krw(s.prizePool));
      if (s.isFinalTable) row('Stage', 'Final table', 'stat--gold stat--wide');
      else if (s.isBubble) row('Stage', 'Bubble: the next elimination puts everyone in the money', 'stat--warn');
      else if (this._isItm(s)) row('Stage', 'In the money', 'stat--ok');
      else if (s.paidPlaces) row('To the money', plural(Math.max(0, s.playersLeft - s.paidPlaces), 'elimination'));
    }
    setChildren(this.details, h('div', { class: 'stats' }, ...rows));
  }

  destroy() { clearInterval(this._timer); }
}
