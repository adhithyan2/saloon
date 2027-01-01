import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { businessAPI } from '../../services/api';
import Button from '../ui/Button';

const inputClass = 'w-full h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';

/**
 * Phase 3 walk-in registration v2: name + optional phone (links/creates
 * the salon customer profile), service, barber (specific / any / unassigned)
 * and an optional price override. Name-only still works (legacy).
 */
export default function WalkInModal({ business, onClose, onAdded }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [staffId, setStaffId] = useState('any');
  const [price, setPrice] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [known, setKnown] = useState(null);

  const services = useMemo(
    () => (business?.services || []).filter((s) => s.isAvailable !== false),
    [business]
  );
  const selectedService = services.find((s) => String(s._id) === String(serviceId));
  const barbers = useMemo(() => (business?.staff || []).filter((m) => {
    if (m.isActive === false) return false;
    if (!serviceId) return true;
    const assigned = (m.services || []).map(String);
    return assigned.length === 0 || assigned.includes(String(serviceId));
  }), [business, serviceId]);

  // Phase 5: recognise a repeat walk-in by phone and show their history hint.
  useEffect(() => {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) { setKnown(null); return undefined; }
    const t = setTimeout(() => {
      businessAPI.lookupCustomer(digits)
        .then((res) => setKnown(res.data.customer || null))
        .catch(() => setKnown(null));
    }, 350);
    return () => clearTimeout(t);
  }, [phone]);

  const submit = async () => {
    if (!name.trim() || adding) return;
    setAdding(true);
    setError('');
    try {
      const payload = { name: name.trim() };
      if (phone.trim()) payload.phone = phone.trim();
      if (serviceId) payload.serviceId = serviceId;
      if (staffId) payload.staffId = staffId;
      if (price !== '') payload.price = Number(price);
      const res = await businessAPI.addWalkIn(payload);
      onAdded?.(res.data.queue);
      onClose?.();
    } catch (e) {
      setError(e.response?.data?.message || 'Could not add walk-in');
    } finally {
      setAdding(false);
    }
  };

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
      <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-zinc-900 rounded-2xl p-6 w-full max-w-sm border border-zinc-100 dark:border-zinc-800 shadow-xl">
        <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100 mb-4">Add Walk-in Customer</h3>
        <div className="space-y-3">
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name"
            className={inputClass} autoFocus />
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (optional, for token WhatsApp)"
            className={inputClass} />
          {known && (
            <div className="rounded-xl bg-primary/10 px-4 py-3 text-xs text-zinc-700 dark:text-zinc-200">
              <span className="font-bold">Repeat customer:</span> {known.name} · {known.visitCount || 0} visits
              {known.lastService ? ` · last ${known.lastService}` : ''}
              {known.lastBarber ? ` with ${known.lastBarber}` : ''}
              {known.preferences ? <span className="block mt-1 text-zinc-500">{known.preferences}</span> : null}
              {!name && (
                <button type="button" className="block mt-1 font-semibold text-primary"
                  onClick={() => setName(known.name)}>Use name {known.name}</button>
              )}
            </div>
          )}
          <select value={serviceId} onChange={(e) => { setServiceId(e.target.value); setPrice(''); }} className={inputClass}>
            <option value="">Service (optional)</option>
            {services.map((s) => (
              <option key={s._id} value={s._id}>{s.name} · ₹{s.price} · {s.duration} min</option>
            ))}
          </select>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)} className={inputClass}>
            <option value="any">Any barber (auto-assign)</option>
            <option value="">Unassigned (route later)</option>
            {barbers.map((m) => (
              <option key={m._id} value={m._id}>{m.name}</option>
            ))}
          </select>
          <input type="number" min="0" value={price} onChange={(e) => setPrice(e.target.value)}
            placeholder={selectedService ? `Price ₹ (default ${selectedService.price})` : 'Price ₹ (optional)'}
            className={inputClass} />
          {error && <p className="text-xs font-medium text-red-500">{error}</p>}
        </div>
        <div className="flex gap-2 mt-4">
          <Button variant="outline" className="flex-1" onClick={onClose}>Cancel</Button>
          <Button className="flex-1" onClick={submit} disabled={adding || !name.trim()}>
            {adding ? 'Adding...' : 'Add to Queue'}
          </Button>
        </div>
      </motion.div>
    </motion.div>
  );
}
