import Link from "next/link";

import { requireUser } from "@/lib/auth";
import { formatNumber } from "@/lib/format";
import { uiText as text } from "@/lib/ui";
import { formatAccountingMoney, formatInventorySnapshotTime, getCurrentInventoryValuation, getWarehouseAccountingReport, parseAccountingFilters, type AccountingParams, type AccountingFilters } from "@/lib/warehouse-accounting";

function AccountingTabs({ mode, from, to, flow, returnKind = "all" }: {
  mode: AccountingFilters["mode"] | "inventory";
} & Partial<Pick<AccountingFilters, "from" | "to" | "flow" | "returnKind">>) {
  return <nav aria-label={text.warehouseAccounting} className="mt-5 flex flex-wrap gap-2">
    {(["outbound", "inbound", "returns", "inventory"] as const).map((tab) => (
      <Link key={tab} prefetch={false} aria-current={mode === tab ? "page" : undefined}
        href={`/warehouse-accounting?${new URLSearchParams({ mode: tab,
          ...(tab === "inventory" ? {} : {
            ...(from && to ? { from, to } : {}),
            flow: tab === "returns" ? "RETURNS" : flow === "TRANSFER" ? flow : tab === "inbound" ? "MANUFACTURER_IN" : "CUSTOMER_OUT",
            ...(tab === "returns" ? { returnKind } : {}),
          }) })}`}
        className={`rounded-full px-4 py-2 text-sm font-semibold ${mode === tab ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-50"}`}>
        {tab === "inventory" ? text.accountingInventory : tab === "returns" ? text.accountingReturns : tab === "outbound" ? text.accountingOutbound : text.accountingInbound}
      </Link>
    ))}
  </nav>;
}

function InventoryValuationReport({ report }: { report: Awaited<ReturnType<typeof getCurrentInventoryValuation>> }) {
  const headers = [text.sku, text.product, text.khoTong, text.khoLe, text.accountingTotalQuantity,
    text.accountingCurrentCost, text.accountingMainValue, text.accountingRetailValue, text.accountingTotalValue];
  return <div className="grid min-w-0 gap-6">
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <h1 className="text-2xl font-semibold text-slate-950">{text.warehouseAccounting}</h1>
      <p className="mt-2 text-sm text-slate-600">{text.accountingInventoryCostNote}</p>
      <AccountingTabs mode="inventory" />
      <h2 className="mt-5 text-lg font-semibold text-slate-950">{text.accountingInventory}</h2>
      <p className="mt-2 text-sm text-slate-600">{text.accountingInventorySnapshotNote}</p>
      <p className="mt-2 text-sm text-slate-500">{text.accountingSnapshotTime}: <time dateTime={report.snapshotAt}>{formatInventorySnapshotTime(report.snapshotAt)}</time> (UTC+07)</p>
      {report.missingCostSkus > 0 && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{text.accountingMissingCostNote}</p>}
    </section>
    <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={text.accountingInventory}>
      {[
        { label: text.accountingMainValue, value: formatAccountingMoney(report.mainValue) },
        { label: text.accountingRetailValue, value: formatAccountingMoney(report.retailValue) },
        { label: text.accountingInventoryValue, value: formatAccountingMoney(report.totalValue) },
        { label: text.accountingMissingCost, value: formatNumber(report.missingCostSkus) },
      ].map((card) => <article key={card.label} aria-label={card.label} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-medium text-slate-600">{card.label}</h2>
        <p className="mt-3 break-words text-2xl font-semibold text-slate-950">{card.value}</p>
      </article>)}
    </section>
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="mb-4 flex justify-end">
        <a download href="/api/export/warehouse-accounting?mode=inventory" className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-semibold text-white">{text.accountingExport}</a>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200">
        <table className="w-full min-w-[1150px] divide-y divide-slate-200 text-left text-sm">
          <caption className="sr-only">{text.accountingInventory}</caption>
          <thead className="bg-slate-50 text-slate-500"><tr>{headers.map((label, index) => (
            <th key={label} scope="col" className={`px-4 py-3 font-medium ${index >= 2 ? "text-right" : ""}`}>{label}</th>
          ))}</tr></thead>
          <tbody className="divide-y divide-slate-200 bg-white">
            {report.rows.length === 0 ? <tr><td colSpan={headers.length} className="px-4 py-10 text-center text-slate-500">{text.accountingInventoryEmpty}</td></tr>
              : report.rows.map((row) => <tr key={row.id}>
                <td className="px-4 py-3 font-medium text-slate-900">{row.sku}</td>
                <td className="px-4 py-3 text-slate-900">{row.name}</td>
                {[row.mainQty, row.retailQty, row.totalQty].map((quantity, index) => (
                  <td key={index} className={`px-4 py-3 text-right tabular-nums ${quantity < 0 ? "font-semibold text-rose-700" : "text-slate-600"}`}>{formatNumber(quantity)}</td>
                ))}
                {[row.costPrice, row.mainValue, row.retailValue, row.totalValue].map((value, index) => (
                  <td key={index} className={`whitespace-nowrap px-4 py-3 text-right tabular-nums ${index === 3 ? "font-semibold text-slate-950" : "text-slate-600"}`}>{formatAccountingMoney(value)}</td>
                ))}
              </tr>)}
          </tbody>
        </table>
      </div>
    </section>
  </div>;
}

