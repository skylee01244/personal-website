// Browser glue for multiplayer (change/0007-multiplayer.md): binds the host lobby and the join screen
// (js/ui/lobby.js) to HostSession / ClientSession, runs the client's game screen, and adds the in-game NET bar
// (room code, who is online, reconnecting state, quick chat). Loaded lazily by js/main.js only when someone
// hosts or joins, together with the vendored PeerJS.
import { mountAway } from '../ui/away.js';
import { mountReactions } from '../ui/reactions.js';
import { h, safeStorage } from '../ui/dom.js';
import { presetShortName } from '../ui/lobby.js';
import { ordinal } from '../ui/format.js';
import { PeerJsTransport, NET_ERROR_TEXT } from './transport.js';
import { HostSession } from './host.js';
import { ClientSession, ClientGame, TokenStore } from './client.js';
import { QUICK_CHAT, normaliseRoomCode, isRoomCode } from './protocol.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function speedOf(s) {
  const v = Number(s && s.animSpeed);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function errorText(err) {
  if (!err) return 'Something went wrong.';
  if (err.name === 'JoinError') return err.message;
  return NET_ERROR_TEXT[err.code] || err.message || String(err);
}

function plural(n, w) { return `${n} ${w}${n === 1 ? '' : 's'}`; }

/** Tab-title flash when it is your turn and the tab is hidden (same as single player). */
function titleAlerts() {
  const base = document.title;
  let flashing = false;
  const alerts = {
    heroTurn: () => { if (document.visibilityState === 'hidden') { flashing = true; document.title = `● Your turn · ${base}`; } },
    heroTurnEnd: () => { if (flashing) { flashing = false; document.title = base; } },
  };
  const onVis = () => { if (document.visibilityState === 'visible') alerts.heroTurnEnd(); };
  document.addEventListener('visibilitychange', onVis);
  return { alerts, off: () => { document.removeEventListener('visibilitychange', onVis); document.title = base; } };
}

// =============================================================================================
// In-game NET bar: room code, online count / connection state, retry, quick chat
// =============================================================================================

/** A modal only for the busted player. The rest of the room sees a small
 * status line. Never let a stale local clock authorize a refill. */
function mountBuyback(ui, session) {
  let panel, ticker;
  function clear() {
    clearInterval(ticker);
    panel?.remove();
    panel = null;
  }
  function show({ offerId, stack, msLeft, eligible, names }) {
    clear();
    const amount = stack.toLocaleString();
    if (msLeft <= 0) {
      if (names?.length) ui.overlays.toast(names.join(', ')+' bought back in for '+amount+' chips'+(names.length > 1 ? ' each.' : '.'));
      return;
    }
    const until = Date.now() + msLeft;
    const remaining = h('span', { class:'rebuy-seconds' });
    if (eligible) {
      const reply = accept => {
        if (!session.rebuy(offerId, accept)) {
          ui.overlays.toast('Waiting for the host. Try again when connected.');
          return;
        }
        yes.disabled = no.disabled = true;
      };
      const yes = h('button', { type:'button', class:'btn btn--gold', onclick:() => reply(true) }, 'Buy back in');
      const no = h('button', { type:'button', class:'btn btn--ghost', onclick:() => reply(false) }, 'Finish here');
      panel = h('dialog', { class:'rebuy-choice', 'aria-labelledby':'rebuy-title', oncancel:e => e.preventDefault() },
        h('div', { class:'eyebrow' }, (session.gameConfig || session.game)?.rebuy==='unlimited' ? 'Unlimited buybacks' : 'One buyback available'),
        h('h2', { id:'rebuy-title' }, 'Stay at the table?'),
        h('p', {}, 'Return with ', h('strong', {}, amount+' play chips'), ' in your seat for the next hand. No payment required.'),
        h('div', { class:'rebuy-actions' }, yes, no),
        h('small', {}, 'Your run ends in ', remaining, ' if you skip this choice.'));
      document.body.append(panel);
      panel.showModal();
    } else {
      panel = h('div', { class:'rebuy-wait', role:'status' }, 'Waiting for buyback decisions · ', remaining);
      document.body.append(panel);
    }
    const tick = () => {
      const seconds = Math.ceil((until-Date.now()) / 1000);
      if (seconds <= 0) clear();
      else remaining.textContent = seconds+' s';
    };
    ticker = setInterval(tick, 200);
    tick();
  }
  const off = [session.on('rebuy', show), session.on('start', clear), session.on('end', clear),
    session.on('state', status => { if (status !== 'game') clear(); })];
  return () => { clear(); for (const stop of off) stop(); };
}

