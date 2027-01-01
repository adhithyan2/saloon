import { useState, useEffect, useCallback } from 'react';
import { staffAPI, businessAPI } from '../../services/api';
import Badge from '../../components/ui/Badge';
import CompleteModal from '../../components/business/CompleteModal';
import BillSheet from '../../components/business/BillSheet';
import { tokenLabel } from '../../utils/helpers';
import {
  HiOutlineCalendar, HiOutlineUsers, HiOutlineClock,
  HiOutlineCheck, HiOutlineXMark, HiOutlineArrowPath,
  HiOutlinePlay, HiOutlineMegaphone,
} from 'react-icons/hi2';

// Phase 2 barber day view: only this barber's appointments + queue today.
// Complete/skip act on own queue entries (enforced server-side too).
export default function StaffDayPage() {
  const [day, setDay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [billTarget, setBillTarget] = useState(null);
  const [billing, setBilling] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await staffAPI.getDay();
      setDay(res.data);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load your day');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (id, fn, failMsg) => {
    if (busyId) return;
    setBusyId(id);
    try { await fn(); await load(); }
    catch (err) { alert(err.response?.data?.message || failMsg); }
    finally { setBusyId(null); }
  };
  const handleCallNext = () => act('call-next', () => businessAPI.callNext(), 'No one in your queue');
  const handleStart = (id) => act(id, () => businessAPI.startService(id), 'Could not start service');
  const handleNoShow = (id) => act(id, () => businessAPI.markQueueNoShow(id), 'Could not mark as no-show');
  const handleRequeue = (id) => act(id, () => businessAPI.requeueCustomer(id), 'Could not requeue');

  const handleSkip = async (id) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await businessAPI.skipCustomer(id);
      await load();
    } catch (err) {
      alert(err.response?.data?.message || 'Could not skip this customer');
    } finally {
      setBusyId(null);
    }
  };

  const confirmComplete = async (paid) => {
    if (!completeTarget || busyId) return;
    setBusyId(completeTarget._id);
    try {
      await businessAPI.completeAppointment(completeTarget._id, { paid });
      setCompleteTarget(null);
      await load();
    } catch (err) {
      alert(err.response?.data?.message || 'Could not complete this customer');
    } finally {
      setBusyId(null);
    }
  };

  const submitBill = async (payload) => {
    if (!billTarget || billing) return;
    setBilling(true);
    try {
      const res = await businessAPI.createQueueBill(billTarget._id, payload);
      setBillTarget(null);
      alert(`Bill ${res.data.bill.invoiceNo} created — ${res.data.bill.status}${res.data.bill.balanceDuePaise ? `, balance ₹${res.data.bill.balanceDuePaise / 100}` : ''}`);
      await load();
    } catch (err) {
      alert(err.response?.data?.message || 'Could not create bill');
    } finally { setBilling(false); }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-100 dark:border-zinc-800 text-center">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{error}</p>
        <button onClick={load} className="mt-4 h-9 px-4 rounded-xl bg-primary/10 text-primary text-xs font-semibold">
          Try again
        </button>
      </div>
    );
  }

  const appointments = day?.appointments || [];
  const queue = day?.queue || [];
  const stats = day?.stats || {};

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 tracking-tight">
            {day?.staff?.name ? `${day.staff.name}'s Day` : 'My Day'}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-0.5">
            {day?.business?.name} · {day?.date}
            {day?.staff?.role ? ` · ${day.staff.role}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {day?.queuePaused && <Badge variant="warning">Queue paused</Badge>}
          <button
            onClick={handleCallNext}
            disabled={day?.queuePaused || busyId === 'call-next' || !queue.some((q) => q.status === 'waiting')}
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl gradient-primary text-white text-xs font-semibold disabled:opacity-40 transition-colors"
          >
            <HiOutlineMegaphone className="w-4 h-4" /> Call Next
          </button>
          <button
            onClick={load}
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 transition-colors"
          >
            <HiOutlineArrowPath className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Appointments', value: stats.appointments ?? appointments.length },
          { label: 'Waiting', value: stats.waiting ?? 0 },
          { label: 'In Service', value: (stats.inService ?? 0) + (stats.called ?? 0) },
          { label: 'Completed', value: stats.completed ?? 0 },
        ].map((s) => (
          <div key={s.label} className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-100 dark:border-zinc-800">
            <p className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">{s.value}</p>
            <p className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider mt-0.5">{s.label}</p>
          </div>
        ))}
      </div>

      <section className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-100 dark:border-zinc-800">
        <h2 className="flex items-center gap-2 text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-4">
          <HiOutlineUsers className="w-4 h-4 text-primary" /> My Queue
        </h2>
        {queue.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400 text-center py-6">No one in your queue yet today.</p>
        ) : (
          <div className="space-y-2.5">
            {queue.map((q) => (
              <div key={String(q._id)} className="flex items-center gap-3 p-3.5 rounded-xl border border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-800/30">
                <div className="min-w-10 h-10 px-1.5 rounded-full gradient-primary flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                  {tokenLabel(q, day?.business)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 truncate">
                    {q.user?.name || q.walkInName || 'Walk-in'}
                  </p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {q.serviceName || 'Service'}{q.phone || q.user?.phone ? ` · ${q.phone || q.user.phone}` : ''}
                  </p>
                </div>
                <Badge variant={q.status}>{q.status.replace('_', ' ')}</Badge>
                {q.whatsappLink && ['waiting', 'called', 'in_service'].includes(q.status) && (
                  <a href={q.whatsappLink} target="_blank" rel="noreferrer"
                    className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors">
                    WhatsApp
                  </a>
                )}
                {['skipped', 'no_show'].includes(q.status) && (
                  <button onClick={() => handleRequeue(q._id)} disabled={busyId === q._id}
                    className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-primary bg-primary/10 hover:bg-primary/20 transition-colors disabled:opacity-50">
                    Requeue
                  </button>
                )}
                {['waiting', 'called', 'in_service'].includes(q.status) && (
                  <>
                    {q.status !== 'in_service' && (
                      <button onClick={() => handleStart(q._id)} disabled={busyId === q._id}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-primary bg-primary/10 hover:bg-primary/20 transition-colors disabled:opacity-50">
                        <HiOutlinePlay className="w-3.5 h-3.5" /> Start
                      </button>
                    )}
                    <button
                      onClick={() => setCompleteTarget(q)}
                      disabled={busyId === q._id}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white bg-emerald-500 hover:bg-emerald-600 transition-colors disabled:opacity-50"
                    >
                      <HiOutlineCheck className="w-3.5 h-3.5" /> Complete
                    </button>
                    {q.status !== 'in_service' && (
                    <button
                      onClick={() => handleSkip(q._id)}
                      disabled={busyId === q._id}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-500 bg-zinc-100 dark:bg-zinc-800 hover:text-red-500 transition-colors disabled:opacity-50"
                    >
                      <HiOutlineXMark className="w-3.5 h-3.5" /> Skip
                    </button>
                    )}
                    {q.status !== 'in_service' && (
                      <button onClick={() => handleNoShow(q._id)} disabled={busyId === q._id}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-500 bg-zinc-100 dark:bg-zinc-800 hover:text-red-500 transition-colors disabled:opacity-50">
                        No-show
                      </button>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-100 dark:border-zinc-800">
        <h2 className="flex items-center gap-2 text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-4">
          <HiOutlineCalendar className="w-4 h-4 text-primary" /> My Appointments Today
        </h2>
        {appointments.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400 text-center py-6">No appointments assigned to you today.</p>
        ) : (
          <div className="space-y-2.5">
            {appointments.map((a) => (
              <div key={String(a._id)} className="flex items-center gap-3 p-3.5 rounded-xl border border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-800/30">
                <div className="flex items-center gap-1.5 text-sm font-bold text-zinc-800 dark:text-zinc-200 flex-shrink-0">
                  <HiOutlineClock className="w-4 h-4 text-primary" /> {a.timeSlot}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 truncate">
                    {a.user?.name || a.customerName || 'Customer'}
                  </p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {a.serviceName || a.service}
                    {a.durationSnapshot ? ` · ${a.durationSnapshot} min` : ''}
                    {a.tokenNumber ? ` · Token ${a.tokenLabel || a.tokenNumber}` : ''}
                  </p>
                </div>
                <Badge variant={a.status}>{a.status.replaceAll('_', ' ')}</Badge>
              </div>
            ))}
          </div>
        )}
      </section>

      <CompleteModal
        open={!!completeTarget}
        label={completeTarget?.user?.name || completeTarget?.walkInName || 'this customer'}
        amountLabel={completeTarget?.priceSnapshotPaise ? String(completeTarget.priceSnapshotPaise / 100) : ''}
        busy={busyId === completeTarget?._id}
        onPaid={() => confirmComplete(true)}
        onUnpaid={() => confirmComplete(false)}
        onBill={() => { setBillTarget(completeTarget); setCompleteTarget(null); }}
        onClose={() => { if (!busyId) setCompleteTarget(null); }}
      />
      {billTarget && (
        <BillSheet
          open
          title="Complete & bill"
          customerLabel={billTarget.user?.name || billTarget.walkInName || ''}
          initialItems={[{
            kind: 'service',
            refId: billTarget.serviceId || null,
            name: billTarget.serviceName || 'Service',
            qty: 1,
            unitPricePaise: billTarget.priceSnapshotPaise || 0,
            barberId: billTarget.staffId || null,
            barberName: billTarget.staffName || '',
          }]}
          busy={billing}
          onSubmit={submitBill}
          onClose={() => { if (!billing) setBillTarget(null); }}
        />
      )}
    </div>
  );
}
