import { validReaction } from '../config/reactions.js';
import { cleanAvatar } from '../config/avatar.js';
// Multiplayer wire protocol (change/0007-multiplayer.md has the full catalogue with examples).
//
// Every message is a JSON object { v: 1, type, ... }. The HOST runs the only engine; clients are untrusted:
//   - every inbound client message is parsed by parseClientMessage(): known type, exact field types, sizes;
//     unknown fields are dropped (a fresh object is built, so `__proto__` keys and other junk never survive);
//   - the host maps a peer to ITS OWN player, so a client can only ever act for its own seat, and only on
//     the pending turn (handNo + turnId) - see NetSeat in js/net/host.js;
//   - the action then goes through sanitizeAction() and the engine's own legality checks (js/app).
//
// Wire framing (shared by every transport): one message = one JSON string. Host -> client messages longer
// than FRAME_CHARS are split into fragments "~<id>/<index>/<count>|<chunk>", because data channels have a
// per-message size limit (PeerJS's own JSON mode refuses anything over 16,300 bytes). Clients may NOT send
// fragments: their messages are tiny, and refusing them keeps the host's memory bounded.

export const PROTOCOL_VERSION = 1;
export const APP_ID = 'skylee-poker';

/** PeerJS broker id of a room's host: 'skylee-poker-v1-' + ROOMCODE. */
export const PEER_PREFIX = 'skylee-poker-v1-';

/** Room codes: 5 characters, no 0/O/1/I (32 symbols, 33.5 million codes). */
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

export const LIMITS = Object.freeze({
  clientFrameChars: 4096,       // largest frame the host accepts from a client (a hello is ~200 chars)
  frameChars: 8000,             // host -> client fragment size (UTF-16 units; well under every data-channel limit)
  hostMessageChars: 4000000,    // largest reassembled host message a client accepts
  maxFragments: 600,
  nameChars: 16,
  chatChars: 80,
  tokenChars: 64,
  maxAmount: 1e12,
});

/**
 * Per-peer inbound message rate (host side): a token bucket. Exceeding it drops messages (actions have their own
 * small bucket, so they are never collateral damage). A well-behaved client sends coalesced acks (one per decision
 * at most, so bounded by the round trip), a ping every 3 s, and its actions/chat.
 */
export const MSG_RATE = Object.freeze({ burst: 200, refillMs: 10 });  // 100 msg/s sustained, bursts of 200
/** Chat rate per player: 3 messages, then one every 2.5 s. */
export const CHAT_RATE = Object.freeze({ burst: 3, refillMs: 2500 });

/** Quick chat / emotes offered by the UI (any text passes cleanChat; these are just shortcuts). */
export const QUICK_CHAT = Object.freeze(['Nice hand!', 'gg', 'Good luck!', 'Wow', 'Thanks', 'Unlucky', '😂', '😎', '🔥', '😱']);

export const ACTION_TYPES = Object.freeze(['fold', 'check', 'call', 'bet', 'raise', 'allin']);

/** Reject codes the host may send (reject.code) and the client's human-readable text. */
export const REJECT_TEXT = Object.freeze({
  version: 'This room runs a different version of the app. Reload the page (both of you) and try again.',
  full: 'The table is full.',
  started: 'The game has already started and the host does not allow spectators.',
  kicked: 'The host removed you from this room.',
  closed: 'The room is closed.',
  'bad-hello': 'The host could not read your join request.',
});

// =============================================================================================
// Room codes
// =============================================================================================

function cryptoBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** A fresh room code. 256 is a multiple of 32, so `byte & 31` is unbiased. */
export function randomRoomCode(randomBytes = cryptoBytes) {
  const bytes = randomBytes(ROOM_CODE_LENGTH);
  let s = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) s += ROOM_ALPHABET[bytes[i] & 31];
  return s;
}

/** Upper-case, strip spaces/dashes; does not invent characters. */
export function normaliseRoomCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