class NetBar {
  constructor(ui, { code, seatCount, onChat, onRetry, renderer, session }) {
    this.text = h('span', { class: 'netbar__text' });
    this.retry = h('button', { type: 'button', class: 'netbar__retry', hidden: true, onclick: () => onRetry && onRetry() }, 'Retry');
    this.pop = h('div', { class: 'netchat', hidden: true, role: 'group', 'aria-label': 'Quick chat and reactions' },
      QUICK_CHAT.slice(0, 6).map((t) => h('button', { type: 'button', class: 'netchat__opt', onclick: () => { this.pop.hidden = true; chat.setAttribute('aria-expanded','false'); onChat(t); } }, t)));
    const chat = h('button', { type: 'button', class: 'netbar__chat', 'aria-label': 'Quick chat', title: 'Quick chat and reactions' }, '💬');
    this.el = h('div', { class: 'netbar', dataset: { state: 'ok' }, role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'netbar__dot', 'aria-hidden': 'true' }), h('span', { class: 'netbar__code' }, code), this.text, this.retry, chat);
    this.wrap = h('div', { class: 'netwrap', dataset: { seats: seatCount } }, this.el, this.pop);
    const overlay = ui.getStage().querySelector('.stage__overlay') || ui.getStage();
    overlay.append(this.wrap);
    this.disposeAway = mountAway(ui, renderer, session);
    this.disposeReactions = mountReactions(ui, renderer, session, this);
    this.disposeBuyback = mountBuyback(ui, session);
  }

  set(state, text, { retry = false } = {}) {
    this.el.dataset.state = state;
    this.text.textContent = text;
    this.retry.hidden = !retry;
  }

  destroy() {
    this.disposeAway();
    this.disposeReactions();
    this.disposeBuyback();
    this.wrap.remove();
  }
}

/** Host-side spectator observer recording each hand's board and chips awarded (sync checks in the e2e). */
class HandLog {
  constructor(max = 300) { this.seat = null; this.hands = []; this._h = null; this.max = max; }

  deliver(e, meta) {
    if (meta.kind !== 'engine') return;
    if (e.t === 'handStart') this._h = { handNo: meta.handNo, board: [], awarded: 0 };
    if (!this._h) return;
    if (e.t === 'board') this._h.board = e.board.slice();
    if (e.t === 'award') this._h.awarded += e.amount;
    if (e.t === 'handEnd') { this.hands.push(this._h); if (this.hands.length > this.max) this.hands.shift(); this._h = null; }
  }
}

// =============================================================================================
// Host
// =============================================================================================

export class HostRoom {
  /**
   * @param {object} o
   * @param {object} o.ui                 createUI() facade
   * @param {(config, extra) => Promise} o.startGame   main.js startGame (game screen + GameSession)
   * @param {() => void} o.goHome
   * @param {(handle|null) => void} o.setController   main.js keeps the running game for "Leave table"
   */
  constructor({ ui, startGame, goHome, setController }) {
    this.ui = ui;
    this.startGame = startGame;
    this.goHome = goHome;
    this.setController = setController || (() => {});
    this.session = null;
    this.closed = false;
    this.inGame = false;
    this.gc = null;
    this.netbar = null;
    this.handlers = {
      onBack: () => { this.close('closed'); this.goHome(); },
      onStart: (config) => this.start(config),
      onKick: (p) => this.session && this.session.kick(p.id),
      onChange: (config) => this.updateConfig(config),
    };
    // The host's page closing ends the room (clients are told at once). Restored from the back/forward cache,
    // the page reloads: the old room cannot come back.
    this._onHide = () => { if (this.session && !this.closed) { this.session.close('host-left'); this._hidClosed = true; } };
    this._onShow = (e) => { if (e.persisted && this._hidClosed) location.reload(); };
    window.addEventListener('pageshow', this._onShow);
    this._offs = [];
  }

