import { aiModel, type Ai } from "./categorize.ts";
import { proposalPrompt, systemPrompt } from "./assistantPrompt.ts";
import { directQuote, investmentMarket } from "./assistantMarket.ts";

export { systemPrompt };
export const limits = { question: 600, context: 4500, history: 4, message: 900 };
export type ChatTurn = { role: "user" | "assistant"; content: string };
export class ChatInputError extends Error {}
export class ChatBodyTooLarge extends ChatInputError {}

export async function readChatInput(request: Request): Promise<Record<string, unknown>> {
  const maximum = 32_000;
  if (Number(request.headers.get("content-length")) > maximum) throw new ChatBodyTooLarge("Mensagem muito longa.");
  const reader = request.body?.getReader();
  if (!reader) throw new ChatInputError("Pedido inválido.");
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.byteLength;
      if (size > maximum) {
        await reader.cancel().catch(() => undefined);
        throw new ChatBodyTooLarge("Mensagem muito longa.");
      }
      raw += decoder.decode(next.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  let input: unknown;
  try { input = JSON.parse(raw + decoder.decode()); } catch { throw new ChatInputError("Pedido inválido."); }
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ChatInputError("Pedido inválido.");
  return input as Record<string, unknown>;
}

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export function chatMessages(input: Record<string, unknown>, market: readonly object[] = []) {
  const question = text(input.question, limits.question);
  if (!question) throw new ChatInputError("Escreva uma pergunta.");
  const context = text(input.context, limits.context);
  const history: ChatTurn[] = (Array.isArray(input.history) ? input.history : [])
    .filter((turn): turn is ChatTurn => (turn?.role === "user" || turn?.role === "assistant") && typeof turn.content === "string")
    .slice(-limits.history)
    .map(({ role, content }) => ({ role, content: content.slice(0, limits.message) }));
  const policy = input.proposal === true ? systemPrompt + "\n" + proposalPrompt : systemPrompt;
  return [
    { role: "system", content: policy },
    ...history,
    { role: "user", content: context || market.length ? JSON.stringify({ app: context, market, question }) : question },
  ];
}

/** The daily free allocation of Workers AI ran out (error 4006). */
export const quotaExceeded = (error: unknown) =>
  /4006|daily free allocation|neurons/i.test(error instanceof Error ? error.message : String(error));

/** Turns the Workers AI event stream (`data: {"response": "..."}`) into plain text chunks. */
export function textStream(events: ReadableStream<Uint8Array>, report?: (usage: unknown) => void) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let usage: unknown;
  const emit = (line: string, controller: TransformStreamDefaultController<Uint8Array>) => {
    const data = line.match(/^data:\s?(.*)$/)?.[1];
    if (!data || data === "[DONE]") return;
    try {
      const event = JSON.parse(data) as { response?: unknown; usage?: unknown };
      if (event.usage) usage = event.usage;
      const chunk = event.response;
      if (typeof chunk === "string" && chunk) controller.enqueue(encoder.encode(chunk));
    } catch {
      // A malformed event only loses that piece of text.
    }
  };
  return events.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        pending += decoder.decode(bytes, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) emit(line.trim(), controller);
      },
      flush(controller) {
      emit((pending + decoder.decode()).trim(), controller);
      report?.(usage);
      },
    }),
  );
}

export async function answer(ai: Ai, input: Record<string, unknown>, options: {
  marketToken?: string;
  fetchMarket?: typeof fetch;
  metrics?: (sample: { inputChars: number; marketAssets: number; elapsedMs: number; promptTokens?: number; completionTokens?: number }) => void;
} = {}) {
  const startedAt = Date.now();
  let messages = chatMessages(input);
  const previousQuestion = messages.slice(1, -1).findLast((turn) => turn.role === "user")?.content;
  const market = input.proposal === true ? [] : await investmentMarket(
    text(input.question, limits.question), previousQuestion, options.marketToken, options.fetchMarket,
    Array.isArray(input.marketSymbols) ? input.marketSymbols.slice(0, 3) : [],
  );
  const headers = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  const quote = directQuote(text(input.question, limits.question), market);
  if (quote) {
    options.metrics?.({ inputChars: 0, marketAssets: market.length, elapsedMs: Date.now() - startedAt,
      promptTokens: 0, completionTokens: 0 });
    return new Response(quote, { headers });
  }
  if (market.length) messages = chatMessages(input, market);
  const report = (usage?: unknown) => {
    const value = usage as { prompt_tokens?: unknown; completion_tokens?: unknown } | undefined;
    options.metrics?.({
      inputChars: messages.reduce((sum, message) => sum + message.content.length, 0),
      marketAssets: market.length, elapsedMs: Date.now() - startedAt,
      promptTokens: typeof value?.prompt_tokens === "number" ? value.prompt_tokens : undefined,
      completionTokens: typeof value?.completion_tokens === "number" ? value.completion_tokens : undefined,
    });
  };
  const result = await ai.run(aiModel, {
    messages, stream: true, max_tokens: market.length || input.proposal === true ? 650 : 400, temperature: 0.2,
  });
  if (result instanceof ReadableStream) {
    return new Response(textStream(result, report), { headers });
  }
  const whole = result as { response?: unknown; usage?: unknown };
  report(whole?.usage);
  return new Response(typeof whole?.response === "string" ? whole.response : "", { headers });
}