export default async function WarehouseAccountingPage({ searchParams }: { searchParams: Promise<AccountingParams> }) {
  await requireUser();
  const params = await searchParams;
  if (params.mode === "inventory") {
    return <InventoryValuationReport report={await getCurrentInventoryValuation()} />;
  }
  const report = await getWarehouseAccountingReport(params);
  const defaults = parseAccountingFilters({});
  if (!defaults.ok) throw new Error("Invalid current date");
  const filters = report.ok ? report.filters : defaults.filters;
  const mode = report.ok ? filters.mode : params.mode === "returns" ? "returns" : params.mode === "inbound" ? "inbound" : "outbound";
  const from = typeof params.from === "string" ? params.from : filters.from;
  const to = typeof params.to === "string" ? params.to : filters.to;
  const flow = report.ok ? filters.flow : mode === "returns" ? "RETURNS" : mode === "inbound" ? "MANUFACTURER_IN" : "CUSTOMER_OUT";
  const isNet = flow === "CUSTOMER_OUT";
  const isReturns = mode === "returns";
  const returnKind = report.ok ? filters.returnKind : "all";
  const tableHeaders = report.ok && (filters.daily||filters.detail)?report.breakdownHeaders:isNet
    ? [text.sku, text.product, text.accountingGrossQuantityShort, "SL hoàn","SL trả", text.accountingNetQuantityShort,
      text.accountingCurrentCost, text.accountingGrossValue, text.accountingReturnValue, text.accountingNetValue]
    : isReturns
      ? [text.sku, text.product, text.accountingHoan, text.accountingTra, text.accountingTotalReturns, text.accountingCurrentCost, text.accountingReturnValue]
      : [text.sku, text.product, text.quantity, text.accountingCurrentCost, text.accountingTotalValue];
  const control = "mt-2 block w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900";

  return (
    <div className="grid min-w-0 gap-6">
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <h1 className="text-2xl font-semibold text-slate-950">{text.warehouseAccounting}</h1>
        <p className="mt-2 text-sm text-slate-600">{text.accountingCostNote}</p>
        <AccountingTabs mode={mode} from={from} to={to} flow={flow} returnKind={returnKind} />
        <form key={JSON.stringify(params)} action="/warehouse-accounting" method="get" className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_auto] xl:items-end">
          <input type="hidden" name="mode" value={mode} />
          {isReturns ? <>
            <input type="hidden" name="flow" value="RETURNS" />
            <label className="min-w-0 text-sm text-slate-600">{text.accountingReturnKind}
              <select key={returnKind} name="returnKind" defaultValue={returnKind} className={control}>
                <option value="all">{text.accountingReturnAll}</option>
                <option value="hoan">{text.accountingHoan}</option>
                <option value="tra">{text.accountingTra}</option>
              </select>
            </label>
          </> : <label className="min-w-0 text-sm text-slate-600">{text.accountingFlow}
            <select key={`${mode}-${flow}`} name="flow" defaultValue={flow} className={control}>
              {mode === "outbound"
                ? <option value="CUSTOMER_OUT">{text.accountingCustomerFlow}</option>
                : <option value="MANUFACTURER_IN">{text.accountingSupplierFlow}</option>}
              <option value="TRANSFER">{text.accountingTransferFlow}</option>
            </select>
          </label>}
          <label className="min-w-0 text-sm text-slate-600">{text.accountingFrom}
            <input key={`from-${from}`} type="date" name="from" required defaultValue={from} className={`${control} [color-scheme:light]`} aria-describedby="accounting-date-hint" />
          </label>
          <label className="min-w-0 text-sm text-slate-600">{text.accountingTo}
            <input key={`to-${to}`} type="date" name="to" required defaultValue={to} className={`${control} [color-scheme:light]`} aria-describedby="accounting-date-hint" />
          </label>
          {(isNet || isReturns) && <fieldset className="flex flex-wrap gap-4 text-sm sm:col-span-2">
            <legend className="mb-2 text-slate-500">Hiển thị</legend>
            <label><input type="radio" name="view" value="product" defaultChecked={!filters.daily&&!filters.detail}/> Theo sản phẩm</label>
            <label><input type="radio" name="view" value={isNet?"daily":"detail"} defaultChecked={filters.daily||filters.detail}/> {isNet?"Theo ngày":"Chi tiết từng phiếu"}</label>
            {isReturns && <>
              <label><input type="radio" name="basis" value="receipt" defaultChecked={!filters.saleBasis}/> Theo ngày nhập</label>
              <label><input type="radio" name="basis" value="sale" defaultChecked={filters.saleBasis}/> Theo ngày xuất gốc</label>
            </>}
          </fieldset>}
          {isNet && <label className="text-sm text-slate-600">Lọc SKU<input name="sku" defaultValue={filters.sku} placeholder="Tất cả SKU" className={control}/></label>}
          <button type="submit" className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-semibold text-white">{text.accountingApply}</button>
        </form>
        <p id="accounting-date-hint" className="mt-3 text-sm text-slate-500">{text.accountingDateHint}</p>
        {(isNet || flow === "TRANSFER") && <p className="mt-3 text-sm text-slate-600">{text.accountingOutboundDateNote}</p>}
        {report.ok && report.undatedTransactionCount > 0 && <p role="alert" className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Có {formatNumber(report.undatedTransactionCount)} {text.accountingUndatedWarning}
        </p>}
        {isNet && <p className="mt-3 text-sm text-slate-600">{text.accountingNetNote}</p>}
        {(isNet || isReturns) && <p className="mt-2 text-sm text-slate-500">{text.accountingPeriodNote}</p>}
        {flow === "MANUFACTURER_IN" && <p className="mt-3 text-sm text-slate-500">{text.accountingSupplierNote}</p>}
        {!report.ok && <p role="alert" className="mt-4 rounded-xl border border-slate-300 bg-rose-50 p-4 text-sm text-slate-900">{text[report.error]}</p>}
      </section>
      {report.ok && <>
        {isNet ? <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={text.warehouseAccounting}>
          {[
            { label: text.accountingGross, quantity: report.totalGrossQuantity, value: report.totalGrossValue },
            {label:text.accountingHoan,quantity:report.totalHoanQuantity,value:report.totalHoanValue},
            {label:text.accountingTra,quantity:report.totalTraQuantity,value:report.totalTraValue},
            { label: text.accountingNet, quantity: report.totalNetQuantity, value: report.totalNetValue, net: true },
          ].map((card) => (
            <article key={card.label} aria-label={card.label}
              className={`min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${card.net ? "ring-2 ring-emerald-600" : ""}`}>
              <h2 className="font-semibold text-slate-950">{card.label}</h2>
              <dl className="mt-3 space-y-2">
                <div><dt className="text-sm text-slate-500">{text.quantity}</dt>
                  <dd className="break-words text-2xl font-semibold text-slate-950">{formatNumber(card.quantity)}</dd></div>
                <div><dt className="text-sm text-slate-500">{text.accountingTotalValue}</dt>
                  <dd className="break-words text-xl font-semibold text-slate-950">{formatAccountingMoney(card.value)}</dd></div>
              </dl>
            </article>
          ))}
        </section> : <section className="grid gap-4 sm:grid-cols-2" aria-label={text.warehouseAccounting}>
          {[{ label: text.accountingTotalQuantity, value: formatNumber(report.totalQuantity) },
            { label: text.accountingTotalValue, value: formatAccountingMoney(report.totalValue) }].map((card) => (
            <article key={card.label} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm text-slate-500">{card.label}</p>
              <p className="mt-3 break-words text-3xl font-semibold text-slate-950">{card.value}</p>
            </article>
          ))}
        </section>}
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          {report.rows.some(r=>r.costPrice==="0.00") && <p role="alert" className="text-amber-800">Có sản phẩm chưa có giá vốn. Giá trị đang tính bằng 0.</p>}
          <div className="mb-4 flex justify-end">
            <a href={`/api/export/warehouse-accounting?${new URLSearchParams({
              mode: report.filters.mode, flow: report.filters.flow, from: report.filters.from, to: report.filters.to,
              ...(isReturns ? { returnKind: report.filters.returnKind } : {}),
              ...(filters.daily?{view:"daily"}:filters.detail?{view:"detail"}:{}),
              ...(filters.sku?{sku:filters.sku}:{}),
              ...(isReturns&&filters.saleBasis?{basis:"sale"}:{}),
            })}`} className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-semibold text-white">
              {text.accountingExport}
            </a>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-slate-200">
            <table className={`w-full divide-y divide-slate-200 text-left text-sm ${isNet ? "min-w-[1150px]" : isReturns ? "min-w-[900px]" : "min-w-[700px]"}`}>
              <caption className="sr-only">{text.warehouseAccounting}</caption>
              <thead className="bg-slate-50 text-slate-500"><tr>
                {tableHeaders.map((label, index) => (
                  <th key={label} scope="col" className={`px-4 py-3 font-medium ${index >= 2 ? "text-right" : ""}`}>{label}</th>
                ))}
              </tr></thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {report.rows.length === 0 ? <tr><td colSpan={tableHeaders.length} className="px-4 py-10 text-center text-slate-500">{text.accountingEmpty}</td></tr>
                  : filters.daily||filters.detail ? report.breakdown.map((row,i)=><tr key={i}>{Object.values(row).map((v,j)=>
                    <td className="px-4 py-3 whitespace-nowrap text-right" key={j}>{typeof v==="number"?formatNumber(v):
                      j>=(filters.daily?5:6)?formatAccountingMoney(v):j<(filters.daily?1:2)?v.split("-").reverse().join("/"):v}</td>)}</tr>)
                  : report.rows.map((row) => <tr key={row.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{row.sku}</td>
                    <td className="px-4 py-3 text-slate-900">{row.name}</td>
                    {isNet ? <>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.grossQuantity)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.hoanQuantity)}</td><td className="px-4 py-3 text-right">{formatNumber(row.traQuantity)}</td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-950">{formatNumber(row.netQuantity)}</td>
                    </> : isReturns ? <>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.hoanQuantity)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.traQuantity)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.returnQuantity)}</td>
                    </> : <td className="px-4 py-3 text-right tabular-nums text-slate-600">{formatNumber(row.quantity)}</td>}
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-600">{formatAccountingMoney(row.costPrice)}</td>
                    {isNet && <>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-600">{formatAccountingMoney(row.grossValue)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-600">{formatAccountingMoney(row.returnValue)}</td>
                    </>}
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-slate-950">{formatAccountingMoney(row.value)}</td>
                  </tr>)}
              </tbody>
            </table>
          </div>
        </section>
      </>}
    </div>
  );
}