export function isRoomCode(s) {
  if (typeof s !== 'string' || s.length !== ROOM_CODE_LENGTH) return false;
  for (const c of s) if (!ROOM_ALPHABET.includes(c)) return false;
  return true;
}

export function hostPeerId(code) {
  return PEER_PREFIX + code;
}

/** A 128-bit random token (hex), used by the host to recognise a returning player. */
export function randomToken(randomBytes = cryptoBytes) {
  return Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
}

// =============================================================================================
// Text sanitising (names, chat)
// =============================================================================================

// Control characters, format characters (zero-width, bidi overrides/isolates, BOM...), private use,
// unassigned surrogates and line/paragraph separators are removed; whitespace runs collapse to one space.
const STRIP = new RegExp('[\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}\\u2028\\u2029]', 'gu');

function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  const t = s.normalize('NFC').replace(STRIP, '').replace(/\s+/gu, ' ').trim();
  return Array.from(t).slice(0, max).join('').trim();
}

/** A display name: 1..16 visible characters, or the fallback. */
export function cleanName(s, fallback = 'Player') {
  return cleanText(s, LIMITS.nameChars) || fallback;
}

/** A chat line: 1..80 characters, or '' (= drop it). */
export function cleanChat(s) {
  return cleanText(s, LIMITS.chatChars);
}

// =============================================================================================
// Rate limiting
// =============================================================================================

export class TokenBucket {
  /** @param {{ burst: number, refillMs: number, now?: () => number }} o */
  constructor({ burst, refillMs, now = () => Date.now() }) {
    this.burst = burst;
    this.refillMs = refillMs;
    this.now = now;
    this.tokens = burst;
    this.t = now();
  }

  take() {
    const t = this.now();
    const add = Math.floor((t - this.t) / this.refillMs);
    if (add > 0) { this.tokens = Math.min(this.burst, this.tokens + add); this.t += add * this.refillMs; }
    if (this.tokens >= this.burst) this.t = t;
    if (this.tokens <= 0) return false;
    this.tokens -= 1;
    return true;
  }
}

// =============================================================================================
// Validation
// =============================================================================================

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isInt = (x) => Number.isSafeInteger(x);
const isStr = (x, max) => typeof x === 'string' && x.length <= max;

/** A contract Action from untrusted input, or null. The amount is only kept for bet/raise. */
export function cleanAction(a) {
  if (!isObj(a) || typeof a.type !== 'string' || !ACTION_TYPES.includes(a.type)) return null;
  if (a.type === 'bet' || a.type === 'raise') {
    const n = Number(a.amount);
    if (!Number.isFinite(n) || n < 0 || n > LIMITS.maxAmount) return null;
    return { type: a.type, amount: Math.round(n) };
  }
  return { type: a.type };
}

const bad = (error) => ({ ok: false, error });

/**
 * Validate one message from a client (already JSON-parsed by the transport).
 * Returns { ok: true, msg } with a FRESH object holding only the known fields, or { ok: false, error }.
 * error 'version' means a hello from another protocol version (the host answers reject:version).
 */
