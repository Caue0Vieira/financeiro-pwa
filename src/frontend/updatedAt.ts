const zone = "America/Sao_Paulo";
const day = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, day: "2-digit", month: "2-digit" });
const time = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, hour: "2-digit", minute: "2-digit" });

/** "às 14:02" for today, "em 28/12 às 14:02" otherwise (days in São Paulo). */
export function updatedAtLabel(at: number, now = Date.now()) {
  const hour = `às ${time.format(at)}`;
  return day.format(at) === day.format(now) && Math.abs(now - at) < 86_400_000 ? hour : `em ${day.format(at)} ${hour}`;
}
