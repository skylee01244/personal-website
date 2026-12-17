// Shared by the normal and fallback catalogues. Points have no cash value.
export function practicePresets(ladder) {
  const base = {
    practice: true, anteType: 'bb', startLevel: 1, seatsPerTable: 6,
    mode: 'sng', defaultFieldSize: 6, startingStack: 20000, levelMinutes: 20,
    breakEveryLevels: 0, breakMinutes: 0, buyInKRW: 0, gtdKRW: 0,
    entryPoints: 10000, rake: 0, payoutPercents: [100],
    official: {}, sources: [], estimated: { seats: false, structure: false, levelMinutes: false },
  };
  return {
    'home-game': {
      ...base, id: 'home-game', name: 'Home game', event: 'Single table',
      notes: 'Start with 100 big blinds. Last player standing wins the table. All prizes are practice points.',
    },
    'short-stack': {
      ...base, id: 'short-stack', name: 'Short stack', event: 'Single table',
      startingStack: 4000, levelMinutes: 10,
      notes: 'Practise decisions with 20 big blinds and fast levels. The winner takes all the points.',
    },
    'main-practice': {
      ...base, id: 'main-practice', name: 'WSOP-style Main Event', event: 'Deep stack',
      mode: 'mtt', seatsPerTable: 9, defaultFieldSize: 1000, paidFraction: .15,
      levelMinutes: 120, startingStack: 60000, breakEveryLevels: 4, breakMinutes: 20,
      // Adjust the opening small blinds only. Big blinds and chip units stay on the shared ladder.
      ladder: ladder.map((l, i) => i === 1 || i === 3 ? { ...l, sb: l.sb + 100 } : l),
      notes: 'Unofficial World Series of Poker practice based on the 2025 Main Event opening stack and blinds. Later levels, breaks, field and points payouts are simulated. Choose Fast for five hands per level.',
      sources: ['https://www.pokernews.com/tours/wsop/2025-wsop/event-81-10000-wsop-main-event/day1d/'],
    },
  };
}
