// LocalView: the local presentation of one seat (the hero) — an OBSERVER for GameController.
//
// It turns the event stream (already redacted for its seat) into renderer animations and UI updates,
// and it is where the hero's decisions are asked for (HumanSeat delegates to promptHero()).
// It only uses the injected `ui` facade (js/ui/index.js) and `renderer` (TableRenderer); it never touches
// the DOM or the engine directly, so:
//   - Node tests run it with stub objects;
//   - a multiplayer CLIENT (NET, change 0007) can drive the very same class from network messages:
//     welcome -> deliver({t:'snapshot'}), event -> deliver(e, {kind:'engine'}), tevent -> deliver(e, {kind:'tournament'}),
//     turn -> promptHero(legal, { deadline }).
//
// State it tracks from events alone (enough for the pre-action toggles and a live hero stack in the HUD):
// street bets, the current bet, stacks, who is dealt in / folded / all-in.

import { chipUnitFor } from '../config/structures.js';

const INSTANT = 0;

export class LocalView {
  /**
   * @param {object} o
   * @param {object} o.ui        createUI() facade (or a stub with the same members)
   * @param {object} [o.renderer] TableRenderer (or a stub); null = no table drawing
   * @param {(view) => object} [o.advise]  adviseHero(view) for the Coach hint
   * @param {{ heroTurn?(): void, heroTurnEnd?(): void }} [o.alerts]  e.g. a tab-title flash
   * @param {() => any} [o.onSkip]  single player only (QA-01): ask the controller to fast-forward the rest of
   *   the hand (GameController#skipHand, which calls fastForward() back). When set, a "Skip" button is offered
   *   once the hero has folded or is all-in with no decisions left, and the "Auto-skip hands after I fold"
   *   setting skips automatically. Not set for multiplayer (the host's speed governs).
   */
  constructor({ ui, renderer = null, advise = null, alerts = null, onSkip = null } = {}) {
    this.ui = ui;
    this.renderer = renderer;
    this.advise = advise;
    this.alerts = alerts;
    this.onSkip = typeof onSkip === 'function' ? onSkip : null;
    this._ff = false;          // fast-forwarding the rest of this hand (until the next handStart)
    this.skips = 0;            // diagnostics (tests, e2e)
    this.seat = null;
    this.heroId = null;
    this.heroName = null;
    this.summary = null;
    this.heroBusted = false;
    this.counts = { prompts: 0, preActions: 0, turns: 0 }; // diagnostics (tests, e2e)
    this._prompting = false;
    this._lastView = null;
    this._destroyed = false;
    this._reset(9);
    // F-07 (change 0015): the coach pill stack and its sheet keep clear of the seats this view's table shows
    this._unKeepOut = typeof ui?.setKeepOutProvider === 'function' ? ui.setKeepOutProvider(() => this.tableKeepOuts()) : null;
  }

  /**
   * F-07: what the hero's DOM aids (coach pill, aids pills, the open coach sheet) must not cover, in canvas CSS px:
   * every occupied opponent seat's name plate and head, and the hero's hole cards. Read-only from the renderer's
   * current layout (TableRenderer.L / .seats / .hero); [] without a renderer or layout (Node tests, before the
   * first deal).
   */
  tableKeepOuts() {
    const r = this.renderer;
    const L = r && r.L;
    if (!L || !Array.isArray(L.seats) || !Array.isArray(r.seats)) return [];
    const out = [];
    const fin = (...v) => v.every(Number.isFinite);
    for (const sv of r.seats) {
      if (!sv || !sv.occ) continue;
      const S = L.seats[sv.seat];
      if (!S) continue;
      const sk = sv.man && sv.man.sk;
      const head = sk && sk.head && fin(sk.head.x, sk.head.y, sk.headR)
        ? { seat: sv.seat, x0: sk.head.x - sk.headR, x1: sk.head.x + sk.headR, y0: sk.head.y - sk.headR, y1: sk.head.y + sk.headR } : null;
      if (sv.seat === r.hero) {
        // the two hole cards (rotated a little) fit in +-0.98 w by +-0.8 w around the cards' centre; the hero's
        // own head stays visible too (every figure shows its head, owner request 5a)
        const w = S.heroW || L.heroW;
        if (S.cards && fin(S.cards.x, S.cards.y, w)) out.push({ kind: 'heroCards', seat: sv.seat, x0: S.cards.x - 0.98 * w, x1: S.cards.x + 0.98 * w, y0: S.cards.y - 0.8 * w, y1: S.cards.y + 0.8 * w });
        if (head) out.push({ kind: 'heroHead', ...head });
        continue;
      }
      const P = S.plate;
      if (P && !S.plateHidden && fin(P.x, P.y, P.w, P.h)) out.push({ kind: 'plate', seat: sv.seat, x0: P.x - P.w / 2, x1: P.x + P.w / 2, y0: P.y - P.h / 2, y1: P.y + P.h / 2 });
      if (head) out.push({ kind: 'head', ...head });
    }
    return out;
  }

