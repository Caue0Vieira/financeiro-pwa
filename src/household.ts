/**
 * Words that tell what kind of bill a description is. Two readings: `billClass` compares a typed
 * bill with one found at the bank (two different classes are never the same bill), and
 * `isBillNotSubscription` keeps what can only be a bill out of the subscriptions.
 */
import { descriptionKey } from './worker/categorize.ts';

const classes: [string, RegExp][] = [
  ['aluguel', /\b(aluguel|aluguer|imobiliaria)\b/],
  ['condominio', /\bcondominio\b/],
  ['luz', /\b(energia|eletric\w*|luz|enel|cemig|copel|cpfl|coelce|coelba|celpe|cosern|equatorial|neoenergia|energisa|light)\b/],
  ['agua', /\b(agua|saneamento|sabesp|cagece|caern|copasa|sanepar|embasa|compesa|cedae|saneago|corsan)\b/],
  ['gas', /\b(comgas|ultragaz|liquigas|gas natural|gas encanado)\b/],
  // Each kind of insurance is its own bill; a plain "seguro" may be any of them.
  ['seguro:carro', /^(?=.*\bseguros?\b).*\b(carro|auto|veiculo|moto)\b/],
  ['seguro:vida', /^(?=.*\bseguros?\b).*\bvida\b/],
  ['seguro:casa', /^(?=.*\bseguros?\b).*\b(residencial|casa|imovel)\b/],
  ['seguro:celular', /^(?=.*\bseguros?\b).*\bcelular\b/],
  ['seguro', /\bseguros?\b/],
  ['financiamento', /\b(financiamento|financeira|consorcio|emprestimo)\b/],
  // Carrier names (Vivo, Claro, Tim) also sell TV and streaming: they say nothing about which bill.
  ['internet', /\b(internet|banda larga|fibra|brisanet|unifique)\b/],
  ['telefone', /\b(telefonia|telefone|celular)\b/],
  ['escola', /\b(escola|colegio|faculdade|universidade|creche)\b/],
  ['curso', /\bcurso\b/],
  ['saude', /\b(plano de saude|unimed|hapvida|amil|sulamerica|odontoprev)\b/],
  ['diarista', /\b(diarista|faxina|faxineira|domestica)\b/],
  ['academia', /\b(academia|smart ?fit|bluefit|bio ?ritmo|selfit)\b/],
  ['salario', /\b(salario|proventos|remuneracao|pro labore|folha|inss|aposentadoria|beneficio)\b/],
];

export const billClass = (description: string) => {
  const text = descriptionKey(description);
  return classes.find(([, match]) => match.test(text))?.[0];
};

/** Billed by consumption: the value moves, and the one charge of the month is the bill. */
export const isUtility = (billClass?: string) => Boolean(billClass && ['luz', 'agua', 'gas', 'internet', 'telefone'].includes(billClass));

export const sameClass = (one: string, other: string) => one === other
  || (one === 'seguro' && other.startsWith('seguro')) || (other === 'seguro' && one.startsWith('seguro'));

export const isCarrier = (description: string) => /\b(vivo|claro|tim|oi)\b/.test(descriptionKey(description));

/** Paid by Pix, transfer or boleto: the first words say how, not to whom. */
export const isTransfer = (description: string) =>
  /^(pix|ted|doc|transferencia|boleto|pagamento de boleto)\b/.test(descriptionKey(description));

/**
 * Only what cannot be a subscription. Whatever could be both (a carrier, an insurance, "desktop",
 * a gym) stays in the subscriptions, where it was listed before.
 */
const onlyBills = /\b(aluguel|aluguer|imobiliaria|condominio|conta de luz|conta de agua|energia eletrica|eletrica|enel|cemig|copel|cpfl|coelce|coelba|celpe|cosern|equatorial|neoenergia|energisa|saneamento|sabesp|cagece|caern|copasa|sanepar|embasa|compesa|cedae|saneago|corsan|comgas|ultragaz|liquigas|gas natural|gas encanado|internet|banda larga|fibra|brisanet|unifique|escola|colegio|faculdade|universidade|creche|plano de saude|unimed|hapvida|amil|sulamerica|odontoprev|financiamento|consorcio|emprestimo|diarista|faxina)\b/;

export const isBillNotSubscription = (description: string) =>
  isTransfer(description) || onlyBills.test(descriptionKey(description));
