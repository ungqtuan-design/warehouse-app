"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { vietnamToday, formatOutboundDate } from "@/lib/outbound-date";
import { correctReturn, lookupReturns, createInboundBatchAction } from "@/app/actions/warehouse";
import { ActionToast, primaryActionButtonClass, secondaryActionButtonClass, type ActionNotice } from "@/components/action-feedback";
import { idleFormActionState } from "@/lib/action-state";

type InboundProductOption = {
  id: string;
  sku: string;
  name: string;
  supplierName: string;
};

type InboundBatchText = {
  product: string;
  supplier: string;
  quantity: string;
  note: string;
  actions: string;
  addRow: string;
  remove: string;
  productLookupPlaceholder: string;
  selectProductFromList: string;
  submit: string;
  submitting: string;
  inboundSubmitSuccess: string;
  inboundSubmitError: string;
};

type InboundDraftRow = {
  id: string;
  kind:string;
  day:string;
  productQuery: string;
  productId: string;
  quantity: string;
  note: string;
};

function createRow(): InboundDraftRow {
  return {
    id: crypto.randomUUID(),
    kind:"", day:"", productQuery: "",
    productId: "",
    quantity: "",
    note: "",
  };
}

export function InboundBatchEditor({
  products,
  text,
}: {
  products: InboundProductOption[];
  text: InboundBatchText;
}) {
  const [key,setKey]=useState("");
  useEffect(()=>setKey(crypto.randomUUID()),[]);
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [rows, setRows] = useState<InboundDraftRow[]>([createRow()]);
  const [notice, setNotice] = useState<ActionNotice>(null);
  const [state, formAction, pending] = useActionState(createInboundBatchAction, idleFormActionState);

  const optionsByLookup = new Map<string, InboundProductOption>();

  for (const product of products) {
    optionsByLookup.set(`${product.sku} - ${product.name}`, product);
    optionsByLookup.set(product.sku, product);
    optionsByLookup.set(product.name, product);
  }

  const serializedLines = JSON.stringify(
    rows
      .filter((row) => row.productId && Number(row.quantity) > 0)
      .map((row) => ({
        kind:row.kind,day:row.day,productId: row.productId,
        quantity: Number(row.quantity),
        note: row.note.trim(),
      })),
  );

  const hasInvalidRow = rows.some((row) => !row.productId || !row.kind || (row.kind!=="supplier" && !row.day) || !Number.isInteger(Number(row.quantity)) || Number(row.quantity) <= 0);

  useEffect(() => {
    if (state.status === "success") {
      setKey(crypto.randomUUID());
      setRows([createRow()]);
      router.refresh();
      setNotice({ kind: "success", message: text.inboundSubmitSuccess });
      return;
    }

    if (state.status === "error") {
      setNotice({ kind: "error", message: state.message.includes(" ") ? state.message : text.inboundSubmitError });
    }
  }, [router, state, text.inboundSubmitError, text.inboundSubmitSuccess]);

  function syncRowProduct(rowId: string, nextQuery: string) {
    const matched = optionsByLookup.get(nextQuery.trim());

    setRows((current) => current.map((row) => row.id === rowId
      ? {
          ...row,
          productQuery: nextQuery,
          productId: matched?.id ?? "",
        }
      : row));
  }

  return (
    <>
    <form ref={formRef} action={formAction} onSubmit={e=>{
      const summary = rows.map(r=>r.productQuery+" • "+labels[r.kind]+" × "+r.quantity+(r.day?" • Xuất "+formatOutboundDate(r.day):"")).join("\n");
      if(pending || !window.confirm("Xác nhận nhập Kho Tổng\n"+summary+"\nKiểm tra ngày xuất trên tem trước khi xác nhận.")) e.preventDefault();
    }} className="grid gap-4">
      <input type="hidden" name="batchKey" value={key}/>
      <p className="text-sm text-slate-600">Chỉ nhập hàng còn bán được. Chọn ngày xuất gốc theo tem vận chuyển để giảm đúng giá vốn ngày bán.</p>
      <fieldset disabled={pending} className="min-w-0 grid gap-3">
      <input type="hidden" name="linesJson" value={serializedLines} />

      <div className="overflow-x-auto rounded-2xl border border-slate-200">
        <table className="w-full min-w-[1160px] divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">{text.product}</th>
              <th className="px-4 py-3 font-medium">{text.supplier}</th>
              <th className="px-4 py-3 font-medium">Loại nhập *</th><th className="p-3">Ngày xuất gốc *</th><th className="p-3">{text.quantity}</th>
              <th className="px-4 py-3 font-medium">{text.note}</th>
              <th className="px-4 py-3 font-medium">{text.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 bg-white">
            {rows.map((row, index) => {
              const matchedProduct = products.find((product) => product.id === row.productId) ?? null;

              function patch(values:Partial<InboundDraftRow>){
                setRows(old=>old.map(r=>r.id===row.id?{...r,...values}:r));
              }
              return (
                <tr key={row.id}>
                  <td className="px-4 py-3 align-top">
                    <input
                      value={row.productQuery}
                      onChange={(event) => syncRowProduct(row.id, event.target.value)}
                      list={`inbound-products-${index}`}
                      className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none transition focus:border-cyan-500"
                      placeholder={text.productLookupPlaceholder}
                    />
                    <datalist id={`inbound-products-${index}`}>
                      {products.map((product) => (
                        <option key={product.id} value={`${product.sku} - ${product.name}`}>
                          {product.supplierName}
                        </option>
                      ))}
                    </datalist>
                    {!matchedProduct ? <p className="mt-2 text-xs text-amber-700">{text.selectProductFromList}</p> : null}
                  </td>
                  <td className="px-4 py-3 align-top text-slate-600">
                    <div className="rounded-xl bg-slate-50 px-4 py-3">
                      <div className="font-medium text-slate-900">{matchedProduct?.supplierName ?? "-"}</div>
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <select className="rounded-xl border p-3" aria-label="Loại nhập" required value={row.kind}
                      onChange={e=>patch({kind:e.target.value,day:""})}>
                      <option value="">Chọn loại nhập</option>
                      {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}
                    </select>
                  </td>
                  <td className="p-3 align-top">
                    {row.kind && row.kind!=="supplier" ? <>
                      <input aria-label="Ngày xuất gốc" className="rounded-xl border p-3" type="date" required max={vietnamToday()} value={row.day}
                        onChange={e=>patch({day:e.target.value})}/>
                      {row.day && row.productId && <Capacity key={row.productId+row.day} row={row}/>}
                    </>:"—"}
                  </td>
                  <td className="p-3 align-top">
                    <input
                      type="number"
                      min="1"
                      value={row.quantity}
                      onChange={(event) => setRows((current) => current.map((entry) => entry.id === row.id ? { ...entry, quantity: event.target.value } : entry))}
                      className="w-28 rounded-xl border border-slate-300 px-4 py-3 outline-none transition focus:border-cyan-500"
                    />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <input
                      value={row.note}
                      onChange={(event) => setRows((current) => current.map((entry) => entry.id === row.id ? { ...entry, note: event.target.value } : entry))}
                      className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none transition focus:border-cyan-500"
                    />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <button
                      type="button"
                      onClick={() => setRows((current) => current.length === 1 ? [createRow()] : current.filter((entry) => entry.id !== row.id))}
                      className={secondaryActionButtonClass}
                    >
                      {text.remove}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={() => setRows((current) => [...current, createRow()])}
          className={secondaryActionButtonClass}
        >
          {text.addRow}
        </button>
        <button
          type="submit"
          disabled={!key || pending || rows.length === 0 || hasInvalidRow}
          className={primaryActionButtonClass}
        >
          {pending ? text.submitting : text.submit}
        </button>
      </div>
    </fieldset></form>
    <ActionToast notice={notice} onClose={() => setNotice(null)} />
    </>
  );
}

const labels:Record<string,string>={supplier:"Nhập NCC",hoan:"Hàng hoàn",tra:"Hàng trả"};
function Capacity({row}:{row:InboundDraftRow}){
  const [result,setResult]=useState<Awaited<ReturnType<typeof lookupReturns>>>();
  const {productId,day}=row;
  useEffect(()=>{
    let active=true;
    const timer=setTimeout(()=>lookupReturns(productId,day).then(value=>{if(active)setResult(value)}).catch(()=>{if(active)setResult(null)}),250);
    return ()=>{active=false;clearTimeout(timer)};
  },[productId,day]);
  return <p className="mt-2 text-xs max-w-48 text-slate-600" role="status">{result ?
    <>Xuất {result.gross} · Hoàn {result.hoan} · Trả {result.tra} · <b className={Number(row.quantity)>result.available?"text-red-700":"text-teal-700"}>Còn {result.available}</b>
    {result.legacy && <span className="block text-amber-800">Chưa tính hoàn/trả cũ thiếu ngày gốc. Kiểm tra trước khi nhập.</span>}</>
    :result===null?"Không tra được ngày xuất.":"Đang kiểm tra…"}</p>;
}

export function ReturnEditor({id,kind,day}:{id:string;kind:string;day:string}){
  const [state,action,pending]=useActionState(correctReturn,idleFormActionState);
  return <details><summary className="cursor-pointer font-medium text-teal-800">Sửa</summary>
    <form action={action} className="grid gap-2 py-2 min-w-48">
      <input type="hidden" name="id" value={id}/>
      <input type="hidden" name="previousKind" value={kind}/>
      <input type="hidden" name="previousDay" value={day}/>
      <select name="kind" aria-label="Loại hoàn/trả" defaultValue={kind}><option value="hoan">Hàng hoàn</option><option value="tra">Hàng trả</option></select>
      <input required type="date" name="day" aria-label="Ngày xuất gốc" defaultValue={day} max={vietnamToday()}/>
      <input required name="reason" placeholder="Lý do sửa" className="border p-2"/>
      <button disabled={pending} className={primaryActionButtonClass}>Lưu đối soát</button>
      <span role="status">{state.message}</span>
    </form></details>;
}