  // ---------------------------------------------------------------- observer

  /** Observer entry point: every event for this seat, in order. Never throws. */
  async deliver(e, meta = {}) {
    if (this._destroyed || !e) return;
    try {
      if (meta.kind === 'engine') await this._engine(e);
      else if (meta.kind === 'tournament') await this._tournament(e, meta);
      else await this._status(e);
    } catch (err) {
      console.error('[poker] view failed on event', e && e.t, err);
    }
  }

  // ---------------------------------------------------------------- hero decisions

  /**
   * Ask the hero for an action: a matching pre-action wins, otherwise the action bar prompts.
   * Resolves with a contract Action, or null if the prompt was cancelled (shot clock, leave).
   */
  async promptHero(legal, { view = null, deadline, totalMs } = {}) {
    const ab = this.ui.actionbar;
    this.counts.turns++;
    const pre = ab.resolvePreAction(legal);
    if (pre) { this.counts.preActions++; return pre; }
    if (this._prompting) console.error('[poker] double prompt for the hero');
    this.counts.prompts++;
    this._prompting = true;
    this._lastView = view;
    this._showAdvice();
    try { this.alerts?.heroTurn?.(); } catch { /* cosmetic */ }
    if (Number.isFinite(deadline) && this.renderer) this.renderer.setTurn(this.seat, { deadline, total: totalMs });
    const street = (view && view.street) || this.st.street || 'preflop';
    const level = this.st.level || (view ? { sb: view.smallBlind, bb: view.bigBlind, ante: view.ante } : null);
    const ctx = {
      street,
      pot: legal.pot, bb: legal.bigBlind, heroStack: legal.stack, toCall: legal.callAmount,
      level: this.st.level || undefined, deadline, totalMs,
      // QA-02: bet sizes in whole chips; QA-21: +1 BB per limper on the iso-raise presets
      unit: chipUnitFor(level || { bb: legal.bigBlind }),
      limpers: street === 'preflop' && !this.st.raisedPre ? this.st.limpers : 0,
    };
    try {
      return await ab.prompt(legal, ctx);
    } finally {
      this._prompting = false;
      this._lastView = null;
      this.ui.advice?.hide?.();
      try { this.alerts?.heroTurnEnd?.(); } catch { /* cosmetic */ }
    }
  }

  cancelPrompt() {
    if (this._prompting) this.ui.actionbar.cancelPrompt();
  }

  get isPrompting() { return this._prompting; }

  /**
   * QA-01: play the rest of this hand (and its tournament events) at instant speed. Called by the controller
   * (skipHand). Only the presentation changes: the controller makes the same decisions, without the waits.
   * Normal speed comes back at the next hand's deal.
   */
  fastForward() {
    if (this._ff || this._destroyed) return;
    this._ff = true;
    this.skips += 1;
    const r = this.renderer;
    if (r) {
      try { r.setSpeed(0); } catch { /* cosmetic */ }
      try { r.anim?.finishAll?.(); } catch { /* cosmetic */ } // the animation in flight ends now
    }
    const ab = this.ui.actionbar;
    if (ab && ab.state === 'idle') ab.setIdle('Skipping to the next hand…');
  }

  get fastForwarding() { return this._ff; }

  /** A Skip button for the idle bar, when skipping is possible and worth it (not at instant speed). */
  _skipOpt() {
    if (!this.onSkip || this._ff || this._settingSpeed() === INSTANT) return {};
    return { action: { label: 'Skip', title: 'Skip to the next hand (the rest of this hand plays instantly)', onClick: () => this._skip() } };
  }

  _skip() {
    if (!this.onSkip || this._ff || this._destroyed) return;
    try { this.onSkip(); } catch (err) { console.error('[poker] skip failed', err); }
  }