  open() {
    this.lobby = this.ui.lobby.showHostLobby(this.handlers);
    this.lobby.setStartEnabled(false);
    this._connect();
  }

  async _connect() {
    this.lobby.setStatus('Creating room…', 'wait');
    let transport = null;
    for (let attempt = 0; !this.closed; attempt++) {
      try {
        transport = await PeerJsTransport.host({});
        break;
      } catch (err) {
        if (this.closed) return;
        console.warn('[net] could not open the room', err);
        const wait = Math.min(15000, 2000 * 2 ** attempt);
        this.lobby.setStatus(`${errorText(err)} Retrying in ${Math.round(wait / 1000)} s…`, 'error');
        await sleep(wait);
      }
    }
    if (this.closed) { if (transport) transport.close(); return; }
    const s = new HostSession({ transport, hostName: this.ui.settings.value('playerName') || 'Host' });
    this.session = s;
    window.__pokerHost = this; // debugging / e2e
    this.lobby.setRoom(s.code);
    this.lobby.setStatus('Online — share the code or the link', 'ok');
    this.lobby.setStartEnabled(null);
    this.lobby.setPlayers(s.lobbyPlayers());
    s.on('players', (list) => { if (!this.inGame) this.lobby.setPlayers(list); this._updateBar(); });
    s.on('presence', (p) => this._presence(p));
    s.on('chat', (m) => this._chat(m));
    s.on('status', (st) => this._transportStatus(st));
    this.updateConfig(this.lobby.getConfig());
    s.setSpeed(speedOf(this.ui.settings.get()));
    this._offs.push(this.ui.settings.onChange((st, changed) => { if (changed.includes('animSpeed')) s.setSpeed(speedOf(st)); }));
    window.addEventListener('pagehide', this._onHide);
  }

  /** Lobby settings changed: clients see a one-line summary; the host's name follows the name field. */
  updateConfig(config) {
    if (!this.session || !config) return;
    if (config.playerName) this.session.setHostName(config.playerName);
    const tt = config.turnTimer || {};
    const bots = config.botCount || 0;
    const p = config.preset;
    this.session.setInfo({
      seatCount: config.seatCount, botCount: bots,
      presetName: p ? presetShortName(p) : null,
      turnMs: tt.ms, bankMs: tt.bankMs,
      summary: [p ? presetShortName(p) : null, `${config.seatCount}-max`, config.format === 'mtt' ? `MTT of ${config.fieldSize}` : 'Sit & Go',
        plural(bots, 'bot'), tt.ms ? `${tt.ms / 1000} s per turn` : null,
        config.rebuy==='unlimited' ? 'Unlimited human buybacks' : config.rebuy ? 'One free buyback per human' : null].filter(Boolean).join(' · '),
    });
  }

  async start(config) {
    if (!this.session || this.inGame) return;
    this.updateConfig(config);
    let cfg;
    try {
      cfg = this.session.start(config);
    } catch (err) {
      await this.ui.overlays.alert({ title: 'Cannot start yet', message: err.message });
      return;
    }
    this.inGame = true;
    this.session.setSpeed(speedOf(this.ui.settings.get()));
    const handle = await this.startGame(cfg, {
      createController: (base) => this.session.createController(base),
      sessionHooks: {
        onController: (gc) => this._onController(gc),
        onResult: (r) => this.session.finish(r),
        onAgain: () => this.backToRoom(),
        resultLabels: { again: 'Back to the room', lobby: 'Close the room' },
      },
      onExit: () => { this.close('closed'); this.goHome(); },
    });
    if (handle) this.setController(handle);
  }

