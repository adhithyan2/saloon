import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ownerAPI } from '../../services/api';
import { useSocket } from '../../context/SocketContext';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import CompleteModal from '../../components/owner/CompleteModal';
import BillSheet from '../../components/owner/BillSheet';
import WalkInModal from '../../components/owner/WalkInModal';
import { QueueStyleThumb, StyleReferenceModal } from '../../components/public/StyleGallery';
import { tokenLabel } from '../../utils/helpers';
import {
  HiOutlineUsers, HiOutlineCheck, HiOutlineXMark, HiOutlinePlus,
  HiOutlineClock, HiOutlineArrowPath, HiOutlineMegaphone,
  HiOutlinePlay, HiOutlinePause,
} from 'react-icons/hi2';

const custName = (item) => item?.customerName || item?.guestName || item?.walkInName
  || item?.customer?.name || item?.user?.name || 'Guest';
const custPhone = (item) => item?.customerPhone || item?.phone || item?.guestPhone
  || item?.customer?.phone || item?.user?.phone || '';

export default function QueuePage() {
  const socket = useSocket();
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showWalkIn, setShowWalkIn] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [skippingId, setSkippingId] = useState(null);
  const [checkingInId, setCheckingInId] = useState(null);
  const [noShowId, setNoShowId] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [billTarget, setBillTarget] = useState(null);
  const [billing, setBilling] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [queueForm, setQueueForm] = useState(null);
  const [styleRef, setStyleRef] = useState(null);
  const [savingQueueSettings, setSavingQueueSettings] = useState(false);

  useEffect(() => {
    const b = dashboard?.business;
    if (b && !queueForm) {
      setQueueForm({
        queueMergePolicy: b.settings?.queueMergePolicy || 'token_order',
        tokenPrefix: b.settings?.tokenPrefix ?? 'T-',
        maxDailyTokens: b.queueSettings?.maxDailyTokens ?? 100,
        maxQueuePerCustomer: b.queueSettings?.maxQueuePerCustomer ?? 1,
        noShowTimeoutMin: b.queueSettings?.noShowTimeoutMin ?? 0,
      });
    }
  }, [dashboard?.business, queueForm]);

  const saveQueueSettings = async () => {
    if (!queueForm || savingQueueSettings) return;
    setSavingQueueSettings(true);
    try {
      await ownerAPI.createOrUpdateProfile({
        settings: {
          queueMergePolicy: queueForm.queueMergePolicy,
          tokenPrefix: queueForm.tokenPrefix,
        },
        queueSettings: {
          maxDailyTokens: Number(queueForm.maxDailyTokens),
          maxQueuePerCustomer: Number(queueForm.maxQueuePerCustomer),
          noShowTimeoutMin: Number(queueForm.noShowTimeoutMin),
        },
      });
      await refresh();
    } catch (e) {
      alert(e.response?.data?.message || 'Could not save queue settings');
    } finally { setSavingQueueSettings(false); }
  };

  const loadDashboard = async () => {
    try {
      const res = await ownerAPI.getDashboard();
      setDashboard(res.data);
    } catch {} finally { setLoading(false); }
  };

  useEffect(() => { loadDashboard(); }, []);

  useEffect(() => {
    if (!socket || !dashboard?.business?._id) return;
    socket.emit('join-business-room', dashboard.business._id);
    const h = () => loadDashboard();
    socket.on('queue-refresh', h);
    socket.on('appointments-refresh', h);
    return () => { socket.off('queue-refresh', h); socket.off('appointments-refresh', h); };
  }, [socket, dashboard?.business?._id]);

  const refresh = async () => { try { const r = await ownerAPI.getDashboard(); setDashboard(r.data); } catch {} };
  const handleSkip = async (id) => {
    if (skippingId) return;
    setSkippingId(id);
    try { await ownerAPI.skipCustomer(id); await refresh(); }
    catch (e) { alert(e.response?.data?.message || 'Could not skip this customer'); }
    finally { setSkippingId(null); }
  };
  const handleCheckInAppt = async (id) => {
    if (checkingInId) return;
    setCheckingInId(id);
    try { await ownerAPI.checkInAppointment(id); await refresh(); }
    catch (e) { alert(e.response?.data?.message || 'Could not check in the appointment'); }
    finally { setCheckingInId(null); }
  };
  const handleNoShow = async (id) => {
    if (noShowId) return;
    if (!window.confirm('Mark this appointment as no-show? The customer will be notified.')) return;
    setNoShowId(id);
    try { await ownerAPI.markNoShow(id); await refresh(); }
    catch (e) { alert(e.response?.data?.message || 'Could not mark as no-show'); }
    finally { setNoShowId(null); }
  };
  const act = async (id, fn, failMsg) => {
    if (busyId) return;
    setBusyId(id);
    try { await fn(); await refresh(); }
    catch (e) { alert(e.response?.data?.message || failMsg); }
    finally { setBusyId(null); }
  };
  const handleStart = (id) => act(id, () => ownerAPI.startService(id), 'Could not start service');
  const handleQueueNoShow = (id) => act(id, () => ownerAPI.markQueueNoShow(id), 'Could not mark as no-show');
  const handleRequeue = (id) => act(id, () => ownerAPI.requeueCustomer(id), 'Could not requeue');
  const handleCallNext = () => act('call-next', () => ownerAPI.callNext(), 'No one in queue');
  const handleTogglePause = () => act('pause', () => ownerAPI.setQueuePaused(!queuePaused), 'Could not update queue pause');

  const { queue = [], business } = dashboard || {};
  const upcoming = dashboard?.todayAppointments || dashboard?.upcomingAppointments || [];
  const queuePaused = Boolean(dashboard?.queuePaused ?? business?.queueSettings?.isPaused);
  const serving = queue.filter(q => q.status === 'in_service' || q.status === 'called');
  const waiting = queue.filter(q => q.status === 'waiting');
  const completed = queue.filter(q => q.status === 'completed');
  const skipped = queue.filter(q => q.status === 'skipped' || q.status === 'no_show');
  const allDone = [...completed, ...skipped];

  const handleComplete = (id, item) => setCompleteTarget({ id, item });
  const confirmComplete = async (paid) => {
    if (!completeTarget || completing) return;
    setCompleting(true);
    try {
      await ownerAPI.completeAppointment(completeTarget.id, { paid });
      setCompleteTarget(null);
      await refresh();
    } catch (e) {
      alert(e.response?.data?.message || 'Could not complete the appointment');
    } finally { setCompleting(false); }
  };
  const submitBill = async (payload) => {
    if (!billTarget || billing) return;
    setBilling(true);
    try {
      const res = await ownerAPI.createQueueBill(billTarget.id, payload);
      setBillTarget(null);
      alert(`Bill ${res.data.bill.invoiceNo} created — ${res.data.bill.status}${res.data.bill.balanceDuePaise ? `, balance ₹${res.data.bill.balanceDuePaise / 100}` : ''}`);
      await refresh();
    } catch (e) {
      alert(e.response?.data?.message || 'Could not create bill');
    } finally { setBilling(false); }
  };

  if (loading) return <div className="flex items-center justify-center min-h-[400px]"><div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" /></div>;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 tracking-tight">Queue Management</h1>
        <div className="flex items-center gap-2 flex-wrap">
          {queuePaused && <Badge variant="warning">Queue paused</Badge>}
          <Button variant="outline" size="sm" onClick={refresh} className="gap-1.5"><HiOutlineArrowPath className="w-3.5 h-3.5" /> Refresh</Button>
          <Button variant="outline" size="sm" onClick={handleTogglePause} disabled={busyId === 'pause'} className="gap-1.5">
            {queuePaused ? <><HiOutlinePlay className="w-3.5 h-3.5" /> Resume</> : <><HiOutlinePause className="w-3.5 h-3.5" /> Pause</>}
          </Button>
          <Button variant="outline" size="sm" onClick={handleCallNext} disabled={waiting.length === 0 || queuePaused || busyId === 'call-next'} className="gap-1.5"><HiOutlineMegaphone className="w-3.5 h-3.5" /> Call Next</Button>
          <Button size="sm" onClick={() => setShowWalkIn(true)} className="gap-1.5"><HiOutlinePlus className="w-3.5 h-3.5" /> Walk-in</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Currently Serving', value: serving.length, icon: HiOutlineMegaphone, color: 'text-primary', bg: 'bg-primary/10' },
          { label: 'Waiting', value: waiting.length, icon: HiOutlineClock, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-500/10' },
          { label: 'Completed', value: completed.length, icon: HiOutlineCheck, color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-500/10' },
          { label: 'Skipped', value: skipped.length, icon: HiOutlineXMark, color: 'text-red-500', bg: 'bg-red-50 dark:bg-red-500/10' },
        ].map((s, i) => (
          <motion.div key={s.label} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}
            className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-4">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl ${s.bg} flex items-center justify-center`}>
                <s.icon className={`w-4 h-4 ${s.color}`} />
              </div>
              <div>
                <p className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">{s.value}</p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{s.label}</p>
              </div>
            </div>
          </motion.div>
        ))}
      </div>

      {upcoming.length > 0 && (
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Upcoming Appointments</h2>
            <span className="text-[11px] font-semibold text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1 rounded-full">{upcoming.length}</span>
          </div>
          <div className="space-y-2">
            {upcoming.map((a) => (
              <motion.div key={a._id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.02 }}
                className="flex items-center gap-4 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/50 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200 truncate">{custName(a)}</p>
                  <p className="text-[11px] text-zinc-400">
                    {a.service}{a.staffName ? ` · ${a.staffName}` : ''} · {a.timeSlot}
                    {a.expectedStartTime && a.expectedEndTime ? ` · ${a.expectedStartTime}–${a.expectedEndTime}` : ''}
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Expected window {a.arrivalWindowStart ? `from ${a.arrivalWindowStart.slice(11, 16)}` : ''}
                    {a.arrivalDeadline ? ` to ${a.arrivalDeadline.slice(11, 16)}` : ''}
                  </p>
                </div>
                {a.late ? <Badge variant="danger">Late</Badge> : null}
                {a.payment?.pending ? <Badge variant="warning">Payment pending</Badge> : null}
                <div className="flex gap-1.5">
                  <button onClick={() => handleCheckInAppt(a._id)} disabled={checkingInId === a._id}
                    className="px-2.5 py-1 text-[11px] font-semibold text-primary bg-primary/10 rounded-lg hover:bg-primary/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                    {checkingInId === a._id ? 'Checking in…' : 'Check In'}
                  </button>
                  <button onClick={() => handleNoShow(a._id)} disabled={noShowId === a._id}
                    className="px-2.5 py-1 text-[11px] font-semibold text-red-500 bg-red-50 dark:bg-red-500/10 rounded-lg hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                    {noShowId === a._id ? '…' : 'No-show'}
                  </button>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      )}

      {serving.length > 0 && (
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-primary/20 p-5 mb-6">
          <div className="flex items-center gap-2 mb-3">
            <span className="w-2.5 h-2.5 rounded-full bg-primary animate-pulse" />
            <h2 className="text-xs font-bold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">Now Serving</h2>
          </div>
          <div className="space-y-3">
            {serving.map((item) => (
              <div key={item._id} className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <p className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                    {custName(item)} <Badge variant="primary">{tokenLabel(item, business)}</Badge>{' '}
                    <Badge variant={item.status}>{item.status === 'in_service' ? 'In service' : 'Called'}</Badge>
                  </p>
                  <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {item.serviceName || item.service || 'Walk-in'}{item.staffName ? ` · ${item.staffName}` : ''} {item.timeSlot ? `· ${item.timeSlot}` : ''} {custPhone(item) ? `· ${custPhone(item)}` : ''}
                  </p>
                </div>
                <QueueStyleThumb item={item} onOpen={setStyleRef} size="w-14 h-14" />
                <div className="flex gap-2 flex-wrap">
                  {item.whatsappLink && (
                    <a href={item.whatsappLink} target="_blank" rel="noreferrer"
                      className="px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors">
                      WhatsApp token
                    </a>
                  )}
                  {item.status === 'called' && (
                    <Button variant="outline" size="sm" onClick={() => handleStart(item._id)} disabled={busyId === item._id} className="gap-1.5"><HiOutlinePlay className="w-3.5 h-3.5" /> Start</Button>
                  )}
                  <Button variant="success" size="sm" onClick={() => handleComplete(item._id, item)} disabled={completing} className="gap-1.5"><HiOutlineCheck className="w-3.5 h-3.5" /> Done</Button>
                  {item.status === 'called' && (
                    <Button variant="danger" size="sm" onClick={() => handleQueueNoShow(item._id)} disabled={busyId === item._id} className="gap-1.5"><HiOutlineXMark className="w-3.5 h-3.5" /> No-show</Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-6 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Waiting Queue</h2>
          <span className="text-[11px] font-semibold text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1 rounded-full">{waiting.length}</span>
        </div>
        {waiting.length > 0 ? (
          <div className="space-y-2">
            {waiting.map((item, i) => (
              <motion.div key={item._id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.03 }}
                className="flex items-center gap-4 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/50 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors">
                <span className="w-8 h-8 rounded-lg bg-primary/10 text-primary text-xs font-bold flex items-center justify-center">{i + 1}</span>
                <div className="w-9 h-9 rounded-full bg-zinc-200 dark:bg-zinc-700 flex items-center justify-center text-xs font-bold text-zinc-600 dark:text-zinc-300">
                  {custName(item).charAt(0).toUpperCase()}
                </div>
                <QueueStyleThumb item={item} onOpen={setStyleRef} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200 truncate">{custName(item)}</p>
                  <p className="text-[11px] text-zinc-400">
                    {item.serviceName || item.service || 'Walk-in'}{item.staffName ? ` · ${item.staffName}` : ''} {item.timeSlot ? `· ${item.timeSlot}` : ''} {custPhone(item) ? `· ${custPhone(item)}` : ''}
                  </p>
                  {item.estimatedWaitTime != null && (
                    <p className="text-[11px] text-primary font-medium mt-0.5">
                      ETA {item.estimatedWaitTime} min{item.peopleAhead > 0 ? ` · ${item.peopleAhead} ahead` : ''}
                    </p>
                  )}
                </div>
                <Badge variant="warning">{tokenLabel(item, business)}</Badge>
                <div className="flex gap-1.5 flex-wrap justify-end">
                  {item.whatsappLink && (
                    <a href={item.whatsappLink} target="_blank" rel="noreferrer" className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors">WhatsApp</a>
                  )}
                  <button onClick={() => handleStart(item._id)} disabled={busyId === item._id} className="px-2.5 py-1 text-[11px] font-semibold text-primary bg-primary/10 rounded-lg hover:bg-primary/20 transition-colors disabled:opacity-40">Start</button>
                  <button onClick={() => handleComplete(item._id, item)} disabled={completing} className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors disabled:opacity-40">Done</button>
                  <button onClick={() => handleSkip(item._id)} disabled={skippingId === item._id} className="px-2.5 py-1 text-[11px] font-semibold text-red-500 bg-red-50 dark:bg-red-500/10 rounded-lg hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors disabled:opacity-40">{skippingId === item._id ? '…' : 'Skip'}</button>
                  <button onClick={() => handleQueueNoShow(item._id)} disabled={busyId === item._id} className="px-2.5 py-1 text-[11px] font-semibold text-red-500 bg-red-50 dark:bg-red-500/10 rounded-lg hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors disabled:opacity-40">No-show</button>
                </div>
              </motion.div>
            ))}
          </div>
        ) : (
          <div className="text-center py-10">
            <HiOutlineUsers className="w-6 h-6 text-zinc-300 dark:text-zinc-600 mx-auto mb-2" />
            <p className="text-sm text-zinc-500 dark:text-zinc-400">No one waiting</p>
          </div>
        )}
      </div>

      {queueForm && (
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-6 mb-6">
          <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mb-1">Queue Settings</h2>
          <p className="text-[11px] text-zinc-400 mb-4">
            Ordering policy for appointments + walk-ins. Caps: 0 = unlimited.
            No-show timeout auto-marks called customers who never start (0 = off).
          </p>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              Ordering policy
              <select value={queueForm.queueMergePolicy}
                onChange={(e) => setQueueForm({ ...queueForm, queueMergePolicy: e.target.value })}
                className="mt-1 w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100">
                <option value="token_order">Token order</option>
                <option value="appointment_priority">Appointment priority</option>
                <option value="barber_fairness">Barber fairness</option>
              </select>
            </label>
            {[
              ['tokenPrefix', 'Token prefix', 'text'],
              ['maxDailyTokens', 'Max tokens / day', 'number'],
              ['maxQueuePerCustomer', 'Max active / customer', 'number'],
              ['noShowTimeoutMin', 'No-show timeout (min)', 'number'],
            ].map(([field, label, type]) => (
              <label key={field} className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                {label}
                <input type={type} min={type === 'number' ? 0 : undefined} value={queueForm[field]}
                  onChange={(e) => setQueueForm({ ...queueForm, [field]: e.target.value })}
                  className="mt-1 w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100" />
              </label>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <Button size="sm" onClick={saveQueueSettings} disabled={savingQueueSettings}>
              {savingQueueSettings ? 'Saving...' : 'Save queue settings'}
            </Button>
          </div>
        </div>
      )}

      {allDone.length > 0 && (
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">History</h2>
            <span className="text-[11px] font-semibold text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1 rounded-full">{allDone.length}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-zinc-100 dark:border-zinc-800">
                  {['Token', 'Customer', 'Status', 'Service', ''].map(h => (
                    <th key={h} className="text-left text-[10px] font-bold text-zinc-400 dark:text-zinc-500 pb-3 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {allDone.map(item => (
                  <tr key={item._id} className="border-b border-zinc-50 dark:border-zinc-800/50 last:border-0">
                    <td className="py-2.5 text-sm font-mono text-zinc-600 dark:text-zinc-400">{tokenLabel(item, business)}</td>
                    <td className="py-2.5 text-sm text-zinc-700 dark:text-zinc-300">{custName(item)}</td>
                    <td className="py-2.5"><Badge variant={item.status}>{item.status.replace('_', ' ')}</Badge></td>
                    <td className="py-2.5 text-sm text-zinc-500 dark:text-zinc-400">
                      {item.serviceName || item.service || '—'}{item.actualDurationMin != null ? ` · ${item.actualDurationMin} min` : ''}
                    </td>
                    <td className="py-2.5 text-right">
                      {['skipped', 'no_show'].includes(item.status) && (
                        <button onClick={() => handleRequeue(item._id)} disabled={busyId === item._id}
                          className="px-2.5 py-1 text-[11px] font-semibold text-primary bg-primary/10 rounded-lg hover:bg-primary/20 transition-colors disabled:opacity-40">
                          Requeue
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AnimatePresence>
        <CompleteModal
          open={!!completeTarget}
          label={completeTarget?.item ? custName(completeTarget.item) : 'this customer'}
          amountLabel={completeTarget?.item?.appointmentAmount ? String(completeTarget.item.appointmentAmount) : ''}
          busy={completing}
          onPaid={() => confirmComplete(true)}
          onUnpaid={() => confirmComplete(false)}
          onBill={() => { setBillTarget(completeTarget); setCompleteTarget(null); }}
          onClose={() => { if (!completing) setCompleteTarget(null); }}
        />
        {billTarget && (
          <BillSheet
            open
            title="Complete & bill"
            customerLabel={billTarget.item ? custName(billTarget.item) : ''}
            initialItems={[{
              kind: 'service',
              refId: billTarget.item?.serviceId || null,
              name: billTarget.item?.serviceName || billTarget.item?.service || 'Service',
              qty: 1,
              unitPricePaise: billTarget.item?.priceSnapshotPaise || 0,
              barberId: billTarget.item?.staffId || null,
              barberName: billTarget.item?.staffName || '',
            }]}
            services={business?.services || []}
            defaultTaxPercent={business?.settings?.taxPercent || 0}
            busy={billing}
            onSubmit={submitBill}
            onClose={() => { if (!billing) setBillTarget(null); }}
          />
        )}
        {showWalkIn && (
          <WalkInModal business={business} onClose={() => setShowWalkIn(false)} onAdded={refresh} />
        )}
      <StyleReferenceModal style={styleRef} onClose={() => setStyleRef(null)} />
      </AnimatePresence>
    </motion.div>
  );
}
