import type { AppNotice, Notices } from '../contracts';
import { currentMonth } from '../date.ts';
import { silentTitle } from '../notices.ts';
import { countJoined, joinedKind, joinNotices } from './noticeGroups.ts';
import { noticePage } from './notices.ts';

type Sample = Pick<AppNotice, 'kind' | 'title' | 'body' | 'url'>;

/** Made-up notices, one of each kind; the newest first. */
const samples: Sample[] = [
  { kind: 'bill_due', title: 'Conta a vencer', body: 'Energia: R$ 163,40, vence em 22/11.', url: '/?abrir=commitments' },
  { kind: 'large_expense', title: 'Gasto de R$ 2.500,00', body: 'Loja Exemplo, em 21/11.', url: '/?abrir=activity' },
  { kind: 'budget', title: 'Alimentação: 80% do limite', body: 'R$ 480,00 de R$ 600,00 no mês.', url: '/?abrir=analytics' },
  { kind: 'invoice_closing', title: 'Fatura fechando', body: 'A fatura do Cartão principal fecha em 17/11. Até agora: R$ 2.876,60.', url: `/?abrir=commitments&cartao=cartao&mes=${currentMonth()}` },
  { kind: 'bank_stopped', title: 'Banco Exemplo parou de atualizar', body: 'Sem dados novos desde 14/11. Veja o que fazer em Open Finance.', url: '/?abrir=connections' },
  { kind: 'subscription', title: 'Nova assinatura: Filmes Exemplo', body: 'Cobrança de R$ 39,90. Confirme ou ignore em Assinaturas.', url: '/?abrir=subscriptions' },
  { kind: 'monthly_summary', title: 'Seu resumo de outubro chegou', body: 'Veja entradas, saídas, o que mais cresceu e se a meta foi batida.', url: '/?abrir=analytics&aba=resumos' },
  { kind: 'investment_maturity', title: 'Investimento perto do vencimento', body: 'Vence em 25/11. Confira o prazo na sua carteira.', url: '/?abrir=investments' },
];

const silent: Sample = { kind: 'investment_silent', title: silentTitle(1), body: 'Mantivemos o último valor. Confira se houve resgate.', url: '/?abrir=investments' };

/** More than one page, so "ver mais" shows: the first three are unread, and so are the investments that stopped. */
const sampleList = () => [
  ...Array.from({ length: 7 }, (_, i): AppNotice => ({ ...silent, id: String(noticePage + 15 - i), createdAt: new Date().toISOString(), read: false })),
  ...Array.from({ length: noticePage + 8 }, (_, i): AppNotice => ({
  ...samples[i % samples.length],
  id: String(noticePage + 8 - i),
  createdAt: new Date(Date.now() - (i * 19 + 1) * 3_600_000).toISOString(),
  read: i >= 3,
})),
];

/** Demo: the list lives while the page is open. */
export function demoNotices(notices: AppNotice[] = sampleList()): Notices {
  return {
    async list(after) {
      const from = after ? notices.findIndex((item) => item.id === after) + 1 : 0;
      const page = notices.slice(from, from + noticePage).map((item) => ({ ...item }));
      const items = joinNotices(page, notices.filter(({ kind }) => kind === joinedKind));
      return { items, next: notices.length > from + noticePage ? page.at(-1)!.id : undefined };
    },
    async unread() {
      const unread = notices.filter((item) => !item.read);
      const joined = unread.filter(({ kind }) => kind === joinedKind);
      return unread.length - joined.length + countJoined(joined.map(({ createdAt }) => createdAt));
    },
    async markRead(ids) {
      for (const item of notices) if (ids.includes(item.id)) item.read = true;
    },
    async markAllRead() { notices.forEach((item) => { item.read = true; }); },
  };
}