  _onController(gc) {
    this.gc = gc;
    this.handLog = new HandLog();
    gc.addObserver(this.handLog);
    if (this.netbar) this.netbar.destroy();
    this.netbar = new NetBar(this.ui, { renderer: () => gc.renderer, session: this.session, seatCount: this.session.gameConfig.seatCount, code: this.session.code, onChat: (t) => this.session.chat(t) });
    this._updateBar();
  }

  backToRoom() {
    if (!this.session || this.closed) { this.goHome(); return; }
    this.session.backToLobby();
    this.inGame = false;
    this.gc = null;
    if (this.netbar) { this.netbar.destroy(); this.netbar = null; }
    this.setController(null);
    this.ui.resetGame();
    this.lobby = this.ui.lobby.showHostLobby(this.handlers);
    this.lobby.setRoom(this.session.code);
    this.lobby.setStatus('Online — share the code or the link', 'ok');
    this.lobby.setPlayers(this.session.lobbyPlayers());
    this.updateConfig(this.lobby.getConfig());
  }

  _updateBar() {
    if (!this.netbar || !this.session) return;
    let on = 0;
    let all = 0;
    let watching = 0;
    for (const p of this.session.players.values()) {
      if (p.role === 'spectator') { if (p.connected) watching++; continue; }
      all++;
      if (p.isHost || p.connected) on++;
    }
    this.netbar.set(on === all ? 'ok' : 'warn', `${on}/${all} online${watching ? ` · ${watching} watching` : ''}`);
  }

  _presence({ player, what }) {
    const name = player.name;
    const t = this.ui.overlays;
    if (!this.inGame) {
      if (what === 'joined') t.toast(`${name} joined`, { icon: 'users' });
      else if (what === 'left') t.toast(`${name} left the room`, { icon: 'exit' });
    } else if (what === 'left') t.toast(`${name} disconnected — checking/folding until they are back`, { kind: 'warn', icon: 'exit' });
    else if (what === 'back') t.toast(`${name} is back`, { kind: 'success', icon: 'users' });
    else if (what === 'joined' && player.role === 'spectator') t.toast(`${name} is watching`, { icon: 'users' });
    this._updateBar();
  }

  _chat(m) {
    const seat = m.from.seat;
    const r = this.gc && this.gc.renderer;
    if (this.inGame && r && seat != null && r.showChat) r.showChat(seat, m.text);
    else this.ui.overlays.toast(`${m.from.name}: ${m.text}`, { icon: 'users' });
  }

  _transportStatus(st) {
    if (this.inGame) return;
    if (st === 'signalling-lost') this.lobby.setStatus('Lost the matchmaking server — friends already here stay connected. Reconnecting…', 'wait');
    else if (st === 'signalling-restored') this.lobby.setStatus('Online — share the code or the link', 'ok');
  }

  close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener('pagehide', this._onHide);
    if (!this._hidClosed) window.removeEventListener('pageshow', this._onShow);
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    if (this.netbar) { this.netbar.destroy(); this.netbar = null; }
    if (this.session) this.session.close(reason);
    if (window.__pokerHost === this) window.__pokerHost = null;
  }
}

// =============================================================================================
// Client
// =============================================================================================

