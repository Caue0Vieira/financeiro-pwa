import { useState } from "react";
import type { FinanceService } from "../../contracts";
import { todayInSaoPaulo } from "../../date";
import { money } from "../format";
import { markReviewSeen, reviewDay, reviewSeen, reviewWeek, weekHistoryFrom, weekReview } from "../insights/week";
import { useEntries } from "../useEntries";
import { Amount } from "./Amount";
import { Icon } from "./common";
import { Difference } from "./Difference";

/** Home highlight from Sunday to Tuesday, until the review is opened or dismissed. */
export function ReviewCard({ entries, revision, onOpen }: {
  entries: FinanceService["entries"];
  revision: unknown;
  onOpen: () => void;
}) {
  const today = todayInSaoPaulo();
  const { end } = reviewWeek(today);
  const [dismissed, setDismissed] = useState(false);
  const wanted = reviewDay(today) && !dismissed && !reviewSeen(end);
  const read = useEntries(entries, wanted ? weekHistoryFrom(end) : undefined, end, revision);
  const review = wanted && read.entries ? weekReview(read.entries, end) : undefined;
  // Nothing to tell (or not read): the Home stays as it was.
  if (!review?.spentAnything) return null;
  return (
    <section className="panel summary-card evo-in" aria-labelledby="review-card">
      <header className="panel-head">
        <div>
          <p className="evo-kicker">Revisão da semana</p>
          <h2 id="review-card">Saíram <Amount text={money(review.total)} /></h2>
        </div>
        <button type="button" className="icon-button evo-tap" aria-label="Dispensar revisão" onClick={() => { markReviewSeen(end); setDismissed(true); }}>
          <Icon name="close" size={17} />
        </button>
      </header>
      {review.difference !== null && (
        <p><Difference value={review.difference} less="a menos que o normal" more="a mais que o normal" /></p>
      )}
      <button type="button" className="text-button evo-link" onClick={onOpen}>
        Ver a revisão <Icon name="chevronRight" size={15} />
      </button>
    </section>
  );
}
