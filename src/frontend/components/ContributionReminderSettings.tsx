import { useEffect, useId, useState, type FormEvent } from "react";
import type { ContributionReminder, ContributionReminders } from "../../contracts";
import { useOnline } from "../useOnline";
import { Field } from "./Field";
import { Overlay } from "./Overlay";
import { Select } from "./Select";

const ruleLabel = (day: number | null) => (day ? `Todo dia ${day}` : "Primeira segunda-feira do mês");

/** Profile → Notificações: "Dia de aporte", the account's monthly reminder to invest. */
export function ContributionReminderSettings({
  reminders,
  showNotice,
}: {
  reminders: ContributionReminders;
  showNotice: (message: string, kind?: "success" | "error") => void;
}) {
  const [reminder, setReminder] = useState<ContributionReminder | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fixed, setFixed] = useState(false);
  const online = useOnline();
  const switchId = useId();
  const detailId = useId();

  // Nothing shows while loading, offline at first or before the server has the table.
  useEffect(() => {
    let active = true;
    reminders.load().then((loaded) => { if (active) setReminder(loaded); }).catch(() => {});
    return () => {
      active = false;
    };
  }, [reminders, online]);

  if (!reminder) return null;

  const edit = () => {
    setFixed(reminder.day !== null);
    setEditing(true);
  };

  async function save(next: ContributionReminder, message: string) {
    setBusy(true);
    try {
      await reminders.save(next);
      setReminder(next);
      setEditing(false);
      showNotice(message);
    } catch {
      showNotice("Não foi possível salvar o dia de aporte. Tente de novo.", "error");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void save(
      { enabled: true, day: fixed ? Number(form.get("day")) : null, note: String(form.get("note")).trim() },
      "Dia de aporte salvo.",
    );
  }

  return (
    <div className="contribution">
      <div className="switch-row">
        <label htmlFor={switchId}>
          <strong>Dia de aporte</strong>
          <small id={detailId}>
            {reminder.enabled ? `${ruleLabel(reminder.day)}, às 9h.` : "Um lembrete por mês para investir."}
          </small>
        </label>
        {reminder.enabled && (
          <button type="button" className="text-button" disabled={!online} onClick={edit} aria-label="Ajustar o dia de aporte">
            Ajustar
          </button>
        )}
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          className="switch"
          aria-describedby={detailId}
          checked={reminder.enabled}
          disabled={busy || !online}
          // Turning on asks for the rule first; it stays off until saved.
          onChange={(event) => (event.target.checked ? edit() : void save({ ...reminder, enabled: false }, "Dia de aporte desligado."))}
        />
      </div>
      {editing && (
        <Overlay title="Dia de aporte" onClose={() => { if (!busy) setEditing(false); }}>
          <form onSubmit={submit}>
            <div className="form-grid">
              <Field label="Quando avisar" full>
                <Select value={fixed ? "day" : "monday"} onChange={(event) => setFixed(event.target.value === "day")}>
                  <option value="monday">Primeira segunda-feira do mês (sugestão)</option>
                  <option value="day">Dia fixo</option>
                </Select>
              </Field>
              {fixed && (
                <Field label="Dia do mês" name="day" type="number" min={1} max={31} step={1} defaultValue={reminder.day ?? 5} required full />
              )}
              <Field label="Seu plano (opcional)" name="note" maxLength={140} defaultValue={reminder.note} placeholder="Ex.: reserva primeiro" full />
            </div>
            <p className="subtle contribution-hint">
              Às 9h de Brasília{fixed ? "; em mês mais curto, no último dia" : ""}. A notificação não mostra valores nem o seu texto.
              Para chegar no celular, ative as notificações no aparelho.
            </p>
            <div className="form-actions">
              <button className="button" disabled={busy || !online}>
                {busy ? "Salvando…" : "Salvar"}
              </button>
            </div>
          </form>
        </Overlay>
      )}
    </div>
  );
}