export class ClientRoom {
  /**
   * @param {object} o
   * @param {object} o.ui
   * @param {() => void} o.goHome
   * @param {(handle|null) => void} o.setController
   */
  constructor({ ui, goHome, setController }) {
    this.ui = ui;
    this.goHome = goHome;
    this.setController = setController || (() => {});
    this.session = null;
    this.game = null;
    this.code = null;
    this.netbar = null;
    this._gameOffs = [];
    this._leaving = false;
    this.handlers = {
      onJoin: ({ name, code }) => this.connect({ name, code }),
      onCancel: () => { this.leave(); this.goHome(); },
      onReady: (ready) => this.session && this.session.setReady(ready),
      onLeave: () => this.leave(),
    };
    this._onVis = () => { if (document.visibilityState === 'visible' && this.session) this.session.checkAlive(); };
    // Page closed or reloaded: say bye (the host frees us at once instead of after its 15 s watchdog) and close
    // the channel so nothing else goes out. If the browser later restores this page from its back/forward
    // cache, reload: the saved token rejoins the same seat.
    this._onHide = () => {
      if (!this.session || this.session.state === 'closed') return;
      this._leaving = true;
      this.session.leave();
      this._hidLeft = true;
    };
    this._onShow = (e) => { if (e.persisted && this._hidLeft) location.reload(); };
  }

  /** Show the join screen; with a saved rejoin token for the linked room, reconnect at once. */
  open(prefill = {}) {
    this.join = this.ui.lobby.showJoin(this.handlers, prefill);
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('pagehide', this._onHide);
    window.addEventListener('pageshow', this._onShow);
    const code = normaliseRoomCode(prefill.code || '');
    const saved = code ? new TokenStore(safeStorage()).get(code) : null;
    if (saved) {
      const name = this.ui.settings.value('playerName') || saved.name || 'Player';
      this.connect({ name, code, rejoin: true });
    }
  }

  async connect({ name, code, rejoin = false }) {
    if (this.session) { this.session.leave(); this.session = null; }
    const c = normaliseRoomCode(code);
    if (!isRoomCode(c)) { this.join.setError('That is not a room code: codes use the letters A–Z (no I or O) and the digits 2–9.'); return; }
    this.code = c;
    this._leaving = false;
    this.join.setConnecting(rejoin ? `Rejoining room ${c}…` : `Connecting to room ${c}…`);
    const s = new ClientSession({ code: c, name, avatar: this.ui.settings.value('avatar'), connect: (cc) => PeerJsTransport.join(cc), storage: safeStorage() });
    this.session = s;
    s.on('lobby', ({ players, info }) => this._lobby(players, info));
    s.on('start', (game, o) => this._start(game, o && o.rejoin));
    s.on('stream', (m) => { if (this.game) this.game.push(m); });
    s.on('end', (m) => this._end(m));
    s.on('closed', ({ reason, message }) => this._closed(reason, message));
    s.on('reconnecting', ({ attempt }) => this._reconnecting(attempt));
    s.on('reconnected', () => this._reconnected());
    s.on('lost', () => this._lost());
    s.on('chat', (m) => this._chat(m));
    s.on('presence', (players) => this._presence(players));
    s.on('speed', (v) => this.game && this.game.setRoomSpeed(v));
    s.on('error', (m) => { if (m.code === 'chat-rate') this.ui.overlays.toast('Slow down a little', { kind: 'warn' }); });
    window.__pokerClient = this; // debugging / e2e
    try {
      await s.connect();
    } catch (err) {
      if (this.session !== s) return;
      this.session = null;
      console.info('[net] could not join', err && (err.code || err.message));
      if (this.ui.screen !== 'join') this.join = this.ui.lobby.showJoin(this.handlers, { code: c, name });
      this.join.setError(errorText(err));
    }
  }

  // ---------------------------------------------------------------- lobby / waiting room

  _lobby(players, info) {
    if (this.game) this._leaveGame();
    if (this.ui.screen !== 'join') this.join = this.ui.lobby.showJoin(this.handlers, { code: this.code, name: this.session && this.session.name });
    this.join.setJoined({ roomCode: this.code, players });
    this.join.setInfo((info && info.summary) || '');
  }