  /** Settings changed mid-game: renderer options now, coach hint now if switched on during a decision. */
  applySettings(s, changed = []) {
    if (!s) return;
    const r = this.renderer;
    if (r) {
      if (changed.includes('animSpeed') && !this._ff) r.setSpeed(speedOf(s)); // while skipping: at the next hand
      if (changed.includes('fourColor') || changed.includes('sound')) r.setOptions({ fourColor: !!s.fourColor, sound: !!s.sound });
    }
    if (changed.includes('showHints') && s.showHints && this._prompting) this._showAdvice();
    if (changed.includes('fourColor')) this._setHoleCards(this._heroCards);
  }

  destroy() {
    if (this._destroyed) return;
    this.cancelPrompt();
    this._destroyed = true;
    try { this._unKeepOut?.(); } catch { /* cosmetic */ }
    try { this.alerts?.heroTurnEnd?.(); } catch { /* cosmetic */ }
  }

  // ---------------------------------------------------------------- internals

  _reset(n) {
    this.n = n;
    this.st = {
      street: 'idle', curBet: 0, level: null, runout: false, limpers: 0, raisedPre: false,
      stacks: new Array(n).fill(0), bets: new Array(n).fill(0), occ: new Array(n).fill(false), totalIn: new Array(n).fill(0),
      inHand: new Array(n).fill(false), folded: new Array(n).fill(false), allIn: new Array(n).fill(false),
    };
  }

  _setHoleCards(cards) {
    this._heroCards = cards ? cards.slice() : null;
    const fourColor = !!this.ui.settings?.value?.('fourColor');
    try { this.ui.actionbar.setHoleCards?.(this._heroCards, { fourColor }); } catch (err) { console.warn(err); }
  }

  /** The animation speed in use (0 while fast-forwarding a skipped hand). */
  _speed() {
    return this._ff ? INSTANT : this._settingSpeed();
  }

  _settingSpeed() {
    const v = this.ui?.settings?.value?.('animSpeed');
    return Number.isFinite(v) ? v : 1;
  }

  _showAdvice() {
    const s = this.ui.settings?.get?.() || {};
    if (!s.showHints || !this.advise || !this._lastView) return;
    let hint = null;
    try { hint = this.advise(this._lastView); } catch (err) { console.warn('[poker] adviseHero failed', err); }
    if (hint) this.ui.advice?.show?.(hint);
  }

  get _heroLive() {
    const h = this.seat;
    return h != null && this.st.inHand[h] && !this.st.folded[h];
  }

  _heroToCall() {
    const h = this.seat;
    const st = this.st;
    return Math.max(0, Math.min(st.curBet - st.bets[h], st.stacks[h]));
  }

  _refreshPre() {
    if (!this._heroLive || this.st.allIn[this.seat] || this._prompting || this.st.runout) return;
    this.ui.actionbar.showPreActions({ toCall: this._heroToCall() });
  }

  /**
   * The hero object for the HUD: { stack, tablePlayers }, or while the hero is all-in in a hand
   * { stack: 0, allIn: true, inPot, tablePlayers } so the HUD reads "All-in · 66,000 in pot" (QA-18).
   */
  _heroInfo() {
    const h = this.seat;
    const st = this.st;
    if (h == null || !st.occ[h]) return undefined;
    const tablePlayers = st.occ.filter(Boolean).length;
    if (st.allIn[h] && st.inHand[h] && !st.folded[h] && st.street !== 'idle' && st.stacks[h] === 0) {
      return { stack: 0, allIn: true, inPot: st.totalIn[h], tablePlayers };
    }
    return { stack: st.stacks[h], tablePlayers };
  }

  _heroHud() {
    const hero = this._heroInfo();
    if (hero) this.ui.hud?.setHero?.(hero);
  }

