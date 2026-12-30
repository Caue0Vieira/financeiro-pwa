// O sininho e a lista de avisos: contagem, grupos por dia, horário, ícone e união das páginas. Dados fictícios.
import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetLastNotices, lastNoticesKey, readLastNotices, saveLastNotices } from "../backend/lastNotices.ts";
import { appendOlder, badgeText, bellLabel, firstShown, groupNotices, mergeNewest, noticeLook, noticeTime, touchNotice, withRead } from "./noticeList.ts";
import { sectionOf, tabOf } from "./sections.ts";
import { plainColor } from "./theme/themeColor.ts";

const today = "2026-12-30";
const notice = (id, createdAt, fields = {}) => ({ id: String(id), kind: "bill_due", title: `Aviso ${id}`, body: "", url: "/?abrir=commitments", createdAt, read: false, ...fields });

test("o sininho mostra a contagem até nove, 9+ depois, e nada em zero", () => {
  assert.deepEqual([0, 1, 9, 10, 250].map(badgeText), ["", "1", "9", "9+", "9+"]);
  assert.equal(bellLabel(0), "Notificações");
  assert.equal(bellLabel(1), "Notificações, 1 não lida");
  assert.equal(bellLabel(12), "Notificações, 12 não lidas");
});

test("os grupos seguem o dia de São Paulo, não o do servidor", () => {
  const items = [
    notice(5, "2026-12-31T02:30:00Z"), // 23:30 do dia 30
    notice(4, "2026-12-30T02:30:00Z"), // 23:30 do dia 29
    notice(3, "2026-12-24T12:00:00Z"),
    notice(2, "2026-12-24T02:00:00Z"), // 23:00 do dia 23: fora dos sete dias
    notice(1, "2025-12-30T12:00:00Z"),
  ];
  assert.deepEqual(groupNotices(items, today).map(({ title, items: list }) => [title, list.map(({ id }) => id).join()]),
    [["Hoje", "5"], ["Ontem", "4"], ["Esta semana", "3"], ["Antes", "2,1"]]);
});

test("horário: hora hoje e ontem, dia da semana nos últimos dias, dd/mm antes", () => {
  assert.equal(noticeTime("2026-12-30T12:00:00Z", today), "09:00");
  assert.equal(noticeTime("2026-12-30T03:05:00Z", today), "00:05");
  assert.equal(noticeTime("2026-12-29T17:30:00Z", today), "14:30");
  assert.equal(noticeTime("2026-12-26T12:00:00Z", today), "sábado");
  assert.equal(noticeTime("2026-12-25T12:00:00Z", today), "sexta");
  assert.equal(noticeTime("2026-12-02T12:00:00Z", today), "02/12");
});

test("cada tipo tem o seu ícone; orçamento ultrapassado fica vermelho e tipo desconhecido usa o sino", () => {
  assert.deepEqual(noticeLook({ kind: "contribution_day", title: "Dia de aporte" }), { icon: "coins" });
  assert.deepEqual(noticeLook({ kind: "bank_stopped", title: "" }), { icon: "bank", tone: "bad" });
  assert.equal(noticeLook({ kind: "budget", title: "Alimentação: 80% do limite" }).tone, "warn");
  assert.equal(noticeLook({ kind: "budget", title: "Alimentação: limite ultrapassado" }).tone, "bad");
  assert.deepEqual(noticeLook({ kind: "tipo_novo", title: "" }), { icon: "bell", tone: "calm" });
});

test("reler a primeira página guarda os anteriores já abertos e o que foi lido aqui", () => {
  const at = "2026-12-30T12:00:00Z";
  const inHand = [notice(4, at, { read: true }), notice(3, at), notice(2, at), notice(1, at)];
  const merged = mergeNewest(inHand, [notice(5, at), notice(4, at), notice(3, at)]);
  assert.deepEqual(merged.items.map(({ id, read }) => `${id}${read ? "l" : ""}`), ["5", "4l", "3", "2", "1"]);
  assert.equal(merged.keptOlder, true);
  // Sem ponto em comum ficaria um buraco no meio: vale só o que o servidor mandou.
  assert.deepEqual(mergeNewest(inHand, [notice(9, at), notice(8, at)]), { items: [notice(9, at), notice(8, at)], keptOlder: false });
  assert.deepEqual(mergeNewest(inHand, []), { items: [], keptOlder: false });
});