  _toWaitingRoom() {
    this._leaveGame();
    this.setController(null);
    this.ui.resetGame();
    this.join = this.ui.lobby.showJoin(this.handlers, { code: this.code, name: this.session && this.session.name });
    if (this.session && this.session.state !== 'closed') {
      this.join.setJoined({ roomCode: this.code, players: this.session.players });
      this.join.setInfo((this.session.info && this.session.info.summary) || '');
    }
  }

  // ---------------------------------------------------------------- game

  _start(game, rejoin) {
    if (rejoin && this.game && !this.game.destroyed) {
      this.game.resync();
      return;
    }
    this._leaveGame();
    this._resultsToken = null;
    const ui = this.ui;
    ui.resetGame();
    ui.showScreen('game');
    ui.actionbar.setIdle(this.session.role === 'spectator' ? 'Watching the game' : 'Waiting for the host to deal…');
    const speed = Number.isFinite(game.speed) ? game.speed : 1;
    const offs = this._gameOffs;
    const rendererP = import('../render/renderer.js').then(({ TableRenderer }) => {
      if (!this.game || this.game !== g) return null;
      const st = ui.settings.get();
      const r = new TableRenderer(ui.getCanvas(), { seatCount: game.seatCount || 9, heroSeat: 0, fourColor: !!st.fourColor, sound: !!st.sound, speed });
      offs.push(ui.onCanvasResize(() => r.resize()));
      offs.push(() => r.destroy());
      return r;
    });
    let bots = null;
    import('../app/controller.js').then((m) => m.loadBotModule()).then((b) => { bots = b; }).catch(() => {});
    const { alerts, off } = titleAlerts();
    offs.push(off);
    const g = new ClientGame({ session: this.session, ui, renderer: rendererP, advise: (v) => (bots && v ? bots.adviseHero(v) : null), alerts, speed });
    this.game = g;
    g.on('busted', ({ place, payout }) => {
      ui.overlays.toast(`You finished ${ordinal(place)}${payout ? ' in the money' : ''} — you can keep watching`, { icon: 'exit', ms: 4000 });
      ui.actionbar.setIdle(`Finished ${ordinal(place)} · watching`);
    });
    offs.push(ui.on('settings', (st, changed) => g.applySettings(st, changed || [])));
    this.netbar = new NetBar(ui, { renderer: () => g.renderer, session: this.session, seatCount: game.seatCount, code: this.code, onChat: (t) => this.session && this.session.chat(t), onRetry: () => this.session && this.session.retryNow() });
    this._presence(this.session.players || []);
    this.setController({ destroy: () => this.leave() });
  }

  async _end(m) {
    const game = this.game;
    const token = {};
    this._resultsToken = token;
    const ui = this.ui;
    const res = game ? game.resultFor(m) : null;
    let choice;
    if (!res) {
      const win = ((m.result && m.result.standings) || []).find((s) => s.place === 1);
      ui.actionbar.setIdle('Tournament over');
      choice = await ui.overlays.notice({
        icon: 'trophy', title: 'Tournament over', message: win ? `${win.name} won the tournament.` : 'The tournament is over.',
        actions: [{ label: 'Back to the room', value: 'again', kind: 'gold' }, { label: 'Leave room', value: 'lobby', kind: 'ghost' }], dismissible: false,
      });
    } else {
      ui.actionbar.setIdle(res.place === 1 ? 'You won the tournament!' : 'Tournament over');
      for (;;) {
        choice = await ui.overlays.showResults({ ...res, labels: { again: 'Back to the room', lobby: 'Leave room' } });
        if (this._resultsToken !== token) return;
        if (choice !== 'history') break;
        await new Promise((resolve) => {
          const off = ui.on('panel', (name, open) => { if (name === 'history' && !open) { off(); resolve(); } });
          ui.openPanel('history');
        });
        if (this._resultsToken !== token) return;
      }
    }
    if (this._resultsToken !== token) return; // a new game started or the room changed meanwhile
    this._resultsToken = null;
    if (choice === 'again') this._toWaitingRoom();
    else if (choice === 'lobby') { this.leave(); this.ui.resetGame(); this.goHome(); }
  }

