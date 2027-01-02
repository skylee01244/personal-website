// A best response to specified AI policies. Each choice has a *total*
// street price, a small-blind shove-or-fold range (button spots only)
// and a second range split into folds, flats and reraises all-in. A flat
// ends the betting. A shove lets the hero compare calling with folding.
import {
  NUM_CLASSES, COMBO_C1, COMBO_C2, COMBO_CLASS, CLASS_COMBO_LIST,
  topRange, subtractRange,
} from '../bots/ranges.js';
import { COMBOS_LEFT, equity } from './preSolver.js';

// Number of joint deals reaching each BB class with a folding SB. Fix one
// representative of the hero class by suit symmetry. Of the SB combos not
// blocked by the hero, subtract those touching either BB card, then add back
// the combo containing both. This handles the dependence of the two blinds
// exactly without looping over 1,225 × 1,128 pairs for every cell.
export function afterSmallBlindFolds(h, small) {
  const k = CLASS_COMBO_LIST[h][0], x = COMBO_C1[k], y = COMBO_C2[k];
  const touches = new Float64Array(52);
  const reach = new Float64Array(NUM_CLASSES);
  let total = 0;
  for (let i=0; i<COMBO_CLASS.length; i++) {
    const a = COMBO_C1[i], b = COMBO_C2[i];
    if (a === x || a === y || b === x || b === y) continue;
    const fold = 1-small[COMBO_CLASS[i]];
    total += fold;
    touches[a] += fold;
    touches[b] += fold;
  }
  for (let i=0; i<COMBO_CLASS.length; i++) {
    const a = COMBO_C1[i], b = COMBO_C2[i], v = COMBO_CLASS[i];
    if (a === x || a === y || b === x || b === y) continue;
    reach[v] += (total - touches[a] - touches[b] + 1-small[v])/1128;
  }
  return reach;
}

export function against(h, counts, weights) {
  let n = 0, share = 0;
  for (let v=0; v<NUM_CLASSES; v++) {
    const w = counts[v]*weights[v];
    n += w;
    share += w*equity(h,v);
  }
  return { n, eq: n ? share/n : 0 };
}

export function buildTree({ depth, pot, posted, facing, sizes, prior, position }) {
  return sizes.map(([to, small, defend, reraised]) => {
    const id = to === facing ? 'call' : to === depth ? 'jam' : 'raise'+to;
    const add = to-posted;
    const label = id === 'call' ? 'Call '+add+' BB' : id === 'jam' ? 'All-in '+depth+' BB' : 'Raise to '+to+' BB';
    const first = small ? topRange(small) : null;
    const jam = topRange(reraised);
    const flat = subtractRange(topRange(defend),jam);

    function value(h) {
      const avail = COMBOS_LEFT[h];
      const priorMass = against(h,avail,prior).n;
      const reach = first ? afterSmallBlindFolds(h,first) : avail;
      const branches = [];
      function branch(pos, price, counts, weights, raised) {
        const { n, eq } = against(h,counts,weights);
        if (n < 1e-9) return;
        const cost = raised ? depth-posted : add;
        const final = pot+cost+(raised ? depth : to)-price;
        const called = eq*final-cost;
        const ev = raised ? Math.max(-add,called) : called;
        const reply = raised ? (called > -add ? 'call' : 'fold') : null;
        branches.push({ pos, p: n/priorMass, eq, final, cost, ev, reply });
      }
      if (first) branch('SB',.5,avail,first,to < depth);
      const villain = position === 'BB' ? 'BTN' : 'BB';
      branch(villain,facing,reach,flat,false);
      branch(villain,facing,reach,jam,true);
      const folds = Math.max(0,1-branches.reduce((sum,b) => sum+b.p,0));
      const ev = branches.reduce((sum,b) => sum+b.p*b.ev,folds*pot);
      return { ev, folds, branches, add, id, label, to };
    }
    return { id, label, value };
  });
}
