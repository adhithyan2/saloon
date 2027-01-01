import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  HiOutlineStar, HiOutlineMapPin, HiOutlinePhone, HiOutlineClock,
  HiOutlineUsers, HiOutlineArrowRight, HiOutlineTicket, HiOutlineBell,
  HiOutlineCheckCircle, HiOutlineBolt,
} from 'react-icons/hi2';
import { salonAPI } from '../../services/api';
import {
  normalizeSalon, formatClock, DAYS, DAY_LABELS, todayKey,
  loadLastBooking, trackingPath, serviceId, barberId,
} from '../../utils/salon';
import { PublicHeader, PublicFooter, Reveal, BarberPole, ChairArt, SectionTitle } from '../../components/public/chrome';
import StyleGallery, { useStyles } from '../../components/public/StyleGallery';

export default function HomePage() {
  const [data, setData] = useState(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const sceneRef = useRef(null);
  const last = loadLastBooking();
  const { styles } = useStyles();

  const load = useCallback(() => {
    salonAPI.getSalon()
      .then((res) => { setData(normalizeSalon(res.data)); setSetupNeeded(false); })
      .catch((err) => { if (err.response?.status === 503) setSetupNeeded(true); });
  }, []);

  useEffect(() => {
    load();
    // Live queue stays fresh without a manual refresh.
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  // Desktop mouse parallax on the 3D hero (skipped for touch / reduced motion).
  const onMouseMove = (e) => {
    const el = sceneRef.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(hover: none)').matches) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    el.style.setProperty('--ry', `${x * 14}deg`);
    el.style.setProperty('--rx', `${-y * 10}deg`);
  };
  const onMouseLeave = () => {
    const el = sceneRef.current;
    if (!el) return;
    el.style.setProperty('--ry', '0deg');
    el.style.setProperty('--rx', '0deg');
  };

  const salon = data?.salon || {};
  const name = data?.name;
  const services = data?.services || [];
  const barbers = data?.barbers || [];
  const reviews = data?.reviews || [];
  const hours = data?.hours || [];
  const live = data?.live || { waiting: 0, nowServing: null, estimatedWait: null };
  const todayHours = hours.find((h) => h.day === todayKey());

  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100 overflow-x-clip">
      <PublicHeader name={name} />

      {/* ---------------- HERO (CSS 3D) ---------------- */}
      <section className="hero-gradient" onMouseMove={onMouseMove} onMouseLeave={onMouseLeave}>
        <div className="max-w-6xl mx-auto px-4 sm:px-5 pt-12 pb-16 lg:pt-20 lg:pb-24 grid lg:grid-cols-2 gap-12 items-center">
          <div>
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full glass-card text-xs font-semibold text-amber-300">
              <span className={`w-2 h-2 rounded-full ${live.isPaused ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`} />
              {live.isPaused ? 'Queue paused right now' : 'Queue is open — walk-ins welcome'}
              {data?.rating > 0 && (
                <span className="inline-flex items-center gap-1 text-zinc-300">
                  · <HiOutlineStar className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />
                  {Number(data.rating).toFixed(1)} ({data.reviewCount})
                </span>
              )}
            </span>

            <h1 className="mt-6 text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight leading-[1.05]">
              Book your chair.
              <br />
              <span className="gradient-text">Skip the wait.</span>
            </h1>
            <p className="mt-5 max-w-lg text-zinc-400 leading-relaxed">
              Pick your haircut and slot, get a queue token on your phone — no account,
              no password. We alert you when <b className="text-zinc-200">one person is ahead</b>,
              so you reach the salon just in time.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                to="/book"
                className="h-13 px-7 py-3.5 rounded-2xl gradient-primary text-base font-bold inline-flex items-center gap-2 shadow-[0_16px_40px_rgba(212,160,23,0.4)] hover:brightness-110 transition"
              >
                Book a haircut <HiOutlineArrowRight className="w-5 h-5" />
              </Link>
              <Link
                to="/book?mode=queue"
                className="px-6 py-3.5 rounded-2xl border border-amber-400/35 text-amber-200 text-base font-semibold inline-flex items-center gap-2 hover:bg-amber-400/10 transition-colors"
              >
                <HiOutlineBolt className="w-5 h-5" /> Join queue now
              </Link>
              {last && (
                <Link
                  to={trackingPath(last.queueId, last.phone)}
                  className="px-6 py-3.5 rounded-2xl glass-card text-base font-semibold inline-flex items-center gap-2 text-zinc-100"
                >
                  <HiOutlineTicket className="w-5 h-5 text-amber-300" />
                  Track my token {last.tokenLabel ? `· ${last.tokenLabel}` : ''}
                </Link>
              )}
            </div>

            <div className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-xs text-zinc-500">
              <span className="inline-flex items-center gap-1.5"><HiOutlineCheckCircle className="w-4 h-4 text-emerald-400" /> No login needed</span>
              <span className="inline-flex items-center gap-1.5"><HiOutlineBell className="w-4 h-4 text-amber-400" /> “1 person ahead” alert</span>
              <span className="inline-flex items-center gap-1.5"><HiOutlineClock className="w-4 h-4 text-amber-400" /> Live wait time</span>
              {todayHours && !todayHours.closed && (
                <span className="inline-flex items-center gap-1.5">
                  <HiOutlineClock className="w-4 h-4 text-zinc-500" />
                  Today {formatClock(todayHours.open)}–{formatClock(todayHours.close)}
                </span>
              )}
            </div>

            {setupNeeded && (
              <p className="mt-6 text-sm text-amber-200 bg-amber-400/10 border border-amber-400/25 rounded-xl px-4 py-3 max-w-md">
                Online booking is being set up. Please check back shortly.
              </p>
            )}
          </div>

          {/* 3D scene */}
          <div className="scene-3d relative mx-auto w-full max-w-[460px] h-[420px] sm:h-[470px]" aria-hidden="false">
            <div ref={sceneRef} className="scene-inner relative w-full h-full">
              <div className="depth-back absolute inset-x-6 top-16 h-[300px] rounded-[36px] glass-card opacity-70" />
              <div className="ring-3d absolute left-1/2 top-[330px] -translate-x-1/2 w-[340px] h-[340px]" />
              <div className="layer-3d depth-1 absolute left-1/2 top-8 -translate-x-1/2 w-[280px] sm:w-[320px]">
                <ChairArt className="w-full h-auto" />
              </div>
              <div className="depth-2 absolute left-0 top-6 hidden sm:block">
                <BarberPole height={230} />
              </div>

              {/* floating live-queue card */}
              <div className="depth-3 float-slow absolute -right-1 sm:right-0 top-2 w-[190px] glass-card rounded-2xl p-4">
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-amber-300 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> Live queue
                </p>
                <div className="mt-2.5 flex items-end justify-between">
                  <div>
                    <p className="text-[10px] text-zinc-400">Now serving</p>
                    <p className="text-2xl font-extrabold text-zinc-50">{live.nowServing || '—'}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] text-zinc-400">Waiting</p>
                    <p className="text-2xl font-extrabold text-amber-300">{live.waiting}</p>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-zinc-400 inline-flex items-center gap-1">
                  <HiOutlineClock className="w-3.5 h-3.5" />
                  {live.estimatedWait != null ? `~${live.estimatedWait} min estimated wait` : 'Walk in — chairs moving fast'}
                </p>
              </div>

              {/* floating next-slot card */}
              <Link
                to="/book"
                className="depth-2 float-slower absolute left-0 sm:left-2 bottom-2 w-[200px] glass-card rounded-2xl p-4 block hover:border-amber-300/50 transition-colors"
              >
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-amber-300">Next available</p>
                <p className="mt-1.5 text-lg font-extrabold text-zinc-50">
                  {data?.nextSlot
                    ? `${data.nextSlot.time ? formatClock(data.nextSlot.time) : ''}${data.nextSlot.date ? ` · ${data.nextSlot.date}` : ''}`.trim() || 'Today'
                    : live.waiting === 0 ? 'Right now' : 'Today'}
                </p>
                <p className="text-[11px] text-zinc-400 inline-flex items-center gap-1 mt-0.5">
                  Tap to grab your slot <HiOutlineArrowRight className="w-3.5 h-3.5" />
                </p>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- LIVE STRIP ---------------- */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5 -mt-2">
        <Reveal>
          <div className="glass-card rounded-3xl px-5 py-5 grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-2xl sm:text-3xl font-extrabold text-zinc-50">{live.nowServing || '—'}</p>
              <p className="text-[11px] uppercase tracking-wider text-zinc-500 mt-0.5">Now serving</p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-extrabold text-amber-300 inline-flex items-center gap-1.5">
                <HiOutlineUsers className="w-5 h-5" />{live.waiting}
              </p>
              <p className="text-[11px] uppercase tracking-wider text-zinc-500 mt-0.5">Waiting</p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-extrabold text-zinc-50">
                {live.estimatedWait != null ? `~${live.estimatedWait}m` : '—'}
              </p>
              <p className="text-[11px] uppercase tracking-wider text-zinc-500 mt-0.5">Est. wait</p>
            </div>
          </div>
        </Reveal>
      </section>


      {/* ---------------- STYLES ---------------- */}
      {styles.length > 0 && (
        <section id="styles" className="max-w-6xl mx-auto px-4 sm:px-5 py-16 pb-2">
          <Reveal>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <SectionTitle
                eyebrow="Style explorer"
                title="Explore haircut styles"
                sub="See the look before you sit. Book a style and your barber gets the photo with your token."
              />
              <span className="mb-7 flex flex-wrap gap-2">
                <Link
                  to="/styles/find"
                  className="px-5 py-2.5 rounded-full gradient-primary text-sm font-bold inline-flex items-center gap-1.5 hover:brightness-110 transition"
                >
                  Upload photo — find my style <HiOutlineArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  to="/styles"
                  className="px-5 py-2.5 rounded-full border border-amber-400/40 text-amber-200 text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-amber-400/10 transition-colors"
                >
                  View all styles <HiOutlineArrowRight className="w-4 h-4" />
                </Link>
              </span>
            </div>
          </Reveal>
          <StyleGallery styles={styles} limit={8} showFilters={false} />
        </section>
      )}

      {/* ---------------- SERVICES ---------------- */}
      <section id="services" className="max-w-6xl mx-auto px-4 sm:px-5 py-16">
        <Reveal>
          <SectionTitle
            eyebrow="Haircut types"
            title="Pick your cut"
            sub="Transparent prices, real durations. Tap a service to book it straight away."
          />
        </Reveal>
        {services.length === 0 ? (
          <p className="text-sm text-zinc-500">Services will appear here once the salon is set up.</p>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {services.map((s, i) => (
              <Reveal key={serviceId(s)} delay={(i % 3) * 70}>
                <Link
                  to={`/book?service=${encodeURIComponent(serviceId(s))}`}
                  className="glass-card rounded-3xl p-5 block h-full hover:border-amber-300/50 hover:-translate-y-0.5 transition-all"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-bold text-zinc-50">{s.name}</h3>
                    <span className="text-lg font-extrabold text-amber-300 whitespace-nowrap">
                      {Number(s.price) > 0 ? `₹${s.price}` : 'Ask us'}
                    </span>
                  </div>
                  {s.description && <p className="mt-1.5 text-sm text-zinc-400 leading-relaxed">{s.description}</p>}
                  <p className="mt-4 text-xs text-zinc-500 inline-flex items-center gap-1.5">
                    <HiOutlineClock className="w-4 h-4 text-amber-400/80" /> {s.duration || 30} min
                    <span className="ml-2 font-semibold text-amber-300 inline-flex items-center gap-1">
                      Book <HiOutlineArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </p>
                </Link>
              </Reveal>
            ))}
          </div>
        )}
      </section>

      {/* ---------------- BARBERS ---------------- */}
      <section id="barbers" className="max-w-6xl mx-auto px-4 sm:px-5 pb-16">
        <Reveal>
          <SectionTitle eyebrow="The team" title="Our barbers" sub="Book your regular barber, or take whoever is free first." />
        </Reveal>
        {barbers.length === 0 ? (
          <p className="text-sm text-zinc-500">Barber details coming soon.</p>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {barbers.map((b, i) => (
              <Reveal key={barberId(b)} delay={(i % 4) * 60}>
                <Link
                  to={`/book?barber=${encodeURIComponent(barberId(b))}`}
                  className="glass-card rounded-3xl p-5 block text-center h-full hover:border-amber-300/50 hover:-translate-y-0.5 transition-all"
                >
                  <div className="w-16 h-16 mx-auto rounded-2xl gradient-primary flex items-center justify-center text-2xl font-extrabold shadow-[0_12px_30px_rgba(212,160,23,0.35)]">
                    {b.name?.charAt(0)?.toUpperCase() || 'B'}
                  </div>
                  <h3 className="mt-3.5 font-bold text-zinc-50">{b.name}</h3>
                  <p className="text-xs text-zinc-500 capitalize">{b.role || 'Barber'}</p>
                  {b.experience ? <p className="text-[11px] text-amber-300/90 mt-1">{b.experience} yrs experience</p> : null}
                </Link>
              </Reveal>
            ))}
          </div>
        )}
      </section>

      {/* ---------------- HOW IT WORKS ---------------- */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5 pb-16">
        <Reveal>
          <div className="glass-card rounded-[28px] p-6 sm:p-8 grid md:grid-cols-3 gap-6">
            {[
              { n: '1', t: 'Book in 30 seconds', d: 'Haircut type, barber, slot, name + phone. That is all — no account.' },
              { n: '2', t: 'Get your token', d: 'See exactly how many people are ahead and your estimated wait, live.' },
              { n: '3', t: 'Reach on the alert', d: 'When one person is ahead, your phone buzzes. Walk in, sit down, done.' },
            ].map((step) => (
              <div key={step.n} className="flex gap-4">
                <span className="w-10 h-10 rounded-xl gradient-primary font-extrabold flex items-center justify-center flex-shrink-0">{step.n}</span>
                <div>
                  <h3 className="font-bold text-zinc-50">{step.t}</h3>
                  <p className="mt-1 text-sm text-zinc-400 leading-relaxed">{step.d}</p>
                </div>
              </div>
            ))}
          </div>
        </Reveal>
      </section>

      {/* ---------------- REVIEWS + VISIT ---------------- */}
      <section id="reviews" className="max-w-6xl mx-auto px-4 sm:px-5 pb-16">
        <Reveal>
          <SectionTitle eyebrow="Word of mouth" title="Customer reviews" />
        </Reveal>
        {reviews.length === 0 ? (
          <p className="text-sm text-zinc-500">No reviews yet — be the first after your visit.</p>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {reviews.slice(0, 6).map((r, i) => (
              <Reveal key={r._id || i} delay={(i % 3) * 70}>
                <div className="glass-card rounded-3xl p-5 h-full">
                  <p className="flex items-center gap-0.5">
                    {Array.from({ length: 5 }).map((_, s) => (
                      <HiOutlineStar
                        key={s}
                        className={`w-4 h-4 ${s < (r.rating || 0) ? 'text-amber-400 fill-amber-400' : 'text-zinc-700'}`}
                      />
                    ))}
                  </p>
                  {r.comment && <p className="mt-2.5 text-sm text-zinc-300 leading-relaxed">{r.comment}</p>}
                  <p className="mt-3 text-xs font-semibold text-zinc-500">
                    {r.customerName || r.user?.name || r.name || 'Customer'}
                  </p>
                  {(r.reply?.text || (typeof r.reply === 'string' ? r.reply : null)) && (
                    <p className="mt-2 text-xs bg-white/[0.04] border border-amber-400/10 rounded-xl px-3 py-2 text-zinc-400">
                      <span className="font-semibold text-amber-300">Salon reply:</span> {r.reply?.text || r.reply}
                    </p>
                  )}
                </div>
              </Reveal>
            ))}
          </div>
        )}
      </section>

      <section id="visit" className="max-w-6xl mx-auto px-4 sm:px-5 pb-20">
        <div className="grid md:grid-cols-2 gap-4">
          <Reveal>
            <div className="glass-card rounded-3xl p-6 h-full">
              <h3 className="font-bold text-zinc-50 text-lg">Visit us</h3>
              {salon.description && <p className="mt-2 text-sm text-zinc-400 leading-relaxed">{salon.description}</p>}
              {salon.address && (
                <p className="mt-3 text-sm text-zinc-300 flex items-start gap-2">
                  <HiOutlineMapPin className="w-4.5 h-4.5 text-amber-400 flex-shrink-0 mt-0.5" /> {salon.address}
                </p>
              )}
              {salon.phone && (
                <a href={`tel:${salon.phone}`} className="mt-2 text-sm text-zinc-300 flex items-center gap-2 hover:text-amber-300">
                  <HiOutlinePhone className="w-4.5 h-4.5 text-amber-400" /> {salon.phone}
                </a>
              )}
              <Link
                to="/book"
                className="mt-6 inline-flex px-6 py-3 rounded-2xl gradient-primary font-bold items-center gap-2 hover:brightness-110 transition"
              >
                Book your slot <HiOutlineArrowRight className="w-4.5 h-4.5" />
              </Link>
            </div>
          </Reveal>
          <Reveal delay={80}>
            <div className="glass-card rounded-3xl p-6 h-full">
              <h3 className="font-bold text-zinc-50 text-lg mb-3">Opening hours</h3>
              {hours.length === 0 ? (
                <p className="text-sm text-zinc-500">Hours coming soon.</p>
              ) : (
                <ul className="space-y-1">
                  {DAYS.map((day, i) => {
                    const h = hours.find((x) => x.day === day);
                    const isToday = day === todayKey();
                    return (
                      <li
                        key={day}
                        className={`flex justify-between text-sm px-3 py-1.5 rounded-lg ${isToday ? 'bg-amber-400/10 text-amber-200 font-semibold' : 'text-zinc-400'}`}
                      >
                        <span>{DAY_LABELS[i]}{isToday ? ' · Today' : ''}</span>
                        <span>{!h || h.closed ? 'Closed' : `${formatClock(h.open)} – ${formatClock(h.close)}`}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Reveal>
        </div>
      </section>

      {/* sticky mobile CTA */}
      <div className="fixed bottom-0 inset-x-0 z-40 sm:hidden glass border-x-0 border-b-0 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Link to="/book" className="w-full py-3.5 rounded-2xl gradient-primary font-bold flex items-center justify-center gap-2">
          Book a haircut <HiOutlineArrowRight className="w-5 h-5" />
        </Link>
      </div>
      <div className="h-20 sm:hidden" />

      <PublicFooter name={name} />
    </div>
  );
}
