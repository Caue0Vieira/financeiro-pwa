// Temporary: puts the demo, on the runner only, in the states this change adds. Invented data.
import { readFileSync, writeFileSync } from 'node:fs';

const file = 'src/backend/demo.ts';
let text = readFileSync(file, 'utf8');
const edit = (from, to) => {
  if (!text.includes(from)) throw new Error(`não achei: ${from}`);
  text = text.replace(from, () => to);
};
edit('reserve: { cents: 184000, counted: 184000, at: new Date().toISOString() }',
  'reserve: { cents: 234000, counted: 184000, stale: true, at: new Date(Date.now() - 2 * 86_400_000).toISOString() }');
edit('...(back <= 12 && { reserved: 184000 }),', '...(back <= 12 && { reserved: back <= 5 ? 184000 : 100000 }),');
edit('reserveArrivals: netWorthHistory().filter((point) => point.reserved).slice(0, 1).map(({ date }) => ({ date, value: 184000 })),',
  `reserveArrivals: [{ date: netWorthHistory()[138].date, value: 100000 }, { date: netWorthHistory()[145].date, value: 84000 }],
        banks: [{ itemId: 'demo', name: 'Nubank', accountIds: ['reserva'], bankUpdatedAt: new Date().toISOString(), stale: [], old: true }],`);
writeFileSync(file, text);