test("ver mais não repete aviso, e marcar não toca nos outros", () => {
  const at = "2026-12-30T12:00:00Z";
  assert.deepEqual(appendOlder([notice(3, at), notice(2, at)], [notice(2, at), notice(1, at)]).map(({ id }) => id), ["3", "2", "1"]);
  const marked = withRead([notice(3, at), notice(2, at)], new Set(["3"]), true);
  assert.deepEqual(marked.map(({ read }) => read), [true, false]);
  assert.deepEqual(withRead(marked, new Set(["3"]), false).map(({ read }) => read), [false, false]);
});

test("aviso de vários: reler não repete o que ganhou mais um, e só fica lido se todos foram lidos aqui", () => {
  const at = "2026-12-30T12:00:00Z";
  const joined = (id, ids, fields) => notice(id, at, { kind: "investment_silent", ids, ...fields });
  const inHand = [notice(8, at), joined(7, ["7", "6", "5"], { read: true }), notice(4, at), notice(3, at)];
  // O servidor respondeu antes de saber que os três foram lidos.
  assert.equal(mergeNewest(inHand, [notice(8, at), joined(7, ["7", "6", "5"])]).items[1].read, true);
  // Entrou o 9: o grupo mudou de lugar, está não lido e o antigo sai.
  const merged = mergeNewest(inHand, [joined(9, ["9", "7", "6", "5"]), notice(8, at)]).items;
  assert.deepEqual(merged.map(({ id, read }) => `${id}${read ? "l" : ""}`), ["9", "8", "4", "3"]);
  assert.deepEqual(appendOlder(inHand, [notice(5, at), notice(2, at)]).map(({ id }) => id), ["8", "7", "4", "3", "2"]);
});

test("tocar abre e marca; destino que esta versão não conhece não marca e avisa", () => {
  const touch = (known) => {
    const did = [];
    touchNotice(notice(1, "2026-12-30T12:00:00Z", { url: "/?abrir=tela-nova" }), {
      open: (url) => { did.push(`abrir ${url}`); return known; }, markRead: async () => { did.push("lido"); }, unknown: () => did.push("aviso"),
    });
    return did;
  };
  assert.deepEqual(touch(true), ["abrir /?abrir=tela-nova", "lido"]);
  assert.deepEqual(touch(false), ["abrir /?abrir=tela-nova", "aviso"]);
});

test("a lista abre nos últimos sete dias; sem nada recente, mostra os últimos", () => {
  const recent = [notice(3, "2026-12-30T12:00:00Z"), notice(2, "2026-12-24T12:00:00Z"), notice(1, "2026-12-01T12:00:00Z")];
  assert.equal(firstShown(recent, today), 2);
  assert.equal(firstShown(recent.slice(2), today), 1);
  assert.equal(firstShown([], today), 0);
});

test("Notificações acende Início e as configurações acendem Perfil", () => {
  assert.equal(tabOf("notifications"), "home");
  assert.equal(tabOf("settings-alerts"), "profile");
  assert.equal(tabOf("commitments"), "commitments");
  assert.deepEqual(["notifications", "settings-alerts", "networth", "bill", "review", "commitment-detail", "goals"].map(sectionOf),
    ["home", "profile", "home", "cards", "analytics", "commitments", "goals"]);
});

test("a cor do topo vai em rgb, que todo navegador aceita", () => {
  assert.equal(plainColor("color(srgb 0.55 0.8509 0.7568)"), "rgb(140, 217, 193)");
  assert.equal(plainColor("rgb(237, 245, 240)"), "rgb(237, 245, 240)");
});

test("avisos guardados no aparelho: só da mesma conta, só a primeira página, e somem ao sair", () => {
  const map = new Map();
  const store = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: (key) => { map.delete(key); } };
  const many = Array.from({ length: 45 }, (_, index) => notice(45 - index, "2026-12-30T12:00:00Z"));
  saveLastNotices(store, "conta-a", many);
  assert.deepEqual(readLastNotices(store, "conta-a"), many.slice(0, 30));
  assert.equal(readLastNotices(store, "conta-b"), null);
  assert.equal(map.has(lastNoticesKey), false);
  saveLastNotices(store, "conta-a", many);
  forgetLastNotices(store);
  assert.equal(map.size, 0);
  map.set(lastNoticesKey, "{quebrado");
  assert.equal(readLastNotices(store, "conta-a"), null);
  assert.equal(readLastNotices(null, "conta-a"), null);
});
