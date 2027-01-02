// Store only seeds and responses. Replaying a decision must reproduce the board,
// the ranges and the sampled cards without ever touching poker.save.
import { createRng } from '../engine/rng.js';
import { loadJSON, saveJSON } from '../ui/dom.js';

const KEY = 'allin.practice.v1';
const same = (a,b) => a.id === b.id && a.seed === b.seed;

export function grade(spot, choice) {
  const best = spot.actions.reduce((a,b) => a.ev >= b.ev ? a : b);
  const picked = spot.actions.find(a => a.id === choice);
  if (!picked) throw new Error('Unknown decision');
  const loss = best.ev - picked.ev;
  const status = loss < 1e-7 ? 'best' : loss <= (spot.tolerance ?? .01) ? 'close' : 'miss';
  return { choice, status, loss, best:best.id, label:picked.label, target:best.label, icm:!!spot.icm };
}

export function stats(rows) {
  const done = rows.filter(r => r.answer);
  const total = done.length;
  let errors = 0, close = 0, chips = 0, points = 0;
  for (const {answer:a} of done) {
    if (a.status === 'miss') errors++;
    if (a.status === 'close') close++;
    if (a.icm) points += a.loss;
    else chips += a.loss;
  }
  return { total, errors, close, chips, points, accuracy:total ? Math.round(100*(total-errors)/total) : null };
}

export function drillPlan(catalogue, mode, length, focus, rng) {
  const draw = pool => {
    let bag = [];
    return () => {
      if (!bag.length) bag = rng.shuffle([...pool]);
      return bag.pop();
    };
  };
  const sizing = draw(catalogue.filter(s => s.pre && !s.solver));
  const push = draw(catalogue.filter(s => s.solver));
  let preCount = 0;
  const pre = () => preCount++ % 2 ? push() : sizing();
  const post = draw(catalogue.filter(s => !s.pre && !s.hard));
  const hard = draw(catalogue.filter(s => s.hard && !s.icm));
  const bubble = draw(catalogue.filter(s => s.icm));
  return Array.from({length}, (_,i) => {
    const get = mode === 'hard' ? (i % 5 === 2 ? bubble : hard)
      : focus === 'sizes' ? sizing : focus === 'push' ? push
      : focus === 'pre' || (focus === 'mix' && [1,3].includes(i % 5)) ? pre : post;
    return {id:get().id,seed:rng.int(0x7fffffff)};
  });
}

export class PracticeSession {
  constructor(catalogue, storage) {
    this.catalogue = catalogue;
    this.storage = storage;
    this.byId = new Map(catalogue.map(s => [s.id,s]));
    const stored = loadJSON(KEY,{},storage) || {};
    const valid = r => this.byId.has(r?.id) && Number.isInteger(r.seed);
    this.misses = Array.isArray(stored.misses) ? stored.misses.filter(valid).slice(-40) : [];
    this.results = Array.isArray(stored.results) ? stored.results.filter(r =>
      ['normal','hard','review'].includes(r?.mode) && Number.isFinite(r.accuracy)).slice(-30) : [];
    const a = stored.active;
    this.active = a && ['normal','hard','review'].includes(a.mode) && Array.isArray(a.rows)
      && a.rows.length <= 40 && a.rows.every(valid) && Number.isInteger(a.index) && a.rows[a.index] ? a : null;
  }
  save() {
    return saveJSON(KEY,{active:this.active,misses:this.misses,results:this.results},this.storage);
  }
  start(mode,length,focus,rng=createRng()) {
    const rows = mode === 'review' ? this.misses.slice().reverse().map(({id,seed}) => ({id,seed}))
      : drillPlan(this.catalogue,mode,length,focus,rng);
    if (!rows.length) return;
    this.active = {mode, index:0, rows};
    this.save();
  }
  async deal(row) {
    return this.byId.get(row.id).make(createRng(row.seed));
  }
  answer(spot,choice,estimate) {
    const row = this.active.rows[this.active.index];
    if (row.answer) return;
    row.title = spot.title;
    row.answer = grade(spot,choice);
    if (estimate != null) row.answer.estimate = estimate;
    this.misses = this.misses.filter(r => !same(r,row));
    if (row.answer.status === 'miss') this.misses = [...this.misses,{id:row.id,seed:row.seed}].slice(-40);
    this.save();
  }
  next() {
    const session = this.active;
    if (!session?.rows[session.index]?.answer) return;
    if (++session.index === session.rows.length) {
      this.results = [...this.results,{mode:session.mode,...stats(session.rows)}].slice(-30);
      this.active = null;
    }
    this.save();
  }
}
