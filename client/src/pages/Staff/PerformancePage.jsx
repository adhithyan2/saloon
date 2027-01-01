import { useCallback, useEffect, useState } from 'react';
import { businessAPI } from '../../services/api';

const inputClass = 'h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary';
const cardClass = 'bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5';
const fmtRs = (paise) => `₹${((paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const monthStartKey = () => `${todayKey().slice(0, 7)}-01`;

/** Phase 6: barber sees only their own performance + commission. */
export default function PerformancePage() {
  const [from, setFrom] = useState(monthStartKey());
  const [to, setTo] = useState(todayKey());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await businessAPI.getBarberPerformance({ from, to });
      setData(res.data);
      setError('');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load your performance');
    }
  }, [from, to]);

  useEffect(() => { load(); }, [load]);
  const mine = data?.barbers?.[0];

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">My Performance</h1>
      <div className="flex gap-2 items-center flex-wrap">
        <input type="date" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="text-zinc-400 text-sm">to</span>
        <input type="date" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {!mine && !error && (
        <div className={cardClass}>
          <p className="text-sm text-zinc-500">No completed services in this period yet.</p>
        </div>
      )}
      {mine && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            ['Services completed', mine.servicesCompleted],
            ['Revenue collected', fmtRs(mine.collectedRevenuePaise)],
            ['Commission %', `${mine.commissionPercent}%`],
            ['My commission', fmtRs(mine.commissionPaise)],
          ].map(([label, value]) => (
            <div key={label} className={cardClass}>
              <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">{label}</p>
              <p className="text-xl font-extrabold text-zinc-900 dark:text-zinc-100 mt-1">{value}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
