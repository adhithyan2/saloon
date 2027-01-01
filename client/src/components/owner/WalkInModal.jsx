import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { QRCodeCanvas } from 'qrcode.react';
import { ownerAPI } from '../../services/api';
import Button from '../ui/Button';
import { cleanPhone, isValidPhone, absoluteTrackingUrl, normalizeGuestResult } from '../../utils/salon';
import { useStyles } from '../public/StyleGallery';

const inputClass = 'w-full h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';

/**
 * Walk-in registration: name + phone (phone is the customer's identity —
 * it links/creates their regular-customer profile and powers the tracking
 * link), service, barber and an optional price override. On success the
 * owner gets the token + tracking QR/link to hand to the customer.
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
  const [result, setResult] = useState(null);
  const [styleId, setStyleId] = useState('');
  const { styles } = useStyles();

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

  // Recognise a repeat walk-in by phone and show their history hint.
  useEffect(() => {
    const digits = cleanPhone(phone);
    if (digits.length < 10) { setKnown(null); return undefined; }
    const t = setTimeout(() => {
      ownerAPI.lookupCustomer(digits)
        .then((res) => setKnown(res.data.customer || null))
        .catch(() => setKnown(null));
    }, 350);
    return () => clearTimeout(t);
  }, [phone]);

  const submit = async () => {
    if (!name.trim() || adding) return;
    if (!isValidPhone(phone)) {
      setError('Enter the customer\'s 10-digit mobile number — their token tracking works on it.');
      return;
    }
    setAdding(true);
    setError('');
    try {
      const payload = { name: name.trim(), phone: cleanPhone(phone) };
      if (serviceId) payload.serviceId = serviceId;
      if (staffId) payload.staffId = staffId;
      if (price !== '') payload.price = Number(price);
      if (styleId) payload.styleId = styleId;
      const res = await ownerAPI.addWalkIn(payload);
      const normalized = normalizeGuestResult(res.data);
      const queue = res.data.queue || {};
      setResult({
        ...normalized,
        queueId: normalized.queueId || queue._id || queue.id || null,
        tokenLabel: normalized.tokenLabel !== '—'
          ? normalized.tokenLabel
          : (queue.tokenLabel || (queue.tokenNumber != null ? `T-${queue.tokenNumber}` : '—')),
        trackingUrl: res.data.trackingUrl || queue.trackingUrl || null,
        whatsappLink: res.data.whatsappLink || queue.whatsappLink || null,
        isRegular: normalized.isRegular || Boolean(known && (known.visitCount || 0) >= 2),
        visitCount: normalized.visitCount ?? known?.visitCount ?? null,
      });
      onAdded?.(queue);
    } catch (e) {
      setError(e.response?.data?.message || 'Could not add walk-in');
    } finally {
      setAdding(false);
    }
  };

  const trackUrl = result?.queueId
    ? absoluteTrackingUrl(result.queueId, phone, result.trackingUrl)
    : null;
  const waUrl = result?.whatsappLink
    || (trackUrl
      ? `https://wa.me/91${cleanPhone(phone)}?text=${encodeURIComponent(`Your salon token is ${result.tokenLabel}. Track your turn: ${trackUrl}`)}`
      : null);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}>
      <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-zinc-900 rounded-3xl p-6 w-full max-w-sm border border-amber-400/20 shadow-2xl max-h-[92vh] overflow-y-auto">
        {!result ? (
          <>
            <h3 className="text-base font-extrabold text-zinc-50 mb-1">Add walk-in customer</h3>
            <p className="text-xs text-zinc-500 mb-4">Phone number = their token tracking + regular-customer record.</p>
            <div className="space-y-3">
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name"
                className={inputClass} autoFocus />
              <input type="tel" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value)}
                placeholder="Mobile number (10-digit)" className={inputClass} />
              {known && (
                <div className="rounded-xl bg-primary/10 border border-amber-400/20 px-4 py-3 text-xs text-zinc-200">
                  <span className="font-bold text-amber-300">★ Regular customer:</span> {known.name} · {known.visitCount || 0} visits
                  {known.lastService ? ` · last ${known.lastService}` : ''}
                  {known.lastBarber ? ` with ${known.lastBarber}` : ''}
                  {known.preferences ? <span className="block mt-1 text-zinc-400">{known.preferences}</span> : null}
                  {!name && (
                    <button type="button" className="block mt-1 font-semibold text-amber-300"
                      onClick={() => setName(known.name)}>Use name {known.name}</button>
                  )}
                </div>
              )}
              <select value={serviceId} onChange={(e) => { setServiceId(e.target.value); setPrice(''); }} className={inputClass}>
                <option value="">Haircut type (optional)</option>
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
              {styles.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold text-zinc-400 mb-1.5">Style photo (optional)</p>
                  <div className="flex gap-2 overflow-x-auto pb-1.5">
                    <button type="button" onClick={() => setStyleId('')}
                      className={`flex-shrink-0 w-14 rounded-xl border py-2.5 text-[10px] font-semibold ${!styleId ? 'border-amber-300 bg-amber-400/10 text-amber-200' : 'border-zinc-800 text-zinc-500'}`}>
                      None
                    </button>
                    {styles.map((st) => (
                      <button key={st.id} type="button" onClick={() => setStyleId(st.id)}
                        aria-label={`Choose ${st.name} style`} aria-pressed={styleId === st.id}
                        className={`flex-shrink-0 w-14 rounded-xl overflow-hidden border ${styleId === st.id ? 'border-amber-300 ring-2 ring-amber-400/40' : 'border-zinc-800'}`}>
                        <img src={st.image} alt={st.alt || st.name} loading="lazy" className="w-full h-12 object-cover object-top" />
                        <span className="block px-1 py-1 text-[9px] font-bold leading-tight text-zinc-100 bg-zinc-900">{st.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <input type="number" min="0" value={price} onChange={(e) => setPrice(e.target.value)}
                placeholder={selectedService ? `Price ₹ (default ${selectedService.price})` : 'Price ₹ (optional)'}
                className={inputClass} />
              {error && <p className="text-xs font-medium text-red-400">{error}</p>}
            </div>
            <div className="flex gap-2 mt-5">
              <Button variant="outline" className="flex-1" onClick={onClose}>Cancel</Button>
              <Button className="flex-1" onClick={submit} disabled={adding || !name.trim() || !isValidPhone(phone)}>
                {adding ? 'Adding…' : 'Add & get token'}
              </Button>
            </div>
          </>
        ) : (
          <div className="text-center">
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-300">
              {result.isRegular ? '★ Regular customer · token' : 'Token'}
            </p>
            <p className="text-6xl font-extrabold gradient-text leading-none mt-2">{result.tokenLabel}</p>
            <p className="mt-2.5 text-sm text-zinc-400">
              {name.trim()} · {cleanPhone(phone)}
              {result.aheadCount != null ? ` · ${result.aheadCount} ahead` : ''}
              {result.etaMinutes != null ? ` · ~${result.etaMinutes} min` : ''}
            </p>
            {trackUrl && (
              <>
                <div className="mt-5 inline-block p-3 bg-white rounded-2xl">
                  <QRCodeCanvas value={trackUrl} size={150} level="M" bgColor="#ffffff" fgColor="#14100a" />
                </div>
                <p className="mt-3 text-xs text-zinc-400">Customer scans this to track their turn —<br />alert when 1 person is ahead.</p>
                <p className="mt-2 text-[11px] text-zinc-600 break-all">{trackUrl}</p>
              </>
            )}
            {waUrl && (
              <a href={waUrl} target="_blank" rel="noreferrer"
                className="mt-4 w-full py-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 font-semibold flex items-center justify-center hover:bg-emerald-500/25 transition-colors">
                Send token on WhatsApp
              </a>
            )}
            <Button className="w-full mt-3" onClick={onClose}>Done</Button>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
