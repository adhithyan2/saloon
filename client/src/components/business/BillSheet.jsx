import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { HiOutlineXMark, HiOutlinePlus, HiOutlineTrash } from 'react-icons/hi2';
import { formatPaise } from '../../utils/helpers';

const inputClass = 'w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary';
const labelClass = 'block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1';
const METHODS = ['cash', 'upi', 'card', 'other'];

/**
 * Phase 4 bill sheet: items + discount + tax + split payments.
 * Used from queue complete (prefilled from snapshot) and standalone bills.
 * All amounts edited in rupees, submitted in integer paise; the server
 * recomputes totals — client math here is display only.
 */
export default function BillSheet({
  open, title, customerLabel, initialItems = [], services = [],
  defaultTaxPercent = 0, showCustomerFields = false, busy, onSubmit, onClose,
}) {
  const [items, setItems] = useState([]);
  const [discount, setDiscount] = useState('');
  const [taxPercent, setTaxPercent] = useState(0);
  const [payments, setPayments] = useState([{ method: 'cash', amount: '' }]);
  const [customer, setCustomer] = useState({ name: '', phone: '' });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setItems((initialItems.length ? initialItems : [{ kind: 'service', name: '', qty: 1, unitPricePaise: 0 }])
      .map((i) => ({ ...i, priceRupees: (i.unitPricePaise || 0) / 100 })));
    setDiscount('');
    setTaxPercent(defaultTaxPercent || 0);
    setPayments([{ method: 'cash', amount: '' }]);
    setCustomer({ name: '', phone: '' });
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const totals = useMemo(() => {
    const subtotalPaise = items.reduce((s, i) => s + Math.round(Number(i.priceRupees || 0) * 100) * (Number(i.qty) || 0), 0);
    const discountPaise = Math.min(subtotalPaise, Math.round(Number(discount || 0) * 100));
    const taxable = subtotalPaise - discountPaise;
    const taxPaise = Math.round((taxable * (Number(taxPercent) || 0)) / 100);
    const totalPaise = taxable + taxPaise;
    const paidPaise = payments.reduce((s, p) => s + Math.round(Number(p.amount || 0) * 100), 0);
    return { subtotalPaise, discountPaise, taxPaise, totalPaise, paidPaise, balancePaise: totalPaise - paidPaise };
  }, [items, discount, taxPercent, payments]);

  if (!open) return null;

  const updateItem = (idx, patch) => setItems((rows) => rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const addServiceItem = (serviceId) => {
    const svc = services.find((s) => String(s._id) === String(serviceId));
    if (!svc) return;
    setItems((rows) => [...rows, {
      kind: 'service', refId: svc._id, name: svc.name, qty: 1,
      unitPricePaise: Math.round(Number(svc.price || 0) * 100), priceRupees: Number(svc.price || 0),
    }]);
  };

  const submit = () => {
    const cleanItems = items.filter((i) => String(i.name || '').trim());
    if (!cleanItems.length) { setError('Add at least one item'); return; }
    if (totals.balancePaise < 0) { setError('Payments exceed the bill total'); return; }
    onSubmit({
      items: cleanItems.map((i) => ({
        kind: i.kind || 'service',
        refId: i.refId || null,
        name: String(i.name).trim(),
        qty: Number(i.qty) || 1,
        unitPricePaise: Math.round(Number(i.priceRupees || 0) * 100),
        barberId: i.barberId || null,
        barberName: i.barberName || '',
      })),
      discountPaise: totals.discountPaise,
      taxPercent: Number(taxPercent) || 0,
      payments: payments
        .filter((p) => Number(p.amount) > 0)
        .map((p) => ({ method: p.method, amountPaise: Math.round(Number(p.amount) * 100) })),
      ...(showCustomerFields ? { customer } : {}),
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-zinc-900 rounded-2xl p-6 w-full max-w-lg border border-zinc-100 dark:border-zinc-800 shadow-xl max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100">{title || 'Create bill'}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <HiOutlineXMark className="w-4 h-4" />
          </button>
        </div>
        {customerLabel ? <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">{customerLabel}</p> : null}

        {showCustomerFields && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className={labelClass}>Customer name</label>
              <input className={inputClass} value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} placeholder="Walk-in" />
            </div>
            <div>
              <label className={labelClass}>Phone (WhatsApp)</label>
              <input className={inputClass} value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} placeholder="98765 43210" inputMode="tel" />
            </div>
          </div>
        )}

        <label className={labelClass}>Items</label>
        <div className="flex flex-col gap-2 mb-2">
          {items.map((item, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_64px_96px_32px] gap-2 items-center">
              <input className={inputClass} value={item.name} placeholder="Service / item"
                onChange={(e) => updateItem(idx, { name: e.target.value })} />
              <input className={inputClass} type="number" min="1" value={item.qty}
                onChange={(e) => updateItem(idx, { qty: e.target.value })} aria-label="Quantity" />
              <input className={inputClass} type="number" min="0" step="0.01" value={item.priceRupees}
                onChange={(e) => updateItem(idx, { priceRupees: e.target.value })} aria-label="Price ₹" />
              <button onClick={() => setItems((rows) => rows.filter((_, i) => i !== idx))}
                className="p-2 text-zinc-400 hover:text-red-500" aria-label="Remove item">
                <HiOutlineTrash className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex gap-2 mb-4">
          {services.length > 0 && (
            <select className={inputClass} value="" onChange={(e) => addServiceItem(e.target.value)}>
              <option value="">+ Add service…</option>
              {services.map((s) => <option key={s._id} value={s._id}>{s.name} — ₹{s.price}</option>)}
            </select>
          )}
          <button onClick={() => setItems((rows) => [...rows, { kind: 'service', name: '', qty: 1, priceRupees: 0 }])}
            className="shrink-0 h-10 px-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1">
            <HiOutlinePlus className="w-3.5 h-3.5" /> Item
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-4">
          <div>
            <label className={labelClass}>Discount ₹</label>
            <input className={inputClass} type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
          </div>
          <div>
            <label className={labelClass}>Tax %</label>
            <input className={inputClass} type="number" min="0" max="100" step="0.01" value={taxPercent} onChange={(e) => setTaxPercent(e.target.value)} />
          </div>
        </div>

        <label className={labelClass}>Payment received (split allowed)</label>
        <div className="flex flex-col gap-2 mb-2">
          {payments.map((p, idx) => (
            <div key={idx} className="grid grid-cols-[120px_1fr_32px] gap-2 items-center">
              <select className={inputClass} value={p.method}
                onChange={(e) => setPayments((rows) => rows.map((r, i) => (i === idx ? { ...r, method: e.target.value } : r)))}>
                {METHODS.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}
              </select>
              <input className={inputClass} type="number" min="0" step="0.01" value={p.amount} placeholder="Amount ₹"
                onChange={(e) => setPayments((rows) => rows.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))} />
              <button onClick={() => setPayments((rows) => rows.filter((_, i) => i !== idx))}
                className="p-2 text-zinc-400 hover:text-red-500" aria-label="Remove payment">
                <HiOutlineTrash className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex gap-2 mb-4">
          <button onClick={() => setPayments((rows) => [...rows, { method: 'upi', amount: '' }])}
            className="h-9 px-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1">
            <HiOutlinePlus className="w-3.5 h-3.5" /> Split payment
          </button>
          <button onClick={() => setPayments([{ method: 'cash', amount: String(totals.totalPaise / 100) }])}
            className="h-9 px-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            Full cash
          </button>
          <button onClick={() => setPayments([{ method: 'upi', amount: String(totals.totalPaise / 100) }])}
            className="h-9 px-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 text-xs font-semibold text-indigo-700 dark:text-indigo-400">
            Full UPI
          </button>
          <button onClick={() => setPayments([{ method: 'cash', amount: '' }])}
            className="h-9 px-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 text-xs font-semibold text-amber-700 dark:text-amber-400">
            Pay later (due)
          </button>
        </div>

        <div className="rounded-xl bg-zinc-50 dark:bg-zinc-800/60 p-4 text-sm flex flex-col gap-1 mb-4">
          <div className="flex justify-between text-zinc-500 dark:text-zinc-400"><span>Subtotal</span><span>{formatPaise(totals.subtotalPaise)}</span></div>
          {totals.discountPaise > 0 && <div className="flex justify-between text-zinc-500 dark:text-zinc-400"><span>Discount</span><span>−{formatPaise(totals.discountPaise)}</span></div>}
          {totals.taxPaise > 0 && <div className="flex justify-between text-zinc-500 dark:text-zinc-400"><span>Tax ({taxPercent}%)</span><span>{formatPaise(totals.taxPaise)}</span></div>}
          <div className="flex justify-between font-bold text-zinc-900 dark:text-zinc-100"><span>Total</span><span>{formatPaise(totals.totalPaise)}</span></div>
          <div className="flex justify-between text-zinc-500 dark:text-zinc-400"><span>Paying now</span><span>{formatPaise(totals.paidPaise)}</span></div>
          <div className={`flex justify-between font-semibold ${totals.balancePaise > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
            <span>Balance due</span><span>{formatPaise(Math.max(0, totals.balancePaise))}</span>
          </div>
          <p className="text-[11px] text-zinc-400 mt-1">Verified advance (if any) adjusts automatically on the bill.</p>
        </div>

        {error && <p className="text-xs font-medium text-red-500 mb-3">{error}</p>}
        <div className="flex gap-2">
          <button onClick={onClose} disabled={busy}
            className="h-11 px-4 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-sm font-semibold text-zinc-700 dark:text-zinc-300 disabled:opacity-50">
            Cancel
          </button>
          <button onClick={submit} disabled={busy}
            className="flex-1 h-11 rounded-xl bg-emerald-500 text-white text-sm font-semibold hover:bg-emerald-600 disabled:opacity-50">
            {busy ? 'Creating bill…' : 'Create bill'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
