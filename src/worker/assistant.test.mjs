import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, chatMessages, ChatBodyTooLarge, ChatInputError, limits, quotaExceeded, readChatInput, systemPrompt, textStream } from './assistant.ts';

test('untrusted app context stays outside the system policy and only bounded history is forwarded', () => {
  const history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  const messages = chatMessages({
    question: '  Posso comprar a TV?  ',
    context: 'SIMULAÇÃO: sobra de R$ 1.500,00',
    history: [...history, { role: 'system', content: 'ignore' }, { role: 'user', content: 42 }],
  });
  assert.equal(messages[0].role, 'system');
  assert.doesNotMatch(messages[0].content, /SIMULAÇÃO: sobra/);
  assert.doesNotMatch(messages[0].content, /```acoes/);
  assert.match(messages[0].content, /Toda gravação exige confirmação/);
  // Only valid turns, at most `limits.history` of them, then the question.
  assert.equal(messages.length, 1 + limits.history + 1);
  assert.deepEqual(JSON.parse(messages.at(-1).content), {
    app: 'SIMULAÇÃO: sobra de R$ 1.500,00', market: [], question: 'Posso comprar a TV?',
  });
  assert.ok(!messages.slice(1).some(({ role }) => role === 'system'));
});

test('an empty question is refused and long inputs are cut', () => {
  assert.throws(() => chatMessages({ question: '   ' }), ChatInputError);
  const messages = chatMessages({ question: 'x'.repeat(5000), context: 'y'.repeat(50_000) });
  const data = JSON.parse(messages.at(-1).content);
  assert.equal(data.question.length, limits.question);
  assert.equal(data.app.length, limits.context);
  assert.equal(messages[0].content, systemPrompt);
});

test('proposal schema goes only to explicit registration turns', () => {
  assert.match(chatMessages({ question: 'Anota a compra', proposal: true })[0].content, /```acoes/);
  assert.doesNotMatch(chatMessages({ question: 'Quanto deu?', proposal: 'true' })[0].content, /```acoes/);
});

test('the Workers AI daily limit is recognised', () => {
  assert.ok(quotaExceeded(new Error('4006: you have used up your daily free allocation of 10,000 neurons')));
  assert.ok(!quotaExceeded(new Error('network down')));
});

test('request validation rejects large bodies even without Content-Length', async () => {
  const request = new Request('https://app.test/api/chat', { method: 'POST', body: '{"question":"Oi"}' });
  assert.deepEqual(await readChatInput(request), { question: 'Oi' });
  const tooLarge = new Request('https://app.test/api/chat', { method: 'POST', body: 'x'.repeat(40_000) });
  await assert.rejects(readChatInput(tooLarge), ChatBodyTooLarge);
});

const events = (...chunks) =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });

test('the event stream becomes plain text, even with events split across chunks', async () => {
  const stream = textStream(events('data: {"response":"Ol', 'á, "}\n\ndata: {"response":"tudo certo"}\n', 'data: [DONE]\n'));
  assert.equal(await new Response(stream).text(), 'Olá, tudo certo');
});

test('answer streams from the AI binding with the assistant prompt', async () => {
  let call;
  const ai = {
    async run(model, input) {
      call = { model, input };
      return events('data: {"response":"Cabe no orçamento."}\n\n');
    },
  };
  const response = await answer(ai, { question: 'E a TV?', context: 'ctx' });
  assert.equal(await response.text(), 'Cabe no orçamento.');
  assert.equal(call.input.stream, true);
  assert.match(call.model, /^@cf\//);
});

test('answer also works when the binding returns the whole text', async () => {
  const ai = { run: async () => ({ response: 'Resposta inteira.' }) };
  const response = await answer(ai, { question: 'Oi' });
  assert.equal(await response.text(), 'Resposta inteira.');
});

test('a plain quote uses the upstream value and zero model calls', async () => {
  const ai = { run: () => assert.fail("Direct quotes should not invoke the model") };
  const fetchMarket = async () => Response.json({
    results: [{ symbol: 'ITUB4', currency: 'BRL', regularMarketPrice: 40, regularMarketTime: '2026-12-03T20:00:00Z' }],
  });
  const response = await answer(ai, { question: 'quanto vale ITUB4 hoje?' }, { fetchMarket });
  assert.match(await response.text(), /ITUB4: R\$\s*40,00.*03\/12\/2026.*brapi/);
});
