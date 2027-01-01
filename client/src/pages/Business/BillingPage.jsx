import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { businessAPI } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import Badge from '../../components/ui/Badge';
import BillSheet from '../../components/business/BillSheet';
import { formatPaise } from '../../utils/helpers';
import {
  HiOutlinePlus, HiOutlinePrinter, HiOutlineXMark, HiOutlineArrowPath,
} from 'react-icons/hi2';

const inputClass = 'h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary';
const cardClass = 'bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5';
const METHODS = ['cash', 'upi', 'card', 'other'];

function printInvoice(bill, business) {
  const rows = (bill.items || []).map((i) => `<tr><td>${i.name}</td><td style="text-align:center">${i.qty}</td><td style="text-align:right">${formatPaise(i.unitPricePaise)}</td><td style="text-align:right">${formatPaise(i.amountPaise)}</td></tr>`).join('');
  const html = `<!doctype html><html><head><title>${bill.invoiceNo}</title>
    <style>body{font-family:Arial,sans-serif;padding:32px;color:#111}table{width:100%;border-collapse:collapse;margin:16px 0}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}.tot{text-align:right;line-height:1.7}</style></head>
    <body><h2>${business?.name || bill.businessName || 'Salon'}</h2>
    <p>Invoice <b>${bill.invoiceNo}</b> · ${new Date(bill.createdAt).toLocaleString('en-IN')}<br/>
    Customer: ${bill.customer?.name || 'Walk-in'}${bill.customer?.phone ? ` · ${bill.customer.phone}` : ''}${bill.barberName ? `<br/>Barber: ${bill.barberName}` : ''}</p>
    <table><tr><th>Item</th><th style="text-align:center">Qty</th><th style="text-align:right">Price</th><th style="text-align:right">Amount</th></tr>${rows}</table>
    <div class="tot">Subtotal: ${formatPaise(bill.subtotalPaise)}<br/>
    ${bill.discountPaise ? `Discount: −${formatPaise(bill.discountPaise)}<br/>` : ''}
    ${bill.taxAmountPaise ? `Tax (${bill.taxPercent}%): ${formatPaise(bill.taxAmountPaise)}<br/>` : ''}
    <b>Total: ${formatPaise(bill.totalPaise)}</b><br/>
    ${bill.advanceAdjustedPaise ? `Advance adjusted: ${formatPaise(bill.advanceAdjustedPaise)}<br/>` : ''}
    Paid: ${formatPaise(bill.amountPaidPaise)}<br/>
    <b>Balance due: ${formatPaise(bill.balanceDuePaise)}</b></div>
    <p>Thank you for visiting!</p>
    <script>window.onload=()=>window.print()</script></body></html>`;
  const win = window.open('', '_blank');
  if (win) { win.document.write(html); win.document.close(); }
}

/**
 * Phase 4 billing workspace: bills, dues, advance verification, day-end.
 * Owner sees everything; barber sees only own bills/dues (server-enforced).
 */