  /** Update the tracked table state from one engine event. */
  _track(e) {
    const st = this.st;
    switch (e.t) {
      case 'handStart': {
        st.street = 'preflop'; st.curBet = 0; st.runout = false; st.level = e.level || st.level;
        st.limpers = 0; st.raisedPre = false;
        st.bets.fill(0); st.inHand.fill(false); st.folded.fill(false); st.allIn.fill(false); st.totalIn.fill(0);
        for (const p of e.seats || []) { st.occ[p.seat] = true; st.stacks[p.seat] = p.stack; st.inHand[p.seat] = true; }
        break;
      }
      case 'post':
        st.totalIn[e.seat] += e.amount || 0;
        st.stacks[e.seat] = e.stack;
        if (e.kind !== 'ante') st.bets[e.seat] = e.bet;
        if (e.allIn) st.allIn[e.seat] = true;
        st.curBet = Math.max(st.curBet, st.bets[e.seat]);
        break;
      case 'deal':
        if (st.level) st.curBet = Math.max(st.curBet, st.level.bb || 0);
        break;
      case 'act':
        // Limpers (QA-21): preflop calls of the big blind before anyone raised (the SB completing counts).
        if (st.street === 'preflop' && !st.raisedPre) {
          const bb = (st.level && st.level.bb) || st.curBet;
          if (e.action === 'call' && st.curBet <= bb) st.limpers += 1;
          else if (e.action !== 'fold' && e.action !== 'check' && e.to > bb) st.raisedPre = true;
        }
        st.totalIn[e.seat] += e.amount || 0;
        st.stacks[e.seat] = e.stack;
        if (e.action === 'fold') st.folded[e.seat] = true;
        else if (e.action !== 'check') st.bets[e.seat] = e.to;
        if (e.allIn) st.allIn[e.seat] = true;
        st.curBet = Math.max(st.curBet, st.bets[e.seat]);
        break;
      case 'return':
        st.totalIn[e.seat] = Math.max(0, st.totalIn[e.seat] - e.amount);
        st.bets[e.seat] = Math.max(0, st.bets[e.seat] - e.amount);
        st.stacks[e.seat] += e.amount;
        if (st.stacks[e.seat] > 0) st.allIn[e.seat] = false;
        break;
      case 'collect':
        st.bets.fill(0); st.curBet = 0;
        break;
      case 'board':
        st.street = e.street;
        break;
      case 'reveal':
        if (e.reason === 'allin') st.runout = true;
        break;
      case 'award':
        for (const w of e.winners || []) st.stacks[w.seat] += w.amount;
        break;
      case 'handEnd':
        for (const k of Object.keys(e.stacks || {})) st.stacks[k] = e.stacks[k];
        st.bets.fill(0); st.curBet = 0; st.street = 'idle';
        break;
      default: break;
    }
  }

  async _engine(e) {
    this._track(e);
    const ab = this.ui.actionbar;
    const hero = this.seat;
    // immediate UI feedback (before the animation)
    if (e.t === 'handStart') {
      if (this._ff) { // a skipped hand is over: back to the chosen speed for this deal
        this._ff = false;
        try { this.renderer?.setSpeed(speedOf(this.ui.settings?.get?.() || {})); } catch { /* cosmetic */ }
      }
      ab.setIdle('');
      this._setHoleCards(null);
    } else if (e.t === 'deal' && hero != null && e.cards && e.cards[hero]) this._setHoleCards(e.cards[hero]);
    else if (e.t === 'act' && e.seat === hero) {
      if (e.action === 'fold') {
        const auto = !!this.onSkip && !!this.ui.settings?.value?.('autoSkip') && this._settingSpeed() !== INSTANT;
        ab.setIdle(auto ? 'Folded · skipping to the next hand' : 'Folded', auto ? {} : this._skipOpt());
        if (auto) this._skip();
      } else if (e.allIn) ab.setIdle('All-in', this._skipOpt());
    }
    // QA-11: the pre-action bar follows the engine at once ("Call 460" as soon as the raise happens), not
    // ~1 s later when the raise animation has finished (it used to be refreshed after the animation; the
    // tracked state does not change while an animation runs, so once, here, is enough).
    if ((e.t === 'act' || e.t === 'turn') && e.seat !== hero) this._refreshPre();
    else if (e.t === 'collect' || e.t === 'board') this._refreshPre();

    if (this.renderer) await this.renderer.play(e);
    if (this._destroyed) return;

    switch (e.t) {
      case 'post': case 'act': case 'return':
        if (e.seat === hero) this._heroHud();
        break;
      case 'reveal':
        if (e.reason === 'allin' && this._heroLive && !this._prompting && !this._ff) {
          ab.setIdle(this.st.allIn[hero] ? 'All-in · running it out' : 'Running it out', this._skipOpt());
        }
        break;
      case 'award':
        if ((e.winners || []).some((w) => w.seat === hero)) this._heroHud();
        break;
      case 'handEnd':
        ab.setIdle('');
        this._heroHud();
        break;
      default: break;
    }
  }

