/**
 * Words that tell what kind of household bill a description is. Used to keep rent, power, water and
 * the like out of the subscriptions, and to tell that a typed bill and a detected one are the same.
 */
import { descriptionKey } from './worker/categorize.ts';

const classes: [string, RegExp][] = [
  ['aluguel', /\b(aluguel|aluguer|imobiliaria)\b/],
  ['condominio', /\bcondominio\b/],
  ['luz', /\b(energia|eletric\w*|luz|enel|cemig|copel|cpfl|coelce|coelba|celpe|cosern|equatorial|neoenergia|energisa|light)\b/],
  ['agua', /\b(agua|saneamento|sabesp|cagece|caern|copasa|sanepar|embasa|compesa|cedae|saneago|corsan)\b/],
  ['gas', /\b(comgas|ultragaz|liquigas|gas natural|gas encanado)\b/],
  ['internet', /\b(internet|banda larga|fibra|telefonia|telefone|vivo|claro|tim|brisanet|unifique|desktop)\b/],
  ['escola', /\b(escola|colegio|faculdade|universidade|creche)\b/],
  ['saude', /\b(plano de saude|unimed|hapvida|amil|sulamerica|odontoprev)\b/],
  ['seguro', /\bseguros?\b/],
  ['academia', /\b(academia|smart ?fit|bluefit|bio ?ritmo|selfit)\b/],
  ['salario', /\b(salario|proventos|remuneracao|pro labore|folha|inss|aposentadoria|beneficio)\b/],
];

export const billClass = (description: string) => {
  const text = descriptionKey(description);
  return classes.find(([, match]) => match.test(text))?.[0];
};

/**
 * A monthly charge that is a bill and not a subscription: household bills, and anything paid by
 * Pix, transfer or boleto. Gyms stay out: a fixed gym fee is listed with the subscriptions.
 */
export function isBillNotSubscription(description: string) {
  if (/^(pix|ted|doc|transferencia|boleto|pagamento de boleto)\b/.test(descriptionKey(description))) return true;
  const kind = billClass(description);
  return Boolean(kind) && kind !== 'academia' && kind !== 'salario';
}
