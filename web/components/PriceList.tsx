import type { PriceList as PriceListData, PriceListRow } from "../lib/registry.ts";

function Rows({ rows, stacked = false }: { rows: PriceListRow[]; stacked?: boolean }) {
  return (
    <dl className={stacked ? "pricelist__rows pricelist__rows--stacked" : "pricelist__rows"}>
      {rows.map((r) => (
        <div className="pricelist__row" key={r.label}>
          <dt>{r.label}</dt>
          <dd>
            <span className={r.value === "included" ? "pricelist__value pricelist__value--free" : "pricelist__value"}>{r.value}</span>
            {r.note ? <span className="pricelist__note">{r.note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// A v2 rate card read like a fab's price list: the special offer, the price by quantity, what each option costs,
// and what the manufacturer takes. Every number here is in the published record; nothing is computed for display.
export function PriceList({ list }: { list: PriceListData }) {
  return (
    <>
      <div className="pricelist">
        {list.offer ? (
          <div className="pricelist__card pricelist__card--offer">
            <h3 className="pricelist__title">{list.offer.title}</h3>
            <Rows rows={list.offer.rows} />
          </div>
        ) : null}
        <div className="pricelist__card">
          <h3 className="pricelist__title">{list.offer ? "Otherwise, by quantity" : "Price by quantity"}</h3>
          <Rows rows={list.tiers} stacked />
        </div>
        {list.options.map((g) => (
          <div className="pricelist__card" key={g.group}>
            <h3 className="pricelist__title">{g.group}</h3>
            <Rows rows={g.rows} />
          </div>
        ))}
        <div className="pricelist__card">
          <h3 className="pricelist__title">What it takes</h3>
          <Rows rows={list.limits} />
        </div>
        {list.surcharges.length > 0 ? (
          <div className="pricelist__card">
            <h3 className="pricelist__title">Surcharges</h3>
            <Rows rows={list.surcharges} />
          </div>
        ) : null}
      </div>
      <p className="small muted">Options not listed are refused.</p>
    </>
  );
}