export default function BillingPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'business';
  const [tab, setTab] = useState('bills');
  const [scope, setScope] = useState('today');
  const [status, setStatus] = useState('');
  const [bills, setBills] = useState([]);
  const [dues, setDues] = useState([]);
  const [totalDuePaise, setTotalDuePaise] = useState(0);
  const [advances, setAdvances] = useState([]);
  const [dayEnd, setDayEnd] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showNewBill, setShowNewBill] = useState(false);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState(null); // { bill, business }
  const [payForm, setPayForm] = useState({ method: 'cash', amount: '' });
  const [refundForm, setRefundForm] = useState({ method: 'cash', amount: '', reason: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [billsRes, duesRes] = await Promise.all([
        businessAPI.getBills({ scope, ...(status ? { status } : {}) }),
        businessAPI.getDues(),
      ]);
      setBills(billsRes.data.bills || []);
      setDues(duesRes.data.dues || []);
      setTotalDuePaise(duesRes.data.totalDuePaise || 0);
      if (isOwner) {
        const [advRes, dayRes, profileRes] = await Promise.all([
          businessAPI.getPendingAdvances(),
          businessAPI.getDayEnd(),
          businessAPI.getProfile().catch(() => null),
        ]);
        setAdvances(advRes.data.advances || []);
        setDayEnd(dayRes.data);
        if (profileRes) setProfile(profileRes.data.business || profileRes.data);
      }
    } catch (e) {
      alert(e.response?.data?.message || 'Could not load billing');
    } finally {
      setLoading(false);
    }
  }, [scope, status, isOwner]);

  useEffect(() => { load(); }, [load]);

  const openDetail = async (id) => {
    try {
      const res = await businessAPI.getBill(id);
      setDetail(res.data);
      setPayForm({ method: 'cash', amount: res.data.bill.balanceDuePaise ? String(res.data.bill.balanceDuePaise / 100) : '' });
      setRefundForm({ method: 'cash', amount: '', reason: '' });
    } catch (e) { alert(e.response?.data?.message || 'Could not open bill'); }
  };

  const createStandalone = async (payload) => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await businessAPI.createBill(payload);
      setShowNewBill(false);
      await load();
      openDetail(res.data.bill._id);
    } catch (e) { alert(e.response?.data?.message || 'Could not create bill'); }
    finally { setCreating(false); }
  };

  const detailAction = async (fn, failMsg) => {
    if (busy || !detail) return;
    setBusy(true);
    try {
      const res = await fn(detail.bill._id);
      setDetail((d) => ({ ...d, bill: res.data.bill }));
      await load();
    } catch (e) { alert(e.response?.data?.message || failMsg); }
    finally { setBusy(false); }
  };

  const verifyAdvance = async (appointmentId, decision) => {
    if (busy) return;
    setBusy(true);
    try {
      await businessAPI.verifyPayment(appointmentId, decision);
      await load();
    } catch (e) { alert(e.response?.data?.message || 'Could not update advance'); }
    finally { setBusy(false); }
  };

  if (loading) return <div className="flex items-center justify-center min-h-[400px]"><div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" /></div>;

  const tabs = [
    { id: 'bills', label: 'Bills' },
    { id: 'dues', label: `Dues${totalDuePaise ? ` (${formatPaise(totalDuePaise)})` : ''}` },
    ...(isOwner ? [
      { id: 'advances', label: `Advances${advances.length ? ` (${advances.length})` : ''}` },
      { id: 'dayend', label: 'Day-end' },
    ] : []),
  ];
  const summary = dayEnd?.summary;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 tracking-tight">
          {isOwner ? 'Billing' : 'My Bills'}
        </h1>
        <div className="flex gap-2">
          <button onClick={load} className="h-10 px-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1">
            <HiOutlineArrowPath className="w-4 h-4" /> Refresh
          </button>
          <button onClick={() => setShowNewBill(true)}
            className="h-10 px-4 rounded-xl bg-emerald-500 text-white text-sm font-semibold hover:bg-emerald-600 flex items-center gap-1">
            <HiOutlinePlus className="w-4 h-4" /> New bill
          </button>
        </div>
      </div>

      <div className="flex gap-2 mb-5 flex-wrap">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`h-9 px-4 rounded-xl text-xs font-semibold ${tab === t.id ? 'bg-primary text-white' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'bills' && (
        <div className={cardClass}>
          <div className="flex flex-wrap gap-2 mb-4">
            <select className={inputClass} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="today">Today</option>
              <option value="all">All bills</option>
            </select>
            <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial</option>
              <option value="draft">Unpaid</option>
              <option value="void">Void</option>
            </select>
          </div>
          {bills.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">No bills yet. Complete a customer from the queue, or create a standalone bill.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-3">Invoice</th><th className="py-2 pr-3">Customer</th>
                    <th className="py-2 pr-3">Barber</th><th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 pr-3 text-right">Balance</th><th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {bills.map((b) => (
                    <tr key={b._id} onClick={() => openDetail(b._id)}
                      className="border-t border-zinc-100 dark:border-zinc-800 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50 text-zinc-800 dark:text-zinc-200">
                      <td className="py-2.5 pr-3 font-semibold">{b.invoiceNo}</td>
                      <td className="py-2.5 pr-3">{b.customer?.name || 'Walk-in'}{b.customer?.phone ? ` · ${b.customer.phone}` : ''}</td>
                      <td className="py-2.5 pr-3">{b.barberName || '—'}</td>
                      <td className="py-2.5 pr-3 text-right">{formatPaise(b.totalPaise)}</td>
                      <td className="py-2.5 pr-3 text-right">{b.balanceDuePaise ? formatPaise(b.balanceDuePaise) : '—'}</td>
                      <td className="py-2.5"><Badge variant={b.status === 'paid' ? 'completed' : b.status === 'partial' ? 'pending' : b.status === 'void' ? 'cancelled' : 'waiting'}>{b.status}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'dues' && (
        <div className={cardClass}>
          <p className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-1">Open dues — {formatPaise(totalDuePaise)}</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-4">Oldest first. Open a bill to collect the balance.</p>
          {dues.length === 0 ? <p className="text-sm text-zinc-500">No dues. Ellame collect aayiduchu!</p> : (
            <div className="flex flex-col gap-2">
              {dues.map((b) => (
                <button key={b._id} onClick={() => openDetail(b._id)}
                  className="flex items-center justify-between gap-3 rounded-xl border border-zinc-100 dark:border-zinc-800 px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                  <span className="text-sm text-zinc-800 dark:text-zinc-200">
                    <b>{b.invoiceNo}</b> · {b.customer?.name || 'Walk-in'}{b.customer?.phone ? ` · ${b.customer.phone}` : ''}
                    <span className="block text-xs text-zinc-500">{b.ageDays === 0 ? 'Today' : `${b.ageDays} day(s) old`}{b.barberName ? ` · ${b.barberName}` : ''}</span>
                  </span>
                  <span className="font-bold text-amber-600 dark:text-amber-400">{formatPaise(b.balanceDuePaise)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'advances' && isOwner && (
        <div className={cardClass}>
          <p className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-1">Advance verification</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-4">
            Customer UPI advance submit pannirukaanga. Verify panna dhaan bill-la adjust aagum.
          </p>
          {advances.length === 0 ? <p className="text-sm text-zinc-500">No pending advances.</p> : (
            <div className="flex flex-col gap-2">
              {advances.map((a) => (
                <div key={a.appointmentId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-100 dark:border-zinc-800 px-4 py-3">
                  <span className="text-sm text-zinc-800 dark:text-zinc-200">
                    <b>{a.customerName || 'Customer'}</b>{a.customerPhone ? ` · ${a.customerPhone}` : ''}
                    <span className="block text-xs text-zinc-500">
                      {a.serviceName}{a.staffName ? ` with ${a.staffName}` : ''} · {String(a.date || '').slice(0, 10)} {a.timeSlot}
                      {' '}· {String(a.method).toUpperCase()} ref {a.reference}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <b className="text-zinc-900 dark:text-zinc-100">{formatPaise(a.amountPaise)}</b>
                    <button disabled={busy} onClick={() => verifyAdvance(a.appointmentId, 'paid')}
                      className="h-9 px-3 rounded-xl bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50">Verify</button>
                    <button disabled={busy} onClick={() => verifyAdvance(a.appointmentId, 'failed')}
                      className="h-9 px-3 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold disabled:opacity-50">Reject</button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'dayend' && isOwner && summary && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className={cardClass}>
            <p className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-4">Day-end — {dayEnd.date}</p>
            <div className="flex flex-col gap-2 text-sm">
              {METHODS.map((m) => (
                <div key={m} className="flex justify-between text-zinc-600 dark:text-zinc-300">
                  <span className="uppercase font-semibold text-xs">{m}</span>
                  <span>{formatPaise(summary.byMethod[m].netPaise)}
                    <span className="text-xs text-zinc-400"> (bills {formatPaise(summary.byMethod[m].billPaymentsPaise)} + advance {formatPaise(summary.byMethod[m].advancesPaise)} − refund {formatPaise(summary.byMethod[m].refundsPaise)})</span>
                  </span>
                </div>
              ))}
              <div className="border-t border-zinc-100 dark:border-zinc-800 pt-2 flex justify-between font-bold text-zinc-900 dark:text-zinc-100">
                <span>Expected cash in drawer</span><span>{formatPaise(summary.expectedCashPaise)}</span>
              </div>
            </div>
          </div>
          <div className={cardClass}>
            <p className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-4">Today summary</p>
            <div className="flex flex-col gap-2 text-sm text-zinc-600 dark:text-zinc-300">
              <div className="flex justify-between"><span>Bills created</span><b>{summary.billsCount}</b></div>
              <div className="flex justify-between"><span>Bills total</span><span>{formatPaise(summary.billsTotalPaise)}</span></div>
              <div className="flex justify-between"><span>Sales collected (after refunds)</span><span>{formatPaise(summary.salesCollectedPaise)}</span></div>
              <div className="flex justify-between"><span>Advances received (verified)</span><span>{formatPaise(summary.advancesReceivedPaise)}</span></div>
              <div className="flex justify-between"><span>Refunds</span><span>{formatPaise(summary.refundsPaise)}</span></div>
              <div className="flex justify-between"><span>Pending advances</span><span>{formatPaise(summary.pendingAdvancesPaise)}</span></div>
              <div className="flex justify-between font-bold text-zinc-900 dark:text-zinc-100"><span>Total collected</span><span>{formatPaise(summary.totalCollectedPaise)}</span></div>
              <div className="flex justify-between text-amber-600 dark:text-amber-400 font-semibold"><span>Dues on today's bills</span><span>{formatPaise(summary.duesPaise)}</span></div>
            </div>
          </div>
        </div>
      )}

      <AnimatePresence>
        {showNewBill && (
          <BillSheet
            open
            title="New standalone bill"
            services={profile?.services || []}
            defaultTaxPercent={profile?.settings?.taxPercent || 0}
            showCustomerFields
            busy={creating}
            onSubmit={createStandalone}
            onClose={() => { if (!creating) setShowNewBill(false); }}
          />
        )}
        {detail && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
            onClick={() => setDetail(null)}>
            <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-2xl p-6 w-full max-w-lg border border-zinc-100 dark:border-zinc-800 shadow-xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between mb-4">
                <div>
                  <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100">Invoice {detail.bill.invoiceNo}</h3>
                  <p className="text-xs text-zinc-500">
                    {detail.business?.name || detail.bill.businessName} · {new Date(detail.bill.createdAt).toLocaleString('en-IN')}
                    <br />{detail.bill.customer?.name || 'Walk-in'}{detail.bill.customer?.phone ? ` · ${detail.bill.customer.phone}` : ''}
                    {detail.bill.barberName ? ` · Barber: ${detail.bill.barberName}` : ''}
                  </p>
                </div>
                <button onClick={() => setDetail(null)} className="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <HiOutlineXMark className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-col gap-1 text-sm mb-3">
                {(detail.bill.items || []).map((i, idx) => (
                  <div key={idx} className="flex justify-between text-zinc-700 dark:text-zinc-300">
                    <span>{i.name} × {i.qty}</span><span>{formatPaise(i.amountPaise)}</span>
                  </div>
                ))}
                <div className="border-t border-zinc-100 dark:border-zinc-800 mt-2 pt-2 flex flex-col gap-1">
                  <div className="flex justify-between text-zinc-500"><span>Subtotal</span><span>{formatPaise(detail.bill.subtotalPaise)}</span></div>
                  {detail.bill.discountPaise > 0 && <div className="flex justify-between text-zinc-500"><span>Discount</span><span>−{formatPaise(detail.bill.discountPaise)}</span></div>}
                  {detail.bill.taxAmountPaise > 0 && <div className="flex justify-between text-zinc-500"><span>Tax ({detail.bill.taxPercent}%)</span><span>{formatPaise(detail.bill.taxAmountPaise)}</span></div>}
                  <div className="flex justify-between font-bold text-zinc-900 dark:text-zinc-100"><span>Total</span><span>{formatPaise(detail.bill.totalPaise)}</span></div>
                  {detail.bill.advanceAdjustedPaise > 0 && <div className="flex justify-between text-zinc-500"><span>Advance adjusted</span><span>{formatPaise(detail.bill.advanceAdjustedPaise)}</span></div>}
                  <div className="flex justify-between text-zinc-500"><span>Paid</span><span>{formatPaise(detail.bill.amountPaidPaise)}</span></div>
                  <div className={`flex justify-between font-semibold ${detail.bill.balanceDuePaise ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    <span>Balance due</span><span>{formatPaise(detail.bill.balanceDuePaise)}</span>
                  </div>
                </div>
              </div>

              {(detail.bill.payments || []).length > 0 && (
                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-800/60 p-3 mb-4 flex flex-col gap-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Payments</p>
                  {detail.bill.payments.map((p) => (
                    <div key={p._id} className="flex justify-between text-xs text-zinc-600 dark:text-zinc-300">
                      <span>{p.kind} · {String(p.method).toUpperCase()} · {p.status}{p.notes ? ` · ${p.notes}` : ''}</span>
                      <span>{p.kind === 'refund' ? '−' : ''}{formatPaise(p.amountPaise)}</span>
                    </div>
                  ))}
                </div>
              )}

              {detail.bill.balanceDuePaise > 0 && detail.bill.status !== 'void' && (
                <div className="flex gap-2 mb-3">
                  <select className={inputClass} value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}>
                    {METHODS.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}
                  </select>
                  <input className={`${inputClass} flex-1`} type="number" min="0" step="0.01" value={payForm.amount}
                    onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} placeholder="Collect ₹" />
                  <button disabled={busy}
                    onClick={() => detailAction((id) => businessAPI.recordBillPayment(id, { method: payForm.method, amountPaise: Math.round(Number(payForm.amount || 0) * 100) }), 'Could not record payment')}
                    className="h-10 px-4 rounded-xl bg-emerald-500 text-white text-sm font-semibold disabled:opacity-50">Collect</button>
                </div>
              )}

              {isOwner && detail.bill.status !== 'void' && (detail.bill.amountPaidPaise + detail.bill.advanceAdjustedPaise) > 0 && (
                <div className="flex gap-2 mb-3">
                  <select className={inputClass} value={refundForm.method} onChange={(e) => setRefundForm({ ...refundForm, method: e.target.value })}>
                    {METHODS.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}
                  </select>
                  <input className={`${inputClass} w-28`} type="number" min="0" step="0.01" value={refundForm.amount}
                    onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })} placeholder="Refund ₹" />
                  <input className={`${inputClass} flex-1`} value={refundForm.reason}
                    onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} placeholder="Reason" />
                  <button disabled={busy}
                    onClick={() => detailAction((id) => businessAPI.refundBill(id, { method: refundForm.method, amountPaise: Math.round(Number(refundForm.amount || 0) * 100), reason: refundForm.reason }), 'Could not record refund')}
                    className="h-10 px-4 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-sm font-semibold disabled:opacity-50">Refund</button>
                </div>
              )}
              {isOwner && <p className="text-[11px] text-zinc-400 mb-4">Refund is recorded manually (cash/UPI handed back) — no payment gateway is connected.</p>}

              <div className="flex flex-wrap gap-2">
                <button onClick={() => printInvoice(detail.bill, detail.business)}
                  className="h-10 px-4 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-sm font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1">
                  <HiOutlinePrinter className="w-4 h-4" /> Print invoice
                </button>
                {detail.bill.whatsappLink && (
                  <a href={detail.bill.whatsappLink} target="_blank" rel="noreferrer"
                    className="h-10 px-4 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-sm font-semibold flex items-center">
                    WhatsApp bill
                  </a>
                )}
                {isOwner && detail.bill.status !== 'void' && detail.bill.amountPaidPaise === 0 && detail.bill.advanceAdjustedPaise === 0 && (
                  <button disabled={busy}
                    onClick={() => detailAction((id) => businessAPI.voidBill(id), 'Could not void bill')}
                    className="h-10 px-4 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-sm font-semibold disabled:opacity-50">
                    Void bill
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