  _leaveGame() {
    this._resultsToken = null;
    if (this.game) { try { this.game.destroy(); } catch { /* ignore */ } this.game = null; }
    for (const off of this._gameOffs.splice(0)) { try { off(); } catch { /* ignore */ } }
    if (this.netbar) { this.netbar.destroy(); this.netbar = null; }
    try { this.ui.overlays.closeAll(); } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- connection

  _reconnecting(attempt) {
    if (this.netbar) this.netbar.set('bad', `Reconnecting… (${attempt})`, { retry: true });
    else if (this.ui.screen === 'join') this.join.setConnecting('Connection lost — reconnecting to the room…');
    if (attempt === 1) this.ui.overlays.toast('Connection lost — reconnecting…', { kind: 'warn' });
  }

  _reconnected() {
    this.ui.overlays.toast('Reconnected', { kind: 'success', icon: 'check' });
    this._presence(this.session ? this.session.players : []);
  }

  async _lost() {
    if (this.netbar) this.netbar.set('bad', 'Disconnected', { retry: true });
    const choice = await this.ui.overlays.notice({
      icon: 'info', title: 'Connection lost',
      message: 'The host could not be reached for a while. Retry, or leave the room. (If the host closed their page, the room is gone.)',
      actions: [{ label: 'Retry', value: 'retry', kind: 'gold' }, { label: 'Leave room', value: 'leave', kind: 'ghost' }], dismissible: false,
    });
    if (choice === 'retry' && this.session) this.session.retryNow();
    else if (choice === 'leave') { this.leave(); this.ui.resetGame(); this.goHome(); }
  }

  async _closed(reason, message) {
    if (this._leaving) return;
    this._leaveGame();
    this.session = null;
    this.setController(null);
    const title = { kicked: 'Removed from the room', 'host-left': 'The host left', closed: 'Room closed', 'host-gone': 'Room closed', replaced: 'Opened somewhere else' }[reason] || 'Disconnected';
    this.ui.resetGame();
    await this.ui.overlays.notice({ icon: 'info', title, message: message || 'The room is no longer available.', actions: [{ label: 'Back to the lobby', value: 'home', kind: 'gold' }], dismissible: false });
    this.close();
    this.goHome();
  }

  _chat(m) {
    const seat = m.from.seat;
    const r = this.game && this.game.renderer;
    if (r && seat != null && r.showChat) r.showChat(seat, m.text);
    else this.ui.overlays.toast(`${m.from.name}: ${m.text}`, { icon: 'users' });
  }

  _presence(players) {
    const prev = this._known || new Map();
    const next = new Map();
    for (const p of players || []) {
      next.set(p.id, p);
      const was = prev.get(p.id);
      if (!this.game || !was || (this.session && p.id === this.session.playerId) || p.role === 'spectator') continue;
      if (was.connected && !p.connected) this.ui.overlays.toast(`${p.name} disconnected`, { kind: 'warn', icon: 'exit' });
      else if (!was.connected && p.connected) this.ui.overlays.toast(`${p.name} is back`, { kind: 'success', icon: 'users' });
    }
    this._known = next;
    if (this.netbar && this.session) {
      const seated = [...next.values()].filter((p) => p.role !== 'spectator');
      const on = seated.filter((p) => p.connected || p.id === 'host').length;
      const st = this.session.state;
      if (st === 'reconnecting' || st === 'lost') return;
      this.netbar.set('ok', seated.length ? `${on}/${seated.length} online` : 'Connected');
    }
  }

  /** Leave on purpose (says bye to the host). */
  leave() {
    this._leaving = true;
    if (this.session) { this.session.leave(); this.session = null; }
    this._leaveGame();
    this.setController(null);
    this.close();
  }

  close() {
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('pagehide', this._onHide);
    if (!this._hidLeft) window.removeEventListener('pageshow', this._onShow);
    if (window.__pokerClient === this) window.__pokerClient = null;
  }
}
