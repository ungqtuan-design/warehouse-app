import { formatOutboundDate } from "@/lib/outbound-date";
import { ReturnEditor, InboundBatchEditor } from "@/components/inbound-batch-editor";
import { requireUser } from "@/lib/auth";
import { LocalDateTime } from "@/components/local-date-time";
import { formatNumber } from "@/lib/format";
import { uiText as text } from "@/lib/ui";
import { getInboundProductOptions, getInboundRows } from "@/lib/warehouse-data";

export default async function InboundPage() {
  const user=await requireUser();

  const [inboundRows, products] = await Promise.all([getInboundRows(), getInboundProductOptions()]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div>
        <p className="text-sm font-medium text-slate-500">{text.addInboundBatch}</p>
        <h1 className="mt-1 text-xl font-semibold text-slate-950">{text.multiLineForm}</h1>
      </div>

      <div className="mt-5">
        <InboundBatchEditor products={products} text={text} />
      </div>

      <div className="mt-8">
        <div>
          <p className="text-sm font-medium text-slate-500">{text.inboundReceiving}</p>
          <h2 className="mt-1 text-lg font-semibold text-slate-950">{text.inboundHistory}</h2>
        </div>

        <div className="mt-4 overflow-x-auto rounded-2xl border border-slate-200">
          <table className="min-w-[760px] divide-y divide-slate-200 text-left text-sm lg:min-w-full">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">{text.product}</th>
                <th className="px-4 py-3 font-medium">{text.supplier}</th>
                <th className="px-4 py-3 font-medium">Loại nhập</th><th>Ngày xuất gốc</th><th>{text.quantity}</th>
                <th className="px-4 py-3 font-medium">{text.note}</th>
                <th className="px-4 py-3 font-medium">Thời điểm nhập (giờ thiết bị)</th><th>Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {inboundRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500">
                    {text.noInboundRows}
                  </td>
                </tr>
              ) : inboundRows.map((line) => (
                <tr key={line.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{line.product}</td>
                  <td className="px-4 py-3 text-slate-600">{line.supplier}</td><td>{line.kind==="hoan"?"Hàng hoàn":line.kind==="tra"?"Hàng trả":line.kind==="supplier"?"Nhập NCC":"Dữ liệu cũ"}</td><td>{line.day?formatOutboundDate(line.day):"—"}</td>
                  <td className="px-4 py-3 text-slate-700">{formatNumber(line.quantity)}</td>
                  <td className="px-4 py-3 text-slate-600">{line.note}</td>
                  <td className="px-4 py-3 text-slate-600"><LocalDateTime iso={line.createdAt} /></td><td>{user.role==="ADMIN" && line.day && line.kind && <ReturnEditor id={line.id} kind={line.kind} day={line.day}/>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
