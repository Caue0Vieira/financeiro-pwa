/**
 * Preview only (dev and demo builds): `?cena=` puts the demo in the states of the numbers recognised
 * from the bank, all with made-up data. Scenes: numeros, quieto, parte, antigo, vazio and, for the
 * invoice screen, encargos (the bank charged interest), semoficial (no official bill yet), semfatura
 * (the bank never sends bills) and semnumero (overdue without a number from the bank); for the weekly
 * review, maisgasto (a week above the usual) and semhistorico (two weeks of history only).
 */
import type { BankProduct, Card, CardBill, Entry, Invoice, Recurrence } from '../contracts';
import { addDays, currentMonth, dateInMonth, todayInSaoPaulo } from '../date.ts';
import { reviewWeek } from '../frontend/insights/week.ts';
import { demoNotices } from './demoNotices.ts';
import type { PanelDashboard, PanelMatch, PanelService } from './panel';

const scenes = ['numeros', 'quieto', 'parte', 'antigo', 'vazio', 'encargos', 'semoficial', 'semfatura', 'semnumero', 'maisgasto', 'semhistorico'] as const;

export function withScene(service: PanelService, name: string | null): PanelService {
  const asked = scenes.find((item) => item === name);
  if (!asked) return service;
  // The invoice scenes are the "numeros" one with another official bill.
  const noBill = asked === 'semoficial' || asked === 'semfatura' || asked === 'semnumero';
  const scene = asked === 'encargos' || asked === 'maisgasto' || asked === 'semhistorico' || noBill ? 'numeros' : asked;
  const month = currentMonth();
  const today = todayInSaoPaulo();
  const past = (day: number) => (dateInMonth(month, day) <= today ? dateInMonth(month, day) : today);
  const bills: Recurrence[] = [
    { id: 'aluguel', description: 'Aluguel', amount: -180000, kind: 'expense', category: 'Moradia', startMonth: month, day: 5 },
    { id: 'academia', description: 'Academia', amount: -8990, kind: 'expense', category: 'Saúde', startMonth: month, day: 27 },
  ];
  const second: Card = {
    id: 'nubank', name: 'Cartão Nubank', accountId: 'reserva', dueDay: 30, closingDay: 23, closingDaySource: 'estimate', connected: true,
    sendsBills: asked !== 'semfatura',
  };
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

  const bought = (id: string, day: number, description: string, category: string, amount: number): Entry => ({
    id, date: past(day), description, amount: -amount, kind: 'expense', category, status: 'confirmed', source: 'statement',
    cardId: 'nubank', invoiceMonth: month,
  });
  const purchases: Entry[] = [
    bought('n1', 19, 'Mercado Exemplo', 'Mercado', 15630),
    bought('n2', 18, 'Restaurante da Praça', 'Alimentação', 13200),
    bought('n3', 15, 'Posto Avenida', 'Transporte', 9860),
    bought('n4', 10, 'Loja Exemplo', 'Compras', 64747),
    bought('n5', 8, 'Farmácia Exemplo', 'Saúde', 25000),
  ];
  const owed = 128437;
  const official: CardBill | null = noBill ? null : {
    id: 'fatura-nubank', cardId: 'nubank', month, dueDate: dateInMonth(month, 30),
    ...(asked === 'encargos'
      ? {
        total: 133510, minimumPayment: 20027,
        financeCharges: [{ kind: 'interest', amount: 3840 }, { kind: 'late_fee', amount: 1022 }, { kind: 'iof', amount: 211 }],
      }
      : { total: owed, minimumPayment: 19266, financeCharges: [] }),
  };
  const nubankInvoice: Invoice = {
    cardId: 'nubank', month, adjusted: false, total: owed, paid: 0, bill: official,
    // "semoficial" is still open, so it closes later this month; "semnumero" is already past due.
    closingDate: asked === 'semoficial' ? dateInMonth(month, 31) : asked === 'semnumero' ? addDays(today, -12) : dateInMonth(month, 23),
    dueDate: asked === 'semnumero' ? addDays(today, -5) : dateInMonth(month, 30),
  };
  /** The card of the other bank doesn't inform charges. */
  const otherBill = (invoice: Invoice): CardBill => ({
    id: 'fatura-principal', cardId: invoice.cardId, month, dueDate: invoice.dueDate ?? dateInMonth(month, 24),
    total: invoice.total, minimumPayment: Math.round(invoice.total * 0.15), financeCharges: null,
  });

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
    // Installments the bank has not sent yet: beside the open invoice, in no total.
    const ahead: Entry[] = asked === 'semoficial' ? [{
      ...bought('n6', 20, 'Geladeira Exemplo', 'Compras', 21990), id: 'previsao', projected: true, installmentNumber: 3, installmentCount: 10,
    }] : [];
    const invoices = [
      ...base.invoices.map((invoice) => (invoice.cardId === 'cartao'
        ? { ...invoice, bill: otherBill(invoice), ...(applied('m-fatura') && { paid: invoice.total }) }
        : invoice)),
      { ...nubankInvoice, ...(ahead.length && { projected: -ahead[0].amount }) },
    ];
    const settled = base.invoices.find((invoice) => invoice.cardId === 'cartao');
    const toPay = base.toPay
      - (settled && applied('m-fatura') ? Math.max(0, settled.total - settled.paid) : 0)
      // As the server does: the bank's own total, once it sends the bill.
      + pending.reduce((sum, entry) => sum - entry.amount, 0) + (official?.total ?? owed);
    const parte = scene === 'parte';
    return {
      ...base,
      summary: null,
      cards,
      projectedInstallments: ahead,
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

  /** Made-up spending by date, for the weekly review: eight usual weeks and more, then the reviewed one. */
  function history(): Entry[] {
    const { start, end } = reviewWeek(today);
    const rows: Entry[] = [];
    const spent = (date: string, description: string, category: string, amount: number) => rows.push({
      id: `h${rows.length}`, date, description, amount: -amount, kind: 'expense', category, status: 'confirmed', source: 'statement', accountId: 'conta',
    });
    for (let week = 18; week >= 1; week--) {
      const from = addDays(start, -7 * week);
      // The monthly bill falls on day 5; the rest of that week is smaller, so every week adds up the same.
      const due = Array.from({ length: 7 }, (_, i) => addDays(from, i)).find((date) => date.slice(8) === '05');
      if (due) spent(due, 'Condomínio Exemplo', 'Moradia', 42000);
      const rest = due ? 34000 : 76000;
      spent(addDays(from, 1), 'Posto Avenida', 'Transporte', rest * 0.2);
      spent(addDays(from, 3), 'Mercado Exemplo', 'Mercado', rest * 0.45);
      spent(addDays(from, 5), 'Restaurante da Praça', 'Alimentação', rest * 0.35);
    }
    spent(start, 'Padaria Exemplo', 'Alimentação', 8490);
    spent(addDays(start, 1), 'Banca Exemplo', 'Compras', 4250);
    spent(addDays(start, 3), 'Mercado Exemplo', 'Mercado', 15630);
    spent(addDays(start, 4), 'Posto Avenida', 'Transporte', 9860);
    if (asked === 'maisgasto') spent(addDays(start, 4), 'Loja Exemplo', 'Compras', 40000);
    spent(addDays(start, 5), 'Restaurante da Praça', 'Alimentação', 13200);
    spent(addDays(start, 5), 'Farmácia Exemplo', 'Saúde', 5540);
    spent(end, 'Cinema Exemplo', 'Lazer', 7260);
    return asked === 'semhistorico' ? rows.filter((row) => row.date >= addDays(start, -7)) : rows;
  }

  const set = (id: string, change: Partial<PanelMatch>) => {
    const index = matches.findIndex((match) => match.id === id);
    if (index < 0) throw new Error('Sugestão não encontrada.');
    matches[index] = { ...matches[index], ...change };
  };

  return {
    ...service,
    dashboard,
    ...(scene === 'vazio' && { notices: demoNotices([]) }),
    async invoices(period) { return (await dashboard(period)).invoices; },
    async entries(from, to) {
      // On "parte" the read of earlier months fails: it is the one that starts on a day 1.
      if (scene === 'parte' && from.endsWith('-01')) throw new Error('Falha fictícia.');
      return scene === 'vazio' ? [] : history().filter((entry) => entry.date >= from && entry.date <= to);
    },
    async search(filters, limit) {
      if (filters.source !== 'card:nubank') return service.search(filters, limit);
      return scene === 'vazio' ? [] : purchases.map((entry) => ({ ...entry }));
    },
    bankNumbers: {
      async acceptMatch(id) { set(id, { status: 'applied', confirmedAt: new Date().toISOString() }); },
      async rejectMatch(id) { set(id, { status: 'rejected', confirmedAt: null }); },
      async confirmClosingDay(_cardId, day) { second.closingDay = day; second.closingDaySource = 'user'; },
      async syncBank() { return { stale: stale() }; },
      async charges() {
        const fee: Entry = {
          id: 'tarifa', date: past(2), description: 'Tarifa do pacote', amount: -1490, kind: 'expense', category: 'Taxas',
          status: 'confirmed', source: 'statement', accountId: 'conta', bankFee: 'fee',
        };
        return { bills: official ? [official] : [], entries: [fee] };
      },
    },
  };
}
