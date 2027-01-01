import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  HiOutlineBell, HiOutlineClock, HiOutlineUsers, HiOutlineTicket,
  HiOutlineCheckCircle, HiOutlineExclamationTriangle, HiOutlineArrowRight,
} from 'react-icons/hi2';
import { guestAPI, imageUrl } from '../../services/api';
import {
  cleanPhone, isValidPhone, saveLastBooking, clearLastBooking, loadLastBooking,
  requestNotificationPermission, notify, primeAudio, absoluteTrackingUrl,
} from '../../utils/salon';
import { PublicHeader, PublicFooter } from '../../components/public/chrome';

const DONE_STATUSES = ['completed', 'done', 'cancelled', 'no_show', 'skipped', 'left'];

export default function TrackPage() {
  const { queueId } = useParams();
  const [params, setParams] = useSearchParams();
  const [phoneInput, setPhoneInput] = useState(params.get('phone') || loadLastBooking()?.phone || '');
  const [phone, setPhone] = useState(cleanPhone(params.get('phone') || ''));
  const [track, setTrack] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(Boolean(params.get('phone')));
  const [notifState, setNotifState] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const alertedRef = useRef({ oneAhead: false, called: false });

  const fetchTrack = useCallback(async () => {
    if (!phone) return;
    try {
      const res = await guestAPI.track(queueId, phone);
      const t = res.data.tracking || res.data;
      setTrack(t);
      setError('');
      saveLastBooking({
        queueId,
        phone,
        tokenLabel: t.tokenLabel,
        serviceName: t.serviceName,
      });
      if (DONE_STATUSES.includes(String(t.status || '').toLowerCase())) {
        clearLastBooking();
      }
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load your token. Check the phone number.');
    } finally {
      setLoading(false);
    }
  }, [queueId, phone]);

  useEffect(() => {
    if (!phone) return undefined;
    fetchTrack();
    const t = setInterval(fetchTrack, 5000);
    const onVisible = () => { if (document.visibilityState === 'visible') fetchTrack(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [fetchTrack, phone]);

  const ahead = track?.aheadCount;
  const isCalled = Boolean(track?.isCalled)
    || ['called', 'in_service'].includes(String(track?.status || '').toLowerCase());
  const isOneAhead = !isCalled && (ahead === 1 || Boolean(track?.isNext));
  const isDone = DONE_STATUSES.includes(String(track?.status || '').toLowerCase());

  // One alert each for "1 person ahead" and "your turn".
  useEffect(() => {
    if (!track) return;
    if (isCalled && !alertedRef.current.called) {
      alertedRef.current.called = true;
      alertedRef.current.oneAhead = true;
      notify('Your turn!', `Token ${track.tokenLabel || ''} — please come to the chair.`);
    } else if (isOneAhead && !alertedRef.current.oneAhead) {
      alertedRef.current.oneAhead = true;
      notify('1 person ahead', 'Please reach the salon now — your turn is next.');
    }
  }, [track, isCalled, isOneAhead]);

  const submitPhone = (e) => {
    e.preventDefault();
    if (!isValidPhone(phoneInput)) {
      setError('Enter the 10-digit mobile number you booked with.');
      return;
    }
    primeAudio();
    setLoading(true);
    setError('');
    setPhone(cleanPhone(phoneInput));
    setParams({ phone: cleanPhone(phoneInput) }, { replace: true });
  };

  const askNotifications = async () => {
    primeAudio();
    setNotifState(await requestNotificationPermission());
  };

  if (!phone) {
    return (
      <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
        <PublicHeader />
        <main className="max-w-md mx-auto px-4 py-14">
          <div className="glass-card rounded-[28px] p-7 text-center">
            <span className="inline-flex w-14 h-14 rounded-2xl gradient-primary items-center justify-center">
              <HiOutlineTicket className="w-7 h-7" />
            </span>
            <h1 className="mt-4 text-2xl font-extrabold">Track your token</h1>
            <p className="mt-1.5 text-sm text-zinc-400">
              Enter the mobile number you booked with — no account needed.
            </p>
            <form onSubmit={submitPhone} className="mt-6 space-y-3">
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                placeholder="98765 43210"
                className="w-full h-12 px-4 rounded-xl bg-zinc-900/80 border border-zinc-800 text-zinc-50 placeholder-zinc-600 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 text-center text-lg font-semibold"
              />
              {error && <p className="text-xs text-red-300">{error}</p>}
              <button type="submit" className="w-full py-3.5 rounded-2xl gradient-primary font-bold hover:brightness-110 transition">
                Show my token
              </button>
            </form>
          </div>
        </main>
        <PublicFooter />
      </div>
    );
  }

  const waText = encodeURIComponent(
    `Track my salon token ${track?.tokenLabel || ''}: ${absoluteTrackingUrl(queueId, phone)}`
  );

  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
      <PublicHeader name={track?.salonName} />
      <main className="max-w-xl mx-auto px-4 py-10 sm:py-14">
        {loading && !track ? (
          <div className="py-20 flex justify-center">
            <div className="w-7 h-7 border-2 border-amber-400/25 border-t-amber-400 rounded-full animate-spin" />
          </div>
        ) : error && !track ? (
          <div className="glass-card rounded-[28px] p-7 text-center">
            <HiOutlineExclamationTriangle className="w-10 h-10 text-amber-300 mx-auto" />
            <h1 className="mt-3 text-xl font-extrabold">Token not found</h1>
            <p className="mt-1.5 text-sm text-zinc-400">{error}</p>
            <button
              type="button"
              onClick={() => { setPhone(''); setTrack(null); setError(''); }}
              className="mt-5 px-6 py-3 rounded-2xl border border-amber-400/40 text-amber-200 font-semibold hover:bg-amber-400/10"
            >
              Try another number
            </button>
            <Link to="/book" className="mt-3 block text-sm font-semibold text-amber-300">
              Book a haircut instead
            </Link>
          </div>
        ) : track && (
          <>
            {isCalled && !isDone && (
              <div className="mb-5 rounded-[24px] bg-amber-400 text-zinc-950 px-5 py-5 text-center pulse-gold" role="alert">
                <p className="text-2xl font-extrabold">Your turn!</p>
                <p className="text-sm font-semibold mt-0.5">Please come to the chair now.</p>
              </div>
            )}
            {isOneAhead && !isDone && (
              <div className="mb-5 rounded-[24px] bg-amber-400 text-zinc-950 px-5 py-5 text-center pulse-gold" role="alert">
                <p className="text-2xl font-extrabold">1 person ahead</p>
                <p className="text-sm font-semibold mt-0.5">Please reach the salon now — you are next.</p>
              </div>
            )}
            {isDone && (
              <div className="mb-5 rounded-[24px] bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 px-5 py-5 text-center" role="status">
                <HiOutlineCheckCircle className="w-8 h-8 mx-auto" />
                <p className="mt-1.5 font-bold capitalize">
                  {String(track.status).replace('_', ' ')} — thank you for visiting!
                </p>
                <Link to="/book" className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-amber-300">
                  Book your next haircut <HiOutlineArrowRight className="w-4 h-4" />
                </Link>
              </div>
            )}

            <div className="glass-card rounded-[28px] p-7 sm:p-9 text-center">
              <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-amber-300">
                {track.salonName || 'Your token'}
              </p>
              <p className="text-7xl sm:text-8xl font-extrabold gradient-text leading-none mt-2">
                {track.tokenLabel || '—'}
              </p>
              <p className="mt-3 text-sm text-zinc-400">
                {track.serviceName || 'Haircut'}
                {track.barberName ? ` · with ${track.barberName}` : ''}
                {track.status ? ` · ${String(track.status).replace('_', ' ')}` : ''}
              </p>

              <div className="mt-7 grid grid-cols-3 gap-3">
                <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-4">
                  <p className="text-2xl font-extrabold inline-flex items-center gap-1">
                    <HiOutlineUsers className="w-5 h-5 text-amber-300" />{ahead ?? '—'}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider text-zinc-500 mt-0.5">Ahead of you</p>
                </div>
                <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-4">
                  <p className="text-2xl font-extrabold inline-flex items-center gap-1">
                    <HiOutlineClock className="w-5 h-5 text-amber-300" />
                    {track.etaMinutes != null ? `${track.etaMinutes}m` : '—'}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider text-zinc-500 mt-0.5">Est. wait</p>
                </div>
                <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-4">
                  <p className="text-2xl font-extrabold">{track.nowServingLabel || '—'}</p>
                  <p className="text-[10px] uppercase tracking-wider text-zinc-500 mt-0.5">Now serving</p>
                </div>
              </div>

              {(track.style?.image || track.styleImage || track.customerPhotoUrl) && (
                <div className="mt-6 rounded-3xl overflow-hidden border border-amber-400/25 text-left">
                  <div className={`grid ${track.customerPhotoUrl && (track.style?.image || track.styleImage) ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    {track.customerPhotoUrl && (
                      <figure className="relative">
                        <img
                          src={imageUrl(track.customerPhotoUrl)}
                          alt="Your shared photo"
                          className="w-full h-64 object-cover object-top"
                        />
                        <span className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                        <span className="absolute bottom-3 left-4">
                          <span className="block text-[10px] font-bold uppercase tracking-[0.22em] text-amber-300">You now</span>
                          <span className="block text-sm font-bold text-white">Shared with your barber</span>
                        </span>
                      </figure>
                    )}
                    {(track.style?.image || track.styleImage) && (
                      <figure className="relative">
                        <img
                          src={track.style?.image || track.styleImage}
                          alt={`${track.style?.name || track.styleName} style reference`}
                          className="w-full h-64 object-cover object-top"
                        />
                        <span className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                        <span className="absolute bottom-3 left-4">
                          <span className="block text-[10px] font-bold uppercase tracking-[0.22em] text-amber-300">Your style</span>
                          <span className="block text-xl font-extrabold text-white">{track.style?.name || track.styleName}</span>
                        </span>
                      </figure>
                    )}
                  </div>
                  <p className="px-4 py-3 text-xs text-zinc-400 bg-white/[0.03]">
                    Show this to your barber — it is attached to your token already.
                  </p>
                </div>
              )}

              {track.waitingCount != null && (
                <p className="mt-4 text-xs text-zinc-500">{track.waitingCount} people waiting in total · updates every 5 seconds</p>
              )}
              {error && <p className="mt-3 text-xs text-amber-300">Reconnecting… ({error})</p>}

              {!isDone && notifState === 'default' && (
                <button
                  type="button"
                  onClick={askNotifications}
                  className="mt-6 w-full py-3.5 rounded-2xl gradient-primary font-bold flex items-center justify-center gap-2 hover:brightness-110 transition"
                >
                  <HiOutlineBell className="w-5 h-5" /> Alert me when 1 person is ahead
                </button>
              )}
              {!isDone && notifState === 'granted' && (
                <p className="mt-6 text-xs text-emerald-300 inline-flex items-center gap-1.5">
                  <HiOutlineBell className="w-4 h-4" /> Alerts on — keep this page open and we will buzz you.
                </p>
              )}
              {!isDone && notifState === 'denied' && (
                <p className="mt-6 text-xs text-zinc-500">
                  Browser notifications are blocked — this page will still flash gold and vibrate. Keep it open.
                </p>
              )}

              <a
                href={`https://wa.me/?text=${waText}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 w-full py-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 font-semibold flex items-center justify-center hover:bg-emerald-500/25 transition-colors"
              >
                Share tracking link on WhatsApp
              </a>
            </div>
          </>
        )}
      </main>
      <PublicFooter name={track?.salonName} />
    </div>
  );
}