  async _tournament(e, meta) {
    const ui = this.ui;
    const opts = { heroId: this.heroId, ...(meta.opts || {}) };
    const instant = this._speed() === INSTANT;
    const show = () => Promise.resolve(ui.playTournamentEvent(e, opts));
    switch (e.t) {
      case 'bust': {
        if (e.seat != null && e.seat < this.n) { this.st.occ[e.seat] = false; this.st.inHand[e.seat] = false; this.st.stacks[e.seat] = 0; }
        if (e.id != null && e.id === this.heroId) this.heroBusted = true;
        await Promise.all([this.renderer ? this.renderer.play(e) : null, show()]);
        break;
      }
      case 'seatFill': {
        if (e.seat < this.n) { this.st.occ[e.seat] = true; this.st.stacks[e.seat] = e.player?.stack || 0; }
        await Promise.all([this.renderer ? this.renderer.play(e) : null, show()]);
        break;
      }
      case 'break':
        ui.actionbar.setIdle('Break');
        await show(); // resolves on Continue
        ui.actionbar.setIdle('');
        break;
      case 'bubble': case 'itm': case 'finalTable':
        if (instant) show().catch((err) => console.error(err)); else await show();
        break;
      case 'tournamentEnd':
        break;
      default:
        await show();
    }
  }

  async _status(e) {
    const ui = this.ui;
    switch (e.t) {
      case 'snapshot': {
        const snap = e.snapshot;
        this._reset(snap.seatCount);
        const st = this.st;
        st.level = snap.level && snap.level.bb ? snap.level : null;
        st.street = snap.street || 'idle';
        for (const p of snap.seats) {
          if (!p) continue;
          st.occ[p.seat] = true; st.stacks[p.seat] = p.stack; st.bets[p.seat] = p.bet || 0; st.totalIn[p.seat] = p.totalIn || 0;
          st.inHand[p.seat] = !!p.inHand; st.folded[p.seat] = !!p.folded; st.allIn[p.seat] = !!p.allIn;
          st.curBet = Math.max(st.curBet, p.bet || 0);
        }
        const me = this.seat != null ? snap.seats[this.seat] : null;
        this.heroId = me ? me.id : null;
        this.heroName = me ? me.name : null;
        this._setHoleCards(me && me.cards && me.cards.length === 2 ? me.cards : null);
        if (this.renderer) {
          this.renderer.setSeatCount(snap.seatCount);
          // A view whose player busted (seat null: a spectator now) keeps the table turned the way it was, so
          // a later snapshot (a colour-up race, a reconnect) does not spin the table around (change 0011).
          if (this.seat != null) this._rotation = this.seat;
          this.renderer.setHeroSeat(this.seat != null ? this.seat : (this._rotation ?? null));
          this.renderer.syncState(snap);
        }
        if (e.info) ui.setGameInfo?.(e.info);
        this._heroHud();
        break;
      }
      case 'status': {
        this.summary = e.summary;
        let hero = this._heroInfo();
        if (this.heroBusted) hero = { busted: true };
        ui.hud?.update?.(e.summary, undefined, undefined, hero, e.progress);
        break;
      }
      case 'handHistory':
        ui.history?.addHand?.({ handNo: e.handNo, title: e.title, meta: e.meta, text: e.text, heroName: this.heroName || e.heroName });
        break;
      case 'colorUp': {
        // the colour-up chip race at a break (the table and HUD already got the new stacks in a snapshot)
        const mine = (e.changes || []).find((c) => c.seat === this.seat && this.seat != null);
        const n = (x) => (Number.isFinite(x) ? x.toLocaleString('en-US') : String(x));
        const text = `Colour-up: T${n(e.colorUp)} chips raced off${mine ? ` · your stack ${n(mine.from)} → ${n(mine.to)}` : ''}`;
        try { ui.overlays?.toast?.(text, { icon: 'stack', ms: 3600 }); } catch { /* cosmetic */ }
        break;
      }
      case 'clock':
        // Host mode (NET): the acting player's timer ring, { seat, deadline (local ms epoch), totalMs }.
        // The hero's own ring is set by promptHero().
        if (this.renderer && e.seat !== this.seat && Number.isFinite(e.deadline)) this.renderer.setTurn(e.seat, { deadline: e.deadline, total: e.totalMs });
        break;
      default: break;
    }
  }
}

/** Settings animSpeed (0 = instant) -> renderer speed (0 = instant). */
export function speedOf(settings) {
  const v = Number(settings && settings.animSpeed);
  return Number.isFinite(v) && v > 0 ? v : 0;
}