export function parseClientMessage(raw) {
  if (!isObj(raw)) return bad('not an object');
  const type = raw.type;
  if (typeof type !== 'string' || type.length > 16) return bad('no type');
  if (raw.v !== PROTOCOL_VERSION) return type === 'hello' ? bad('version') : bad('bad version');
  switch (type) {
    case 'hello': {
      if (raw.app !== undefined && raw.app !== APP_ID) return bad('version');
      if (raw.name !== undefined && !isStr(raw.name, 200)) return bad('bad name');
      if (raw.token !== undefined && raw.token !== null && !(isStr(raw.token, LIMITS.tokenChars) && /^[0-9a-f]{16,64}$/.test(raw.token))) return bad('bad token');
      return { ok: true, msg: { type, ...(raw.avatar ? { avatar: cleanAvatar(raw.avatar) } : {}), name: raw.name === undefined ? '' : raw.name, token: raw.token || null } };
    }
    case 'ready':
      if (typeof raw.ready !== 'boolean') return bad('bad ready');
      return { ok: true, msg: { type, ready: raw.ready } };
    case 'rebuy':
      if (!isInt(raw.offerId) || raw.offerId < 1 || typeof raw.accept !== 'boolean') return bad('bad rebuy');
      return { ok:true, msg:{ type, offerId:raw.offerId, accept:raw.accept } };
    case 'action': {
      if (!isInt(raw.handNo) || raw.handNo < 0) return bad('bad handNo');
      if (!isInt(raw.turnId) || raw.turnId < 0) return bad('bad turnId');
      const action = cleanAction(raw.action);
      if (!action) return bad('bad action');
      return { ok: true, msg: { type, handNo: raw.handNo, turnId: raw.turnId, action } };
    }
    case 'away':
      if (typeof raw.on !== 'boolean') return bad('invalid away setting');
      return { ok:true, msg:{ type, on:raw.on } };
    case 'reaction':
      if (!validReaction(raw.kind, raw.targetId)) return bad('invalid reaction');
      return { ok: true, msg: { type, kind: raw.kind, targetId: raw.targetId ?? null } };
    case 'chat': {
      if (!isStr(raw.text, 400)) return bad('bad chat');
      const text = cleanChat(raw.text);
      if (!text) return bad('empty chat');
      return { ok: true, msg: { type, text } };
    }
    case 'ack':
      if (!isInt(raw.seq) || raw.seq < 0) return bad('bad seq');
      return { ok: true, msg: { type, seq: raw.seq } };
    case 'ping':
      if (raw.t !== undefined && !Number.isFinite(raw.t)) return bad('bad ping');
      return { ok: true, msg: { type, t: raw.t ?? 0 } };
    case 'bye':
      return { ok: true, msg: { type } };
    default:
      return bad(`unknown type ${type.slice(0, 16)}`);
  }
}

/** Fields each host message must carry (light check on the client: the host is trusted, but a bug must not crash). */
const HOST_REQUIRED = {
  joined: { playerId: 'string', token: 'string', role: 'string', phase: 'string' },
  reject: { code: 'string' },
  lobby: { players: 'array' },
  start: { game: 'object' },
  welcome: { event: 'object' },
  event: { event: 'object' },
  tevent: { event: 'object' },
  status: { event: 'object' },
  turn: { handNo: 'number', turnId: 'number', legal: 'object' },
  presence: { players: 'array' },
  rebuy: { offerId:'number', stack:'number', eligible:'boolean', msLeft:'number' },
  reaction: { kind: 'string', fromId: 'string' },
  chat: { text: 'string' },
  speed: { speed: 'number' },
  kicked: {},
  end: { reason: 'string' },
  pong: {},
  error: {},
};

function typeOk(v, t) {
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return isObj(v);
  return typeof v === t;
}

/** Validate a message from the host (client side). Returns { ok, msg } or { ok: false, error }. */
export function parseHostMessage(raw) {
  if (!isObj(raw)) return bad('not an object');
  if (raw.v !== PROTOCOL_VERSION) return bad('version');
  if (raw.type === 'rebuy' && (!isInt(raw.offerId) || raw.offerId < 1 || !isInt(raw.stack) || raw.stack < 1 ||
    !Number.isFinite(raw.msLeft) || raw.msLeft < 0 || (raw.names !== undefined && (!Array.isArray(raw.names) ||
      raw.names.length > 10 || !raw.names.every(name => isStr(name, 100)))))) return bad('bad rebuy');
  if (raw.type === 'reaction' && !validReaction(raw.kind, raw.targetId)) return bad('invalid reaction');
  if (raw.type === 'reaction' && raw.kind==='complain' &&
      (!Number.isSafeInteger(raw.dealerShift) || raw.dealerShift<1)) return bad('invalid dealer shift');
  const spec = HOST_REQUIRED[raw.type];
  if (!spec) return bad(`unknown type ${String(raw.type).slice(0, 16)}`);
  for (const [k, t] of Object.entries(spec)) if (!typeOk(raw[k], t)) return bad(`${raw.type}.${k} missing`);
  if ((raw.type === 'event' || raw.type === 'tevent' || raw.type === 'status' || raw.type === 'welcome') && typeof raw.event.t !== 'string') return bad('event without t');
  return { ok: true, msg: raw };
}

