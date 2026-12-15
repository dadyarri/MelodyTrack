import type { ServiceCatalogueEntry } from "@/entities/catalogues/model/catalogues";
import { PaperBadge } from "@/shared/ui/paper";
import styles from "./service-price-history.module.css";

const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});

export function ServicePriceHistory({ entry, now }: { entry: ServiceCatalogueEntry; now: number }) {
  const prices = [...entry.prices].sort(
    (a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom),
  );
  const current = prices.find((price) => Date.parse(price.effectiveFrom) <= now);

  return (
    <div className={styles.history}>
      <section className={styles.current} aria-label="Действующая цена">
        <span className={styles.caption}>Действующая цена</span>
        <strong className={styles.amount}>
          {current ? money.format(current.amount) : "Не назначена"}
        </strong>
        {current ? (
          <span className={styles.caption}>
            за {entry.durationMinutes} мин · с {dateTime.format(new Date(current.effectiveFrom))}{" "}
            МСК
          </span>
        ) : null}
      </section>
      {prices.length ? (
        <section>
          <h2 className={styles.heading}>
            Изменения цены <span>· МСК</span>
          </h2>
          <ol className={styles.timeline} aria-label="История цен">
            {prices.map((price, index) => {
              const future = Date.parse(price.effectiveFrom) > now;
              const active = price === current;
              const end = prices[index - 1];
              return (
                <li
                  key={price.effectiveFrom}
                  className={`${styles.item}${active ? ` ${styles.active}` : ""}`}
                >
                  <div className={styles.row}>
                    <strong>{money.format(price.amount)}</strong>
                    {future ? (
                      <PaperBadge icon="clock" tone="muted">
                        Запланирована
                      </PaperBadge>
                    ) : active ? (
                      <PaperBadge icon="check">Действует</PaperBadge>
                    ) : null}
                  </div>
                  <div className={styles.period}>
                    <span>
                      С{" "}
                      <time dateTime={price.effectiveFrom}>
                        {dateTime.format(new Date(price.effectiveFrom))}
                      </time>
                    </span>
                    {end ? (
                      <span>
                        до{" "}
                        <time dateTime={end.effectiveFrom}>
                          {dateTime.format(new Date(end.effectiveFrom))}
                        </time>
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ) : (
        <p className={styles.empty}>Цены пока не назначены</p>
      )}
    </div>
  );
}
