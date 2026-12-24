import { brandName } from "../brand";
import { Brand, Icon } from "../components/common";
import { WelcomeNix } from "../nix/scenes/WelcomeNix";
import "./welcome.css";

/** `leaving`: after the tap it stays only as a picture over the login, while he hops and it fades. */
export default function Welcome({ onContinue, leaving = false }: { onContinue?: () => void; leaving?: boolean }) {
  return (
    <main className={`welcome-page${leaving ? " is-leaving" : ""}`} aria-hidden={leaving || undefined} inert={leaving}>
      <div className="welcome-content">
        <div className="welcome-copy">
          <Brand />
          <h1>Suas finanças, com clareza.</h1>
          <p>Acompanhe seus gastos, planeje o mês e organize suas metas.</p>
        </div>
        <button className="button welcome-start" onClick={onContinue}>
          <WelcomeNix leaving={leaving} />
          Entrar no {brandName} <Icon name="arrowRight" size={19} />
        </button>
      </div>
    </main>
  );
}
