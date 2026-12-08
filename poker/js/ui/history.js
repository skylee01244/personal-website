// Hand history log. Newest hand first. Can be mounted in several containers at once
// (the slide-in panel on phones and the persistent side panel on desktop).
//
//   history.startHand({ handNo: 12, title: 'Hand #12', meta: 'Lv 3 · 200/400 (400)' });
//   history.log('Sky raises to 1,000', 'hero');      // appended to the current (newest) hand
//   history.addHand({ handNo, title, meta, text });  // a whole hand at once, e.g. from js/engine/history.js
import { h, Emitter } from './dom.js';

const KINDS = new Set(['action', 'hero', 'board', 'win', 'info', 'muted', 'deal']);

export class HandHistory extends Emitter {
  constructor({ maxHands = 200 } = {}) {
    super();
    this.maxHands = maxHands;
    this.hands = []; // newest first: { key, handNo, title, meta, lines: [{text, kind}] }
    this._mounts = []; // { container, list, empty, nodes: Map(key -> { article, ol }) }
    this._seq = 0;
  }

  get count() { return this.hands.length; }

  /** Render into a container (and keep it in sync). Returns an unmount function. */
  mount(container) {
    const list = h('div', { class: 'hh-list' });
    const empty = h('p', { class: 'empty hh-empty' }, 'No hands yet. Every hand you play is logged here, newest first.');
    container.replaceChildren(empty, list);
    const m = { container, list, empty, nodes: new Map() };
    this._mounts.push(m);
    for (const hand of [...this.hands].reverse()) this._renderHand(m, hand);
    this._syncEmpty();
    return () => { this._mounts = this._mounts.filter((x) => x !== m); };
  }

  /** Start a new hand group at the top. meta: short subtitle, e.g. blinds. */
  startHand({ handNo, title, meta } = {}) {
    const hand = { key: ++this._seq, handNo, title: title || (handNo != null ? `Hand #${handNo}` : 'Hand'), meta: meta || '', lines: [] };
    this.hands.unshift(hand);
    for (const m of this._mounts) this._renderHand(m, hand);
    this._trim();
    this._syncEmpty();
    this.emit('change');
    return hand.key;
  }

  /**
   * Append a line to the newest hand (starts an untitled hand if none).
   * kind: 'action' | 'hero' | 'board' | 'win' | 'info' | 'muted' | 'deal' (styling only).
   */
  log(text, kind = 'action') {
    if (!this.hands.length) this.startHand({ title: 'Log' });
    const hand = this.hands[0];
    const line = { text: String(text), kind: KINDS.has(kind) ? kind : 'action' };
    hand.lines.push(line);
    for (const m of this._mounts) {
      const node = m.nodes.get(hand.key);
      node?.ol.append(this._line(line));
    }
    this.emit('change');
  }

  /**
   * Add a complete hand: text (multi-line string, e.g. formatHandHistory() from js/engine/history.js) or
   * lines ([string | {text, kind}]). heroName marks the hero's own action lines.
   */
  addHand({ handNo, title, meta, text, lines, heroName } = {}) {
    this.startHand({ handNo, title, meta });
    const src = lines || String(text || '').split(/\r?\n/).filter((l) => l.trim() !== '');
    for (const l of src) {
      if (typeof l === 'string') this.log(l, guessKind(l, heroName));
      else this.log(l.text, l.kind);
    }
  }

  clear() {
    this.hands = [];
    for (const m of this._mounts) { m.list.replaceChildren(); m.nodes.clear(); }
    this._syncEmpty();
    this.emit('change');
  }

  /** Plain-text export of the whole log (newest first). */
  toText() {
    return this.hands.map((hd) => [`${hd.title}${hd.meta ? ' — ' + hd.meta : ''}`, ...hd.lines.map((l) => '  ' + l.text)].join('\n')).join('\n\n');
  }

  _line(line) {
    return h('li', { class: `hh-line hh-line--${line.kind}` }, line.text);
  }

  _renderHand(m, hand) {
    const ol = h('ol', { class: 'hh-lines' }, hand.lines.map((l) => this._line(l)));
    const article = h('article', { class: 'hh' },
      h('header', { class: 'hh-head' }, h('span', { class: 'hh-title' }, hand.title), hand.meta ? h('span', { class: 'hh-meta' }, hand.meta) : null),
      ol);
    m.nodes.set(hand.key, { article, ol });
    m.list.prepend(article);
  }

  _trim() {
    while (this.hands.length > this.maxHands) {
      const old = this.hands.pop();
      for (const m of this._mounts) {
        m.nodes.get(old.key)?.article.remove();
        m.nodes.delete(old.key);
      }
    }
  }

  _syncEmpty() {
    for (const m of this._mounts) m.empty.hidden = this.hands.length > 0;
  }
}

/** Light-touch styling for engine text lines (PokerStars-style text from js/engine/history.js). */
export function guessKind(line, heroName) {
  const l = String(line).toLowerCase();
  if (/^\*\*\* (flop|turn|river)/.test(l)) return 'board';
  if (/^\*\*\*/.test(l)) return 'muted';                                    // HOLE CARDS / SHOW DOWN / SUMMARY
  if (/^dealt to /.test(l)) return 'deal';
  if (/^(seat \d|table '|tournament hand|total pot|board \[|uncalled bet)/.test(l) || /: posts /.test(l)) return 'muted';
  if (/ collected \d| wins | won /.test(l)) return 'win';
  if (heroName && String(line).startsWith(`${heroName}:`)) return 'hero';
  return 'action';
}
