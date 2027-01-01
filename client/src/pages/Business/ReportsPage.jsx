import { useCallback, useEffect, useState } from 'react';
import { businessAPI } from '../../services/api';
import Button from '../../components/ui/Button';

const inputClass = 'h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary';
const cardClass = 'bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5';
const fmtRs = (paise) => `₹${((paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const monthKey = () => todayKey().slice(0, 7);
const CATEGORIES = ['rent', 'salary', 'utilities', 'supplies', 'marketing', 'maintenance', 'other'];

function Stat({ label, value, sub }) {
  return (
    <div className={cardClass}>
      <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">{label}</p>
      <p className="text-xl font-extrabold text-zinc-900 dark:text-zinc-100 mt-1">{value}</p>
      {sub && <p className="text-xs text-zinc-500 mt-0.5">{sub}</p>}
    </div>
  );
}

function downloadCsv(promise, filename) {
  return promise.then((res) => {
    const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  });
}

/**
 * Phase 6 owner reports: daily/range sales (collected net of refunds
 * headline, billed shown separately), monthly P&L, barber performance /
 * commission, expenses CRUD. CSV export on each tab.
 */
export default function ReportsPage() {
  const [tab, setTab] = useState('sales');
  const [from, setFrom] = useState(todayKey());
  const [to, setTo] = useState(todayKey());
  const [month, setMonth] = useState(monthKey());
  const [sales, setSales] = useState(null);
  const [pl, setPl] = useState(null);
  const [barbers, setBarbers] = useState(null);
  const [expenses, setExpenses] = useState([]);
  const [expenseTotal, setExpenseTotal] = useState(0);
  const [form, setForm] = useState({ amount: '', category: 'other', date: todayKey(), note: '' });
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'sales') {
        const res = await businessAPI.getSalesReport({ from, to });
        setSales(res.data.report);
      } else if (tab === 'pl') {
        const res = await businessAPI.getMonthlyPL({ month });
        setPl(res.data.pl);
      } else if (tab === 'barbers') {
        const res = await businessAPI.getBarberPerformance({ from, to });
        setBarbers(res.data);
      } else {
        const res = await businessAPI.getExpenses({ month });
        setExpenses(res.data.expenses || []);
        setExpenseTotal(res.data.totalPaise || 0);
      }
      setError('');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load report');
    } finally { setLoading(false); }
  }, [tab, from, to, month]);

  useEffect(() => { load(); }, [load]);

  const saveExpense = async () => {
    try {
      if (editingId) await businessAPI.updateExpense(editingId, form);
      else await businessAPI.createExpense(form);
      setForm({ amount: '', category: 'other', date: todayKey(), note: '' });
      setEditingId(null);
      await load();
    } catch (e) { setError(e.response?.data?.message || 'Could not save expense'); }
  };

  const tabs = [
    ['sales', 'Sales'], ['pl', 'Monthly P&L'], ['barbers', 'Barbers'], ['expenses', 'Expenses'],
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">Reports</h1>
        <div className="flex gap-1.5 flex-wrap">
          {tabs.map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              className={`h-9 px-3.5 rounded-xl text-xs font-semibold ${tab === key ? 'bg-primary/10 text-primary' : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-2 flex-wrap items-center">
        {(tab === 'sales' || tab === 'barbers') && (
          <>
            <input type="date" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} />
            <span className="text-zinc-400 text-sm">to</span>
            <input type="date" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
        {(tab === 'pl' || tab === 'expenses') && (
          <input type="month" className={inputClass} value={month} onChange={(e) => setMonth(e.target.value)} />
        )}
        {tab === 'sales' && (
          <Button onClick={() => downloadCsv(businessAPI.getSalesCsv({ from, to }), `sales-${from}-to-${to}.csv`)}>CSV</Button>
        )}
        {tab === 'pl' && (
          <Button onClick={() => downloadCsv(businessAPI.getPlCsv({ month }), `pl-${month}.csv`)}>CSV</Button>
        )}
        {tab === 'expenses' && (
          <Button onClick={() => downloadCsv(businessAPI.getExpensesCsv({ month }), `expenses-${month}.csv`)}>CSV</Button>
        )}
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {loading && <p className="text-sm text-zinc-500">Loading…</p>}

      {tab === 'sales' && sales && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Sales collected" value={fmtRs(sales.salesCollectedPaise)} sub="Bill payments − refunds" />
            <Stat label="Billed" value={fmtRs(sales.billedPaise)} sub={`${sales.billsCount} bills`} />
            <Stat label="Advances received" value={fmtRs(sales.advancesReceivedPaise)} sub="Cash in, not yet sales" />
            <Stat label="Refunds" value={fmtRs(sales.refundsPaise)} sub={`Dues collected ${fmtRs(sales.duesCollectedPaise)}`} />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className={cardClass}>
              <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">By payment method</h2>
              {Object.entries(sales.byMethod).map(([method, b]) => (
                <div key={method} className="flex justify-between py-1.5 text-sm">
                  <span className="capitalize text-zinc-500">{method}</span>
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{fmtRs(b.netPaise)}</span>
                </div>
              ))}
            </div>
            <div className={cardClass}>
              <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">By service / product</h2>
              {sales.byService.length === 0 && <p className="text-sm text-zinc-500">No bills in this period.</p>}
              {sales.byService.map((s) => (
                <div key={`${s.kind}-${s.name}`} className="flex justify-between py-1.5 text-sm">
                  <span className="text-zinc-500">{s.name} × {s.qty}</span>
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{fmtRs(s.amountPaise)}</span>
                </div>
              ))}
            </div>
            <div className={cardClass}>
              <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">By barber</h2>
              {sales.byBarber.length === 0 && <p className="text-sm text-zinc-500">No bills in this period.</p>}
              {sales.byBarber.map((b) => (
                <div key={b.barberId || 'unassigned'} className="flex justify-between py-1.5 text-sm">
                  <span className="text-zinc-500">{b.barberName} · {b.items} items</span>
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{fmtRs(b.amountPaise)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'pl' && pl && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Sales collected" value={fmtRs(pl.salesCollectedPaise)} sub={`${pl.billsCount} bills`} />
            <Stat label="Expenses" value={fmtRs(pl.expensesPaise)} />
            <Stat label="Profit" value={fmtRs(pl.profitPaise)} sub="Sales − expenses" />
            <Stat label="Cash profit" value={fmtRs(pl.cashProfitPaise)} sub="Incl. advances received" />
          </div>
          <div className={cardClass}>
            <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">Expenses by category</h2>
            {Object.keys(pl.expensesByCategory).length === 0 && <p className="text-sm text-zinc-500">No expenses this month.</p>}
            {Object.entries(pl.expensesByCategory).map(([category, value]) => (
              <div key={category} className="flex justify-between py-1.5 text-sm">
                <span className="capitalize text-zinc-500">{category}</span>
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">{fmtRs(value)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'barbers' && barbers && (
        <div className={cardClass}>
          <h2 className="text-sm font-bold mb-1 text-zinc-900 dark:text-zinc-100">Barber performance</h2>
          <p className="text-xs text-zinc-500 mb-3">Commission is on collected service revenue.</p>
          {barbers.barbers.length === 0 && <p className="text-sm text-zinc-500">No completed services in this period.</p>}
          {barbers.barbers.map((b) => (
            <div key={b.barberId || 'unassigned'} className="flex justify-between py-2 text-sm border-b border-zinc-50 dark:border-zinc-800 last:border-0">
              <span className="text-zinc-700 dark:text-zinc-300">
                {b.barberName}
                <span className="text-zinc-400"> · {b.servicesCompleted} services · {b.commissionPercent}%</span>
              </span>
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                {fmtRs(b.collectedRevenuePaise)}
                <span className="text-zinc-400 font-normal"> · commission {fmtRs(b.commissionPaise)}</span>
              </span>
            </div>
          ))}
        </div>
      )}

      {tab === 'expenses' && (
        <div className="space-y-5">
          <div className={cardClass}>
            <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">
              {editingId ? 'Edit expense' : 'Add expense'}
            </h2>
            <div className="flex gap-2 flex-wrap">
              <input className={inputClass} placeholder="Amount ₹" type="number" min="0" value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              <select className={inputClass} value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="date" className={inputClass} value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })} />
              <input className={`${inputClass} flex-1 min-w-[160px]`} placeholder="Note" value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })} />
              <Button onClick={saveExpense}>{editingId ? 'Save' : 'Add'}</Button>
              {editingId && (
                <Button onClick={() => { setEditingId(null); setForm({ amount: '', category: 'other', date: todayKey(), note: '' }); }}>
                  Cancel
                </Button>
              )}
            </div>
          </div>
          <div className={cardClass}>
            <div className="flex justify-between mb-3">
              <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Expenses</h2>
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Total {fmtRs(expenseTotal)}</span>
            </div>
            {expenses.length === 0 && <p className="text-sm text-zinc-500">No expenses this month.</p>}
            {expenses.map((e) => (
              <div key={e._id} className="flex justify-between items-center py-2 text-sm border-b border-zinc-50 dark:border-zinc-800 last:border-0">
                <span className="text-zinc-700 dark:text-zinc-300 capitalize">
                  {e.category}
                  <span className="text-zinc-400 normal-case"> · {new Date(e.date).toLocaleDateString('en-IN')}{e.note ? ` · ${e.note}` : ''}</span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{fmtRs(e.amountPaise)}</span>
                  <button className="text-primary text-xs font-semibold" onClick={() => {
                    setEditingId(e._id);
                    setForm({
                      amount: e.amountPaise / 100, category: e.category,
                      date: new Date(e.date).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
                      note: e.note || '',
                    });
                  }}>Edit</button>
                  <button className="text-red-500 text-xs font-semibold" onClick={async () => {
                    await businessAPI.deleteExpense(e._id); load();
                  }}>Delete</button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