// =============================================================================================
// Wire framing
// =============================================================================================

let fragSeq = 0;

/**
 * Encode one message into wire frames (strings). Messages up to maxChars are one frame (their JSON).
 * Longer ones become fragments "~id/i/n|chunk"; a split never falls inside a UTF-16 surrogate pair.
 */
export function encodeFrames(msg, maxChars = LIMITS.frameChars) {
  const json = JSON.stringify(msg);
  if (json.length <= maxChars) return [json];
  const chunks = [];
  for (let i = 0; i < json.length;) {
    let end = Math.min(json.length, i + maxChars);
    const c = json.charCodeAt(end - 1);
    if (end < json.length && c >= 0xd800 && c <= 0xdbff) end -= 1; // keep surrogate pairs together
    chunks.push(json.slice(i, end));
    i = end;
  }
  fragSeq = (fragSeq + 1) % 1e9;
  const id = fragSeq.toString(36);
  return chunks.map((d, i) => `~${id}/${i}/${chunks.length}|${d}`);
}

/**
 * Decodes frames back into messages, enforcing size limits.
 * push(frame) -> { msg } | { pending: true } | { error }
 */
export class FrameDecoder {
  /** @param {{ maxFrameChars: number, maxMessageChars?: number, allowFragments?: boolean }} o */
  constructor({ maxFrameChars, maxMessageChars = maxFrameChars, allowFragments = false }) {
    this.maxFrameChars = maxFrameChars;
    this.maxMessageChars = maxMessageChars;
    this.allowFragments = allowFragments;
    this._parts = new Map(); // id -> { n, got, chunks, size }
  }

  push(frame) {
    if (typeof frame !== 'string') return { error: 'non-string frame' };
    if (frame.length > this.maxFrameChars) return { error: `frame too large (${frame.length})` };
    if (frame.charCodeAt(0) === 126 /* ~ */) {
      if (!this.allowFragments) return { error: 'fragments not accepted' };
      return this._fragment(frame);
    }
    return this._parse(frame);
  }

  _parse(json) {
    try {
      return { msg: JSON.parse(json) };
    } catch {
      return { error: 'invalid JSON' };
    }
  }

  _fragment(frame) {
    const bar = frame.indexOf('|');
    const m = bar > 0 ? /^~([0-9a-z]{1,8})\/(\d{1,4})\/(\d{1,4})$/.exec(frame.slice(0, bar)) : null;
    if (!m) return { error: 'bad fragment header' };
    const [, id, is, ns] = m;
    const i = Number(is);
    const n = Number(ns);
    if (n < 1 || n > LIMITS.maxFragments || i >= n) return { error: 'bad fragment index' };
    let p = this._parts.get(id);
    if (!p) {
      if (this._parts.size >= 4) this._parts.delete(this._parts.keys().next().value); // drop the oldest partial
      p = { n, got: 0, chunks: new Array(n), size: 0 };
      this._parts.set(id, p);
    }
    if (p.n !== n || p.chunks[i] !== undefined) { this._parts.delete(id); return { error: 'inconsistent fragment' }; }
    const chunk = frame.slice(bar + 1);
    p.size += chunk.length;
    if (p.size > this.maxMessageChars) { this._parts.delete(id); return { error: 'message too large' }; }
    p.chunks[i] = chunk;
    p.got += 1;
    if (p.got < n) return { pending: true };
    this._parts.delete(id);
    return this._parse(p.chunks.join(''));
  }
}
