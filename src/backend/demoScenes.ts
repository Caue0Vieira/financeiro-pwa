/**
 * Preview only (dev and demo builds): `?cena=` puts the demo in the states of the numbers recognised
 * from the bank, all with made-up data. Scenes: numeros, quieto, parte, antigo, vazio.
 */
import type { BankProduct, Card, Entry, Recurrence } from '../contracts';
import { addDays, currentMonth, dateInMonth, todayInSaoPaulo } from '../date.ts';
import type { PanelDashboard, PanelMatch, PanelService } from './panel';

const scenes = ['numeros', 'quieto', 'parte', 'antigo', 'vazio'] as const;

export function withScene(service: PanelService, name: string | null): PanelService {
  const scene = scenes.find((item) => item === name);
  if (!scene) return service;
  const month = currentMonth();
  const today = todayInSaoPaulo();
  const past = (day: number) => (dateInMonth(month, day) <= today ? dateInMonth(month, day) : today);
  const bills: Recurrence[] = [
    { id: 'aluguel', description: 'Aluguel', amount: -180000, kind: 'expense', category: 'Moradia', startMonth: month, day: 5 },
    { id: 'academia', description: 'Academia', amount: -8990, kind: 'expense', category: 'Saúde', startMonth: month, day: 27 },
  ];
  const second: Card = { id: 'nubank', name: 'Cartão Nubank', accountId: 'reserva', dueDay: 30, closingDay: 23, closingDaySource: 'estimate', connected: true };
  const made = (id: string, status: PanelMatch['status'], fields: Partial<PanelMatch> & Pick<PanelMatch, 'entry'>): PanelMatch => ({
    id, status, kind: 'recurrence', transactionId: `t-${id}`, month, reason: 'name', confirmedAt: null, createdAt: `${today}T12:00:00Z`, ...fields,
  });
  const matches: PanelMatch[] = [
    made('m-aluguel', 'applied', { recurrenceId: 'aluguel', entry: { date: past(5), description: 'Pix para Imobiliária Exemplo', amount: -180000, accountId: 'conta' } }),
    made('m-academia', scene === 'quieto' ? 'applied' : 'suggested', {
      recurrenceId: 'academia', reason: 'amount',
      entry: { date: past(27), description: 'Pix para J R FITNESS', amount: -8990, accountId: 'conta' },
    }),
    made('m-fatura', 'applied', { kind: 'invoice_payment', cardId: 'cartao', reason: 'total', entry: { date: past(23), description: 'Pagamento de fatura', amount: -1, accountId: 'conta' } }),
  ];

  /** The last data the bank sent: yesterday at 14h, or three days ago on the "old data" scene. */
  const sent = `${addDays(today, scene === 'antigo' ? -3 : scene === 'quieto' ? 0 : -1)}T${scene === 'quieto' ? '00:30' : '17:00'}:00Z`;
  const stale = (): BankProduct[] => (scene === 'numeros' || scene === 'parte' ? ['creditCards'] : []);

  async function dashboard(period: string): Promise<PanelDashboard> {
    const base = await service.dashboard(period);
    if (scene === 'vazio') {
      return {
        ...base, received: 0, expectedIncome: 0, expenses: 0, toPay: 0, projectedSurplus: 0, saved: 0, cashIn: 0, cashOut: 0, invested: 0,
        recent: [], upcoming: [], installments: [], trend: [], categories: [], accounts: [], cards: [], investments: [],
        recurrences: [], invoices: [], netWorthHistory: [], targets: [], summary: null, matches: [], banks: [],
      };
    }
    if (period !== month) return base;
    const applied = (id: string) => matches.find((match) => match.id === id)!.status === 'applied';
    const pending: Entry[] = bills.filter((bill) => !applied(`m-${bill.id}`)).map((bill) => ({
      id: `previsto:${bill.id}:${month}`, date: dateInMonth(month, bill.day), description: bill.description, amount: bill.amount,
      kind: 'expense', category: bill.category, status: 'planned', source: 'recurrence', recurrenceId: bill.id,
    }));
    const cards = [...base.cards, second];
    const invoices = [
      ...base.invoices.map((invoice) => (invoice.cardId === 'cartao' && applied('m-fatura') ? { ...invoice, paid: invoice.total } : invoice)),
      { cardId: 'nubank', month, closingDate: dateInMonth(month, 23), dueDate: dateInMonth(month, 30), adjusted: false, total: 128437, paid: 0 },
    ];
    const settled = base.invoices.find((invoice) => invoice.cardId === 'cartao');
    const toPay = base.toPay
      - (settled && applied('m-fatura') ? Math.max(0, settled.total - settled.paid) : 0)
      + pending.reduce((sum, entry) => sum - entry.amount, 0) + 128437;
    const parte = scene === 'parte';
    return {
      ...base,
      summary: null,
      cards,
      invoices: parte ? [] : invoices,
      accounts: parte ? base.accounts.map(({ id, name }) => ({ id, name })) : base.accounts,
      recurrences: [...base.recurrences, ...bills],
      upcoming: [...base.upcoming, ...pending].sort((a, b) => a.date.localeCompare(b.date)),
      toPay: parte ? toPay - invoices.reduce((sum, invoice) => sum + Math.max(0, invoice.total - invoice.paid), 0) : toPay,
      matches: matches.map((match) => (match.id === 'm-fatura'
        ? { ...match, entry: { ...match.entry, amount: -(settled?.total ?? 0) } } : match)),
      banks: [
        { itemId: 'inter', name: 'Banco Inter', accountIds: ['conta'], bankUpdatedAt: sent, stale: [] },
        { itemId: 'nubank', name: 'Nubank', accountIds: ['reserva'], bankUpdatedAt: sent, stale: stale() },
      ],
      ...(parte && { failedParts: ['invoices', 'banks'] as const }),
    } as PanelDashboard;
  }

  const set = (id: string, change: Partial<PanelMatch>) => {
    const index = matches.findIndex((match) => match.id === id);
    if (index < 0) throw new Error('Sugestão não encontrada.');
    matches[index] = { ...matches[index], ...change };
  };

  return {
    ...service,
    dashboard,
    async invoices(period) { return (await dashboard(period)).invoices; },
    bankNumbers: {
      async acceptMatch(id) { set(id, { status: 'applied', confirmedAt: new Date().toISOString() }); },
      async rejectMatch(id) { set(id, { status: 'rejected', confirmedAt: null }); },
      async confirmClosingDay(_cardId, day) { second.closingDay = day; second.closingDaySource = 'user'; },
      async syncBank() { return { stale: stale() }; },
    },
  };
}
