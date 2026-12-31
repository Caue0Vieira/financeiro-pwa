import { money } from "../format";
import { Amount } from "./Amount";
import { Icon } from "./common";

/** "R$ 117,70 a menos que o normal", with the arrow saying the same without color. */
export function Difference({ value, less, more }: { value: number; less: string; more: string }) {
  return (
    <span className="evo-chip" data-kind={value > 0 ? "warn" : undefined}>
      <Icon name={value > 0 ? "arrowUp" : "arrowDown"} size={13} />
      <span><Amount text={money(Math.abs(value))} /> {value > 0 ? more : less}</span>
    </span>
  );
}
