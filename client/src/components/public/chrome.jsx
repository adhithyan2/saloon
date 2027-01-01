import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { HiOutlineScissors, HiOutlineTicket } from 'react-icons/hi2';
import { SALON_NAME } from '../../utils/constants';
import { loadLastBooking, trackingPath } from '../../utils/salon';

export function Brand({ name = SALON_NAME, className = '' }) {
  return (
    <Link to="/" className={`inline-flex items-center gap-2.5 ${className}`}>
      <span className="w-9 h-9 rounded-xl gradient-primary flex items-center justify-center flex-shrink-0 shadow-[0_8px_24px_rgba(212,160,23,0.35)]">
        <HiOutlineScissors className="w-4.5 h-4.5" />
      </span>
      <span className="font-extrabold tracking-tight text-zinc-50 truncate">{name}</span>
    </Link>
  );
}

export function PublicHeader({ name }) {
  const last = loadLastBooking();
  return (
    <header className="sticky top-0 z-40 glass border-x-0 border-t-0">
      <div className="max-w-6xl mx-auto px-4 sm:px-5 h-16 flex items-center justify-between gap-3">
        <Brand name={name} />
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
          <Link to="/styles" className="hover:text-amber-300 transition-colors">Styles</Link>
          <a href="/#services" className="hover:text-amber-300 transition-colors">Haircuts</a>
          <a href="/#barbers" className="hover:text-amber-300 transition-colors">Barbers</a>
          <a href="/#reviews" className="hover:text-amber-300 transition-colors">Reviews</a>
          <a href="/#visit" className="hover:text-amber-300 transition-colors">Visit</a>
        </nav>
        <div className="flex items-center gap-2">
          {last && (
            <Link
              to={trackingPath(last.queueId, last.phone)}
              className="h-10 px-3.5 rounded-xl border border-amber-400/40 text-amber-300 text-sm font-semibold flex items-center gap-1.5 hover:bg-amber-400/10 transition-colors"
            >
              <HiOutlineTicket className="w-4 h-4" />
              <span className="hidden sm:inline">Track my token</span>
              <span className="sm:hidden">{last.tokenLabel || 'Token'}</span>
            </Link>
          )}
          <Link
            to="/book"
            className="h-10 px-5 rounded-xl gradient-primary text-sm font-bold flex items-center shadow-[0_10px_28px_rgba(212,160,23,0.35)] hover:brightness-110 transition"
          >
            Book now
          </Link>
        </div>
      </div>
    </header>
  );
}

export function PublicFooter({ name = SALON_NAME }) {
  return (
    <footer className="border-t border-amber-400/10 mt-4">
      <div className="max-w-6xl mx-auto px-5 py-10 flex flex-wrap items-center justify-between gap-4">
        <Brand name={name} />
        <p className="text-sm text-zinc-500">Book ahead, skip the wait — no account needed.</p>
        <Link to="/login" className="text-xs font-medium text-zinc-600 hover:text-amber-300 transition-colors">
          Salon owner login
        </Link>
      </div>
    </footer>
  );
}

/** Scroll reveal. Content renders visible; JS arms the animation only when
 *  IntersectionObserver exists and motion is allowed, so nothing can get
 *  stuck hidden and navigation is never gated on animation. */
export function Reveal({ children, className = '', delay = 0 }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    el.classList.add('reveal-armed');
    if (delay) el.style.transitionDelay = `${delay}ms`;
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            el.classList.add('reveal-in');
            io.unobserve(el);
          }
        });
      },
      { threshold: 0.12 }
    );
    io.observe(el);
    // Safety: never leave content hidden.
    const t = setTimeout(() => el.classList.add('reveal-in'), 2500);
    return () => { io.disconnect(); clearTimeout(t); };
  }, [delay]);
  return <div ref={ref} className={className}>{children}</div>;
}

export function BarberPole({ height = 300, className = '' }) {
  return (
    <div className={`flex flex-col items-center ${className}`} aria-hidden="true">
      <div className="pole-cap w-16 h-5 rounded-full" />
      <div className="barber-pole my-1.5" style={{ height }} />
      <div className="pole-cap w-16 h-5 rounded-full" />
    </div>
  );
}

/** Stylised barber chair — inline SVG only, no external images. */
export function ChairArt({ className = '' }) {
  return (
    <svg viewBox="0 0 320 300" className={`chair-svg ${className}`} role="img" aria-label="Barber chair">
      <defs>
        <linearGradient id="chairGold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f7d774" />
          <stop offset="55%" stopColor="#d4a017" />
          <stop offset="100%" stopColor="#8a6508" />
        </linearGradient>
        <linearGradient id="chairSeat" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b2d1c" />
          <stop offset="100%" stopColor="#1d160e" />
        </linearGradient>
      </defs>
      {/* backrest */}
      <rect x="98" y="18" width="124" height="118" rx="26" fill="url(#chairSeat)" stroke="url(#chairGold)" strokeWidth="4" />
      <rect x="118" y="38" width="84" height="78" rx="18" fill="none" stroke="#d4a017" strokeOpacity="0.45" strokeWidth="2" />
      {/* headrest */}
      <rect x="138" y="2" width="44" height="24" rx="10" fill="url(#chairGold)" />
      {/* seat */}
      <path d="M78 150 h164 l14 34 a10 10 0 0 1 -10 14 H74 a10 10 0 0 1 -10 -14 z" fill="url(#chairSeat)" stroke="url(#chairGold)" strokeWidth="4" />
      {/* armrests */}
      <rect x="52" y="118" width="52" height="16" rx="8" fill="url(#chairGold)" />
      <rect x="216" y="118" width="52" height="16" rx="8" fill="url(#chairGold)" />
      <rect x="66" y="132" width="10" height="34" fill="#8a6508" />
      <rect x="244" y="132" width="10" height="34" fill="#8a6508" />
      {/* column + footrest + base */}
      <rect x="150" y="198" width="20" height="52" fill="url(#chairGold)" />
      <path d="M112 236 h96 l10 20 H102 z" fill="none" stroke="url(#chairGold)" strokeWidth="5" />
      <ellipse cx="160" cy="272" rx="86" ry="14" fill="url(#chairGold)" opacity="0.9" />
      <ellipse cx="160" cy="266" rx="58" ry="9" fill="#f7d774" opacity="0.55" />
    </svg>
  );
}

export function SectionTitle({ eyebrow, title, sub }) {
  return (
    <div className="mb-7">
      {eyebrow && (
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-400/90">{eyebrow}</p>
      )}
      <h2 className="mt-1.5 text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-50">{title}</h2>
      {sub && <p className="mt-1.5 text-sm text-zinc-400 max-w-xl">{sub}</p>}
    </div>
  );
}
