import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  HiOutlineArrowLeft, HiOutlineArrowRight, HiOutlineCheck, HiOutlineClock,
  HiOutlineTicket, HiOutlineBell, HiOutlineUsers, HiOutlineBolt, HiOutlineCalendarDays,
} from 'react-icons/hi2';
import { salonAPI, guestAPI } from '../../services/api';
import {
  normalizeSalon, formatClock, nextDays, dateKey, cleanPhone, isValidPhone,
  saveLastBooking, trackingPath, absoluteTrackingUrl, normalizeGuestResult,
  requestNotificationPermission, serviceId, barberId,
} from '../../utils/salon';
import { PublicHeader, PublicFooter, BarberPole } from '../../components/public/chrome';
import { useStyles } from '../../components/public/StyleGallery';
import { FINDER_PHOTO_KEY } from '../../utils/salon';

const STEPS = ['Haircut', 'Barber', 'Slot', 'Your details'];

export default function BookPage() {
  const [params] = useSearchParams();
  const [mode, setMode] = useState(params.get('mode') === 'queue' ? 'queue' : 'book');
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [step, setStep] = useState(0);
  const [service, setService] = useState(null);
  const [barber, setBarber] = useState('any');
  const [date, setDate] = useState(dateKey(0));
  const [slots, setSlots] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [timeSlot, setTimeSlot] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const { styles } = useStyles();
  const [styleId, setStyleId] = useState(params.get('style') || '');
  const selectedStyle = styles.find((st) => st.id === styleId) || null;
  // Selfie from the style finder (session only). Uploaded to the salon
  // ONLY if the guest ticks share consent below.
  const [finderPhoto, setFinderPhoto] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(FINDER_PHOTO_KEY) || 'null'); } catch { return null; }
  });
  const [sharePhoto, setSharePhoto] = useState(Boolean(finderPhoto?.share));
  const [notifState, setNotifState] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  useEffect(() => {
    salonAPI.getSalon()
      .then((res) => {
        const normalized = normalizeSalon(res.data);
        setData(normalized);
        const wantedService = params.get('service');
        const found = normalized.services.find((s) => serviceId(s) === wantedService)
          || normalized.services[0] || null;
        setService(found);
        const wantedBarber = params.get('barber');
        if (wantedBarber && normalized.barbers.some((b) => barberId(b) === wantedBarber)) {
          setBarber(wantedBarber);
        }
      })
      .catch((e) => setLoadError(e.response?.data?.message || 'Salon is not available right now.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Arriving from "Book this style": preselect the style's service.
  useEffect(() => {
    if (!selectedStyle?.serviceId || !data) return;
    if (params.get('service')) return;
    const match = data.services.find((sv) => serviceId(sv) === selectedStyle.serviceId);
    if (match && serviceId(service) !== selectedStyle.serviceId) setService(match);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStyle?.id, data]);

  const eligibleBarbers = useMemo(() => {
    const all = data?.barbers || [];
    if (!service?._id) return all;
    return all.filter((b) => {
      const assigned = (b.services || []).map(String);
      return assigned.length === 0 || assigned.includes(String(service._id));
    });
  }, [data, service]);

  const fetchSlots = useCallback(async () => {
    if (!service || mode !== 'book') return;
    setSlotsLoading(true);
    setSlotsError('');
    setTimeSlot('');
    try {
      const res = await salonAPI.getSlots({
        date,
        service: service.name,
        serviceId: serviceId(service),
        staff: barber === 'any' ? undefined : barber,
        staffId: barber,
      });
      const raw = res.data.slots || res.data.availableSlots || [];
      setSlots(raw.map((s) => (typeof s === 'string'
        ? { time: s, available: true }
        : { time: s.time || s.timeSlot || s.slot, available: s.available !== false && !s.booked })));
    } catch (e) {
      setSlots([]);
      setSlotsError(e.response?.data?.message || 'Could not load time slots. Try another day.');
    } finally {
      setSlotsLoading(false);
    }
  }, [service, date, barber, mode]);

  useEffect(() => { fetchSlots(); }, [fetchSlots]);

  const slotGroups = useMemo(() => {
    const groups = { Morning: [], Afternoon: [], Evening: [] };
    slots.forEach((slot) => {
      if (!slot.time) return;
      const hour = parseInt(String(slot.time).split(':')[0], 10);
      if (hour < 12) groups.Morning.push(slot);
      else if (hour < 16) groups.Afternoon.push(slot);
      else groups.Evening.push(slot);
    });
    return Object.entries(groups).filter(([, list]) => list.length > 0);
  }, [slots]);

  const canNext = [
    Boolean(service),
    true,
    mode === 'queue' || Boolean(timeSlot),
    name.trim().length >= 2 && isValidPhone(phone),
  ][step];

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      let customerPhotoUrl = '';
      if (finderPhoto?.dataUrl && sharePhoto) {
        const blob = await (await fetch(finderPhoto.dataUrl)).blob();
        const uploadRes = await guestAPI.uploadPhoto(blob);
        customerPhotoUrl = uploadRes.data.url;
      }
      const payload = {
        name: name.trim(),
        phone: cleanPhone(phone),
        serviceId: serviceId(service),
        staffId: barber,
        ...(styleId ? { styleId } : {}),
        ...(customerPhotoUrl
          ? { shareCustomerPhoto: true, customerPhotoUrl }
          : {}),
      };
      const res = mode === 'queue'
        ? await guestAPI.joinQueue(payload)
        : await guestAPI.book({ ...payload, date, timeSlot });
      const normalized = normalizeGuestResult(res.data);
      if (!normalized.queueId) throw new Error('Booking saved but no token was returned. Please call the salon.');
      saveLastBooking({
        queueId: normalized.queueId,
        phone: cleanPhone(phone),
        tokenLabel: normalized.tokenLabel,
        serviceName: service?.name,
        date: mode === 'book' ? date : dateKey(0),
        timeSlot: mode === 'book' ? timeSlot : null,
      });
      try { sessionStorage.removeItem(FINDER_PHOTO_KEY); } catch { /* ignore */ }
      setResult(normalized);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e.response?.data?.message || e.message || 'Could not book. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const askNotifications = async () => {
    setNotifState(await requestNotificationPermission());
  };

  /* ---------------- success ---------------- */
  if (result) {
    const trackUrl = absoluteTrackingUrl(result.queueId, phone, result.trackingUrl);
    const waText = encodeURIComponent(
      `My salon token is ${result.tokenLabel}. Track my turn here: ${trackUrl}`
    );
    return (
      <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
        <PublicHeader name={data?.name} />
        <main className="max-w-xl mx-auto px-4 py-12 text-center">
          <div className="glass-card rounded-[28px] p-7 sm:p-9">
            <span className="inline-flex w-14 h-14 rounded-2xl gradient-primary items-center justify-center">
              <HiOutlineCheck className="w-7 h-7" />
            </span>
            <h1 className="mt-4 text-2xl font-extrabold">
              {result.isRegular ? `Welcome back, ${name.trim().split(' ')[0]}!` : 'You are in the queue!'}
            </h1>
            <p className="mt-1.5 text-sm text-zinc-400">
              {service?.name}
              {mode === 'book' ? ` · ${date} at ${formatClock(timeSlot)}` : ' · walk-in queue'}
              {result.visitCount ? ` · visit #${result.visitCount}` : ''}
            </p>

            <p className="mt-7 text-[11px] font-bold uppercase tracking-[0.25em] text-amber-300">Your token</p>
            <p className="text-6xl sm:text-7xl font-extrabold gradient-text leading-none mt-1">{result.tokenLabel}</p>

            <div className="mt-7 grid grid-cols-2 gap-3">
              <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-4">
                <p className="text-2xl font-extrabold">{result.aheadCount ?? '—'}</p>
                <p className="text-[11px] uppercase tracking-wider text-zinc-500">People ahead</p>
              </div>
              <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-4">
                <p className="text-2xl font-extrabold">{result.etaMinutes != null ? `~${result.etaMinutes}m` : '—'}</p>
                <p className="text-[11px] uppercase tracking-wider text-zinc-500">Estimated wait</p>
              </div>
            </div>

            {selectedStyle && (
              <div className="mt-5 flex items-center gap-4 rounded-2xl bg-white/[0.04] border border-amber-400/15 p-3.5 text-left">
                <img src={selectedStyle.image} alt={selectedStyle.alt || selectedStyle.name}
                  className="w-16 h-16 rounded-xl object-cover object-top flex-shrink-0" />
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-300">Your style</p>
                  <p className="font-extrabold text-zinc-50">{selectedStyle.name}</p>
                  <p className="text-xs text-zinc-400">Your barber sees this photo with your token.</p>
                </div>
              </div>
            )}

            {result.isCalled ? (
              <p className="mt-5 rounded-2xl bg-amber-400/15 border border-amber-300/40 text-amber-200 font-bold px-4 py-3">
                Your turn is now — please come to the chair!
              </p>
            ) : result.aheadCount === 1 || result.isNext ? (
              <p className="mt-5 rounded-2xl bg-amber-400/15 border border-amber-300/40 text-amber-200 font-bold px-4 py-3">
                1 person ahead — please reach the salon now.
              </p>
            ) : (
              <p className="mt-5 text-sm text-zinc-400">
                Keep the tracking page open — we will alert you when one person is ahead.
              </p>
            )}

            <Link
              to={trackingPath(result.queueId, phone)}
              className="mt-6 w-full py-4 rounded-2xl gradient-primary font-bold flex items-center justify-center gap-2 hover:brightness-110 transition"
            >
              <HiOutlineTicket className="w-5 h-5" /> Track my token live
            </Link>

            {notifState === 'default' && (
              <button
                type="button"
                onClick={askNotifications}
                className="mt-3 w-full py-3.5 rounded-2xl border border-amber-400/40 text-amber-200 font-semibold flex items-center justify-center gap-2 hover:bg-amber-400/10 transition-colors"
              >
                <HiOutlineBell className="w-5 h-5" /> Notify me when 1 person is ahead
              </button>
            )}
            {notifState === 'granted' && (
              <p className="mt-3 text-xs text-emerald-300 inline-flex items-center gap-1.5">
                <HiOutlineBell className="w-4 h-4" /> Notifications on — we will buzz you at the right time.
              </p>
            )}
            {notifState === 'denied' && (
              <p className="mt-3 text-xs text-zinc-500">
                Notifications are blocked in your browser — keep the tracking page open instead.
              </p>
            )}

            <a
              href={`https://wa.me/?text=${waText}`}
              target="_blank"
              rel="noreferrer"
              className="mt-3 w-full py-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 font-semibold flex items-center justify-center hover:bg-emerald-500/25 transition-colors"
            >
              Share token on WhatsApp
            </a>
            <p className="mt-4 text-[11px] text-zinc-600 break-all">{trackUrl}</p>
          </div>
        </main>
        <PublicFooter name={data?.name} />
      </div>
    );
  }

  /* ---------------- booking wizard ---------------- */
  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
      <PublicHeader name={data?.name} />
      <main className="max-w-3xl mx-auto px-4 py-8 sm:py-12">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-amber-300">
          <HiOutlineArrowLeft className="w-4 h-4" /> Back to salon
        </Link>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight">
          Book your <span className="gradient-text">haircut</span>
        </h1>
        <p className="mt-1.5 text-sm text-zinc-400">No account, no password — just your name and phone number.</p>

        {loadError && (
          <p className="mt-5 rounded-2xl bg-red-500/10 border border-red-400/30 text-red-200 text-sm px-4 py-3">{loadError}</p>
        )}

        {/* mode toggle */}
        <div className="mt-6 grid grid-cols-2 gap-2 p-1.5 rounded-2xl glass-card">
          {[
            { id: 'book', label: 'Book a slot', icon: HiOutlineCalendarDays },
            { id: 'queue', label: 'Join queue now', icon: HiOutlineBolt },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => { setMode(m.id); setError(''); }}
              className={`py-3 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors ${
                mode === m.id ? 'gradient-primary' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <m.icon className="w-4.5 h-4.5" /> {m.label}
            </button>
          ))}
        </div>
        {mode === 'queue' && data?.live && (
          <p className="mt-3 text-sm text-zinc-400 inline-flex items-center gap-2">
            <HiOutlineUsers className="w-4.5 h-4.5 text-amber-300" />
            {data.live.waiting} waiting now
            {data.live.estimatedWait != null ? ` · ~${data.live.estimatedWait} min wait` : ''}
            {data.live.nowServing ? ` · serving ${data.live.nowServing}` : ''}
          </p>
        )}

        {/* stepper */}
        <ol className="mt-7 flex items-center gap-1.5">
          {STEPS.map((label, i) => (
            <li key={label} className="flex-1">
              <button
                type="button"
                disabled={i > step}
                onClick={() => setStep(i)}
                className="w-full text-left"
              >
                <span className={`block h-1.5 rounded-full ${i <= step ? 'bg-amber-400' : 'bg-zinc-800'}`} />
                <span className={`mt-1.5 block text-[11px] font-semibold ${i === step ? 'text-amber-300' : 'text-zinc-500'}`}>
                  {i + 1}. {label}
                </span>
              </button>
            </li>
          ))}
        </ol>

        <div className="mt-6 glass-card rounded-[28px] p-5 sm:p-7">
          {!data && !loadError && (
            <div className="py-14 flex justify-center">
              <div className="w-7 h-7 border-2 border-amber-400/25 border-t-amber-400 rounded-full animate-spin" />
            </div>
          )}

          {data && step === 0 && (
            <div>
              <h2 className="font-bold text-lg">Which haircut?</h2>
              {styles.length > 0 && (
                <div className="mt-4">
                  <p className="text-xs font-semibold text-zinc-400">
                    Pick a style photo <span className="font-normal text-zinc-500">(optional — your barber will see it)</span>
                  </p>
                  <div className="mt-2.5 flex gap-2.5 overflow-x-auto pb-2 -mx-1 px-1">
                    <button
                      type="button"
                      onClick={() => setStyleId('')}
                      className={`flex-shrink-0 w-[72px] rounded-2xl border py-3 text-[11px] font-semibold transition-all ${
                        !styleId ? 'border-amber-300 bg-amber-400/10 text-amber-200' : 'border-zinc-800 bg-white/[0.03] text-zinc-500 hover:border-amber-400/40'
                      }`}
                    >
                      No photo
                    </button>
                    {styles.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setStyleId(st.id);
                          const match = data.services.find((sv) => serviceId(sv) === st.serviceId);
                          if (match) setService(match);
                        }}
                        className={`flex-shrink-0 w-[72px] rounded-2xl overflow-hidden border text-left transition-all ${
                          styleId === st.id ? 'border-amber-300 ring-2 ring-amber-400/40' : 'border-zinc-800 hover:border-amber-400/40'
                        }`}
                        aria-label={`Choose ${st.name} style`}
                        aria-pressed={styleId === st.id}
                      >
                        <img src={st.image} alt={st.alt || st.name} loading="lazy"
                          className="w-full h-16 object-cover object-top" />
                        <span className="block px-1.5 py-1.5 text-[10px] font-bold leading-tight text-zinc-100 bg-zinc-900">
                          {st.name}
                        </span>
                      </button>
                    ))}
                  </div>
                  {selectedStyle && (
                    <p className="text-xs text-amber-200">
                      Style: <b>{selectedStyle.name}</b> — photo attached to your token.
                    </p>
                  )}
                </div>
              )}
              <div className="mt-4 grid sm:grid-cols-2 gap-3">
                {data.services.map((s) => {
                  const active = service && serviceId(s) === serviceId(service);
                  return (
                    <button
                      key={serviceId(s)}
                      type="button"
                      onClick={() => setService(s)}
                      className={`text-left rounded-2xl p-4 border transition-all ${
                        active
                          ? 'border-amber-300 bg-amber-400/10 shadow-[0_10px_30px_rgba(212,160,23,0.2)]'
                          : 'border-zinc-800 bg-white/[0.03] hover:border-amber-400/40'
                      }`}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="font-bold text-zinc-50">{s.name}</span>
                        <span className="font-extrabold text-amber-300">{Number(s.price) > 0 ? `₹${s.price}` : 'Ask'}</span>
                      </span>
                      {s.description && <span className="block mt-1 text-xs text-zinc-400">{s.description}</span>}
                      <span className="mt-2.5 text-[11px] text-zinc-500 inline-flex items-center gap-1">
                        <HiOutlineClock className="w-3.5 h-3.5" /> {s.duration || 30} min
                      </span>
                    </button>
                  );
                })}
              </div>
              {data.services.length === 0 && <p className="mt-3 text-sm text-zinc-500">No services available yet.</p>}
            </div>
          )}

          {data && step === 1 && (
            <div>
              <h2 className="font-bold text-lg">Choose your barber</h2>
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => setBarber('any')}
                  className={`rounded-2xl p-4 border text-center transition-all ${
                    barber === 'any' ? 'border-amber-300 bg-amber-400/10' : 'border-zinc-800 bg-white/[0.03] hover:border-amber-400/40'
                  }`}
                >
                  <span className="w-12 h-12 mx-auto rounded-xl bg-zinc-800 flex items-center justify-center">
                    <HiOutlineBolt className="w-6 h-6 text-amber-300" />
                  </span>
                  <span className="block mt-2.5 font-bold text-sm">Any barber</span>
                  <span className="block text-[11px] text-zinc-500">Fastest — first free chair</span>
                </button>
                {eligibleBarbers.map((b) => {
                  const active = barber === barberId(b);
                  return (
                    <button
                      key={barberId(b)}
                      type="button"
                      onClick={() => setBarber(barberId(b))}
                      className={`rounded-2xl p-4 border text-center transition-all ${
                        active ? 'border-amber-300 bg-amber-400/10' : 'border-zinc-800 bg-white/[0.03] hover:border-amber-400/40'
                      }`}
                    >
                      <span className="w-12 h-12 mx-auto rounded-xl gradient-primary flex items-center justify-center text-lg font-extrabold">
                        {b.name?.charAt(0)?.toUpperCase() || 'B'}
                      </span>
                      <span className="block mt-2.5 font-bold text-sm">{b.name}</span>
                      <span className="block text-[11px] text-zinc-500 capitalize">{b.role || 'Barber'}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {data && step === 2 && mode === 'queue' && (
            <div className="flex items-center gap-5">
              <BarberPole height={120} className="hidden sm:flex" />
              <div>
                <h2 className="font-bold text-lg">Joining today&apos;s queue</h2>
                <p className="mt-1.5 text-sm text-zinc-400 leading-relaxed">
                  You will get a token for <b className="text-zinc-200">{service?.name}</b> right away.
                  Watch your position live and come in when one person is ahead — no sitting and waiting.
                </p>
                {data.live && (
                  <p className="mt-3 text-sm text-amber-200">
                    {data.live.waiting} waiting
                    {data.live.estimatedWait != null ? ` · ~${data.live.estimatedWait} min estimated wait` : ''}
                  </p>
                )}
              </div>
            </div>
          )}

          {data && step === 2 && mode === 'book' && (
            <div>
              <h2 className="font-bold text-lg">Pick a day &amp; slot</h2>
              <div className="mt-4 flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
                {nextDays(7).map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => setDate(d.key)}
                    className={`flex-shrink-0 w-[68px] rounded-2xl py-3 border text-center transition-all ${
                      date === d.key ? 'border-amber-300 bg-amber-400/10' : 'border-zinc-800 bg-white/[0.03] hover:border-amber-400/40'
                    }`}
                  >
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-500">{d.label}</span>
                    <span className="block text-xl font-extrabold mt-0.5">{d.dom}</span>
                    <span className="block text-[10px] text-zinc-500">{d.month}</span>
                  </button>
                ))}
              </div>

              {slotsLoading ? (
                <div className="py-10 flex justify-center">
                  <div className="w-6 h-6 border-2 border-amber-400/25 border-t-amber-400 rounded-full animate-spin" />
                </div>
              ) : slotGroups.length === 0 ? (
                <p className="mt-5 text-sm text-zinc-400 text-center py-6">
                  {slotsError || 'No slots available on this day. Try another day or join the queue.'}
                </p>
              ) : (
                <div className="mt-5 space-y-4">
                  {slotGroups.map(([period, list]) => (
                    <div key={period}>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2">{period}</p>
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {list.map((slot) => (
                          <button
                            key={slot.time}
                            type="button"
                            disabled={!slot.available}
                            onClick={() => setTimeSlot(slot.time)}
                            className={`py-3 rounded-xl text-sm font-semibold transition-all ${
                              !slot.available
                                ? 'bg-zinc-900 text-zinc-700 line-through cursor-not-allowed'
                                : timeSlot === slot.time
                                  ? 'gradient-primary shadow-[0_10px_26px_rgba(212,160,23,0.35)]'
                                  : 'bg-white/[0.04] border border-zinc-800 text-zinc-200 hover:border-amber-400/50'
                            }`}
                          >
                            {formatClock(slot.time)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {data && step === 3 && (
            <div>
              <h2 className="font-bold text-lg">Almost done</h2>
              <div className="mt-3 rounded-2xl bg-white/[0.04] border border-amber-400/10 px-4 py-3 text-sm text-zinc-300">
                <b className="text-zinc-50">{service?.name}</b>
                {Number(service?.price) > 0 ? ` · ₹${service.price}` : ''}
                {` · ${barber === 'any' ? 'Any barber' : eligibleBarbers.find((b) => barberId(b) === barber)?.name || 'Barber'}`}
                {selectedStyle ? ` · style: ${selectedStyle.name}` : ''}
                {mode === 'book' ? ` · ${date} at ${formatClock(timeSlot)}` : ' · join queue now'}
              </div>
              <div className="mt-5 space-y-4">
                <div>
                  <label htmlFor="guest-name" className="block text-[13px] font-semibold text-zinc-300 mb-1.5">Your name</label>
                  <input
                    id="guest-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Arun Kumar"
                    className="w-full h-12 px-4 rounded-xl bg-zinc-900/80 border border-zinc-800 text-zinc-50 placeholder-zinc-600 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20"
                  />
                </div>
                <div>
                  <label htmlFor="guest-phone" className="block text-[13px] font-semibold text-zinc-300 mb-1.5">
                    Mobile number <span className="font-normal text-zinc-500">(for your token &amp; alerts)</span>
                  </label>
                  <input
                    id="guest-phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="98765 43210"
                    className="w-full h-12 px-4 rounded-xl bg-zinc-900/80 border border-zinc-800 text-zinc-50 placeholder-zinc-600 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20"
                  />
                  {phone && !isValidPhone(phone) && (
                    <p className="mt-1.5 text-xs text-red-300">Enter a valid 10-digit mobile number.</p>
                  )}
                </div>
              </div>
              {finderPhoto?.dataUrl && (
                <div className="mt-5 rounded-2xl bg-white/[0.04] border border-amber-400/15 p-4">
                  <div className="flex items-center gap-4">
                    <img src={finderPhoto.dataUrl} alt="Your selfie from the style finder"
                      className="w-16 h-16 rounded-xl object-cover object-top flex-shrink-0" />
                    {selectedStyle && (
                      <img src={selectedStyle.image} alt={selectedStyle.alt || selectedStyle.name}
                        className="w-16 h-16 rounded-xl object-cover object-top flex-shrink-0" />
                    )}
                    <div>
                      <p className="font-bold text-sm">You now{selectedStyle ? ` → ${selectedStyle.name}` : ''}</p>
                      <p className="text-xs text-zinc-400">From the style finder.</p>
                    </div>
                    <button type="button" aria-label="Remove my photo"
                      onClick={() => { setFinderPhoto(null); setSharePhoto(false); try { sessionStorage.removeItem(FINDER_PHOTO_KEY); } catch { /* ignore */ } }}
                      className="ml-auto text-xs font-semibold text-zinc-400 hover:text-red-300">
                      Remove
                    </button>
                  </div>
                  <label className="mt-3.5 flex items-start gap-2.5 cursor-pointer">
                    <input type="checkbox" checked={sharePhoto}
                      onChange={(e) => setSharePhoto(e.target.checked)}
                      className="mt-0.5 w-5 h-5 accent-amber-400" />
                    <span className="text-[13px] text-zinc-300">
                      <b className="text-zinc-50">Share my photo with the salon</b> so the barber can
                      see my current hair. <span className="text-zinc-500">Off = photo stays on your phone and is never sent.</span>
                    </span>
                  </label>
                </div>
              )}
              {error && (
                <p className="mt-4 rounded-xl bg-red-500/10 border border-red-400/30 text-red-200 text-sm px-4 py-3">{error}</p>
              )}
            </div>
          )}

          {data && (
            <div className="mt-7 flex gap-3">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep(step - 1)}
                  className="px-5 py-3.5 rounded-2xl border border-zinc-700 text-zinc-200 font-semibold inline-flex items-center gap-1.5 hover:border-amber-400/50 transition-colors"
                >
                  <HiOutlineArrowLeft className="w-4.5 h-4.5" /> Back
                </button>
              )}
              {step < 3 ? (
                <button
                  type="button"
                  disabled={!canNext}
                  onClick={() => setStep(step + 1)}
                  className="flex-1 py-3.5 rounded-2xl gradient-primary font-bold inline-flex items-center justify-center gap-2 disabled:opacity-40 hover:brightness-110 transition"
                >
                  Continue <HiOutlineArrowRight className="w-5 h-5" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canNext || submitting}
                  onClick={submit}
                  className="flex-1 py-3.5 rounded-2xl gradient-primary font-bold inline-flex items-center justify-center gap-2 disabled:opacity-40 hover:brightness-110 transition"
                >
                  <HiOutlineTicket className="w-5 h-5" />
                  {submitting ? 'Getting your token…' : mode === 'queue' ? 'Join queue & get token' : 'Confirm booking & get token'}
                </button>
              )}
            </div>
          )}
        </div>
      </main>
      <PublicFooter name={data?.name} />
    </div>
  );
}
