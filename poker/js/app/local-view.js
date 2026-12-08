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

const INSTANT = 0;

export class LocalView {
  /**
   * @param {object} o
   * @param {object} o.ui        createUI() facade (or a stub with the same members)
   * @param {object} [o.renderer] TableRenderer (or a stub); null = no table drawing
   * @param {(view) => object} [o.advise]  adviseHero(view) for the Coach hint
   * @param {{ heroTurn?(): void, heroTurnEnd?(): void }} [o.alerts]  e.g. a tab-title flash
   */
  constructor({ ui, renderer = null, advise = null, alerts = null } = {}) {
    this.ui = ui;
    this.renderer = renderer;
    this.advise = advise;
    this.alerts = alerts;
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
    const ctx = {
      street: (view && view.street) || this.st.street || 'preflop',
      pot: legal.pot, bb: legal.bigBlind, heroStack: legal.stack, toCall: legal.callAmount,
      level: this.st.level || undefined, deadline, totalMs,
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

  /** Settings changed mid-game: renderer options now, coach hint now if switched on during a decision. */
  applySettings(s, changed = []) {
    if (!s) return;
    const r = this.renderer;
    if (r) {
      if (changed.includes('animSpeed')) r.setSpeed(speedOf(s));
      if (changed.includes('fourColor') || changed.includes('sound')) r.setOptions({ fourColor: !!s.fourColor, sound: !!s.sound });
    }
    if (changed.includes('showHints') && s.showHints && this._prompting) this._showAdvice();
    if (changed.includes('fourColor')) this._setHoleCards(this._heroCards);
  }

  destroy() {
    if (this._destroyed) return;
    this.cancelPrompt();
    this._destroyed = true;
    try { this.alerts?.heroTurnEnd?.(); } catch { /* cosmetic */ }
  }

  // ---------------------------------------------------------------- internals

  _reset(n) {
    this.n = n;
    this.st = {
      street: 'idle', curBet: 0, level: null, runout: false,
      stacks: new Array(n).fill(0), bets: new Array(n).fill(0), occ: new Array(n).fill(false),
      inHand: new Array(n).fill(false), folded: new Array(n).fill(false), allIn: new Array(n).fill(false),
    };
  }

  _setHoleCards(cards) {
    this._heroCards = cards ? cards.slice() : null;
    const fourColor = !!this.ui.settings?.value?.('fourColor');
    try { this.ui.actionbar.setHoleCards?.(this._heroCards, { fourColor }); } catch (err) { console.warn(err); }
  }

  _speed() {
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

  _heroHud() {
    const h = this.seat;
    if (h == null || !this.st.occ[h]) return;
    const tablePlayers = this.st.occ.filter(Boolean).length;
    this.ui.hud?.setHero?.({ stack: this.st.stacks[h], tablePlayers });
  }

  /** Update the tracked table state from one engine event. */
  _track(e) {
    const st = this.st;
    switch (e.t) {
      case 'handStart': {
        st.street = 'preflop'; st.curBet = 0; st.runout = false; st.level = e.level || st.level;
        st.bets.fill(0); st.inHand.fill(false); st.folded.fill(false); st.allIn.fill(false);
        for (const p of e.seats || []) { st.occ[p.seat] = true; st.stacks[p.seat] = p.stack; st.inHand[p.seat] = true; }
        break;
      }
      case 'post':
        st.stacks[e.seat] = e.stack;
        if (e.kind !== 'ante') st.bets[e.seat] = e.bet;
        if (e.allIn) st.allIn[e.seat] = true;
        st.curBet = Math.max(st.curBet, st.bets[e.seat]);
        break;
      case 'deal':
        if (st.level) st.curBet = Math.max(st.curBet, st.level.bb || 0);
        break;
      case 'act':
        st.stacks[e.seat] = e.stack;
        if (e.action === 'fold') st.folded[e.seat] = true;
        else if (e.action !== 'check') st.bets[e.seat] = e.to;
        if (e.allIn) st.allIn[e.seat] = true;
        st.curBet = Math.max(st.curBet, st.bets[e.seat]);
        break;
      case 'return':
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
    if (e.t === 'handStart') { ab.setIdle(''); this._setHoleCards(null); }
    else if (e.t === 'deal' && hero != null && e.cards && e.cards[hero]) this._setHoleCards(e.cards[hero]);
    else if (e.t === 'act' && e.seat === hero) {
      if (e.action === 'fold') ab.setIdle('Folded · waiting for the next hand');
      else if (e.allIn) ab.setIdle('All-in');
    }

    if (this.renderer) await this.renderer.play(e);
    if (this._destroyed) return;

    switch (e.t) {
      case 'post': case 'act': case 'return':
        if (e.seat === hero) this._heroHud();
        if (e.t === 'act' && e.seat !== hero) this._refreshPre();
        break;
      case 'turn':
        if (e.seat !== hero) this._refreshPre();
        break;
      case 'collect': case 'board':
        this._refreshPre();
        break;
      case 'reveal':
        if (e.reason === 'allin' && this._heroLive && !this._prompting) ab.setIdle(this.st.allIn[hero] ? 'All-in · running it out' : 'Running it out');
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
          st.occ[p.seat] = true; st.stacks[p.seat] = p.stack; st.bets[p.seat] = p.bet || 0;
          st.inHand[p.seat] = !!p.inHand; st.folded[p.seat] = !!p.folded; st.allIn[p.seat] = !!p.allIn;
          st.curBet = Math.max(st.curBet, p.bet || 0);
        }
        const me = this.seat != null ? snap.seats[this.seat] : null;
        this.heroId = me ? me.id : null;
        this.heroName = me ? me.name : null;
        this._setHoleCards(me && me.cards && me.cards.length === 2 ? me.cards : null);
        if (this.renderer) {
          this.renderer.setSeatCount(snap.seatCount);
          this.renderer.setHeroSeat(this.seat);
          this.renderer.syncState(snap);
        }
        if (e.info) ui.setGameInfo?.(e.info);
        this._heroHud();
        break;
      }
      case 'status': {
        this.summary = e.summary;
        const h = this.seat;
        let hero = h != null && this.st.occ[h] ? { stack: this.st.stacks[h], tablePlayers: this.st.occ.filter(Boolean).length } : undefined;
        if (this.heroBusted) hero = { busted: true };
        ui.hud?.update?.(e.summary, undefined, undefined, hero, e.progress);
        break;
      }
      case 'handHistory':
        ui.history?.addHand?.({ handNo: e.handNo, title: e.title, meta: e.meta, text: e.text, heroName: this.heroName || e.heroName });
        break;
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
