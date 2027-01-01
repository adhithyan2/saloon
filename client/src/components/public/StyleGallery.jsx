import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  HiOutlineArrowRight, HiOutlineClock, HiOutlineMagnifyingGlass,
  HiOutlineSparkles, HiOutlineXMark,
} from 'react-icons/hi2';
import { salonAPI, imageUrl } from '../../services/api';
import { Reveal } from './chrome';

export const STYLE_FILTERS = [
  { id: 'all', label: 'All styles' },
  { id: 'fade', label: 'Fade' },
  { id: 'classic', label: 'Classic' },
  { id: 'short', label: 'Short' },
  { id: 'beard', label: 'Beard' },
];

export function useStyles() {
  const [styles, setStyles] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    salonAPI.getStyles()
      .then((res) => { if (alive) setStyles(res.data.styles || []); })
      .catch(() => { if (alive) setStyles([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);
  return { styles, loading };
}

export function stylePrice(style) {
  return Number(style?.price) > 0 ? `₹${style.price}` : null;
}

export function StyleCard({ style, onOpen }) {
  const price = stylePrice(style);
  return (
    <button
      type="button"
      onClick={() => onOpen?.(style)}
      className="group relative block w-full text-left rounded-3xl overflow-hidden glass-card hover:border-amber-300/60 hover:-translate-y-1 transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-amber-400/60"
      aria-label={`View ${style.name} style`}
    >
      <span className="block relative aspect-[4/5] overflow-hidden">
        <img
          src={style.image}
          alt={style.alt || `${style.name} haircut reference`}
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-500"
        />
        <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent" />
        <span className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur text-[10px] font-bold uppercase tracking-wider text-amber-300 border border-amber-400/30">
          {style.category}
        </span>
        {price && (
          <span className="absolute top-3 right-3 px-2.5 py-1 rounded-full gradient-primary text-xs font-extrabold shadow-lg">
            {price}
          </span>
        )}
        <span className="absolute inset-x-0 bottom-0 p-4">
          <span className="block text-lg font-extrabold text-white leading-tight">{style.name}</span>
          <span className="mt-1 flex items-center gap-2 text-[11px] text-zinc-300">
            <span className="inline-flex items-center gap-1">
              <HiOutlineClock className="w-3.5 h-3.5 text-amber-300" /> {style.durationMin} min
            </span>
            <span className="capitalize">{style.maintenance} maintenance</span>
          </span>
          <span className="mt-2.5 inline-flex items-center gap-1 text-xs font-bold text-amber-300">
            <HiOutlineSparkles className="w-3.5 h-3.5" /> Tap to explore
          </span>
        </span>
      </span>
    </button>
  );
}

export function StyleDetailModal({ style, onClose }) {
  useEffect(() => {
    if (!style) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [style, onClose]);

  if (!style) return null;
  const price = stylePrice(style);
  const bookTo = `/book?style=${encodeURIComponent(style.id)}${style.serviceId ? `&service=${encodeURIComponent(style.serviceId)}` : ''}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${style.name} style details`}
    >
      <div
        className="relative w-full max-w-3xl max-h-[94vh] overflow-y-auto rounded-t-[28px] sm:rounded-[28px] bg-[#14100a] border border-amber-400/25 shadow-2xl grid sm:grid-cols-2"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 w-10 h-10 rounded-full bg-black/60 backdrop-blur border border-white/15 text-white flex items-center justify-center hover:bg-black/80"
        >
          <HiOutlineXMark className="w-5 h-5" />
        </button>
        <div className="relative aspect-[4/3] sm:aspect-auto sm:min-h-[520px]">
          <img
            src={style.image}
            alt={style.alt || `${style.name} haircut reference`}
            className="absolute inset-0 w-full h-full object-cover object-top"
          />
          <span className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent sm:bg-gradient-to-r" />
          <span className="absolute bottom-4 left-4 px-3 py-1.5 rounded-full bg-black/55 backdrop-blur text-[11px] font-bold uppercase tracking-wider text-amber-300 border border-amber-400/30">
            Show this to your barber
          </span>
        </div>
        <div className="p-6 sm:p-7 flex flex-col">
          <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-400">{style.category} style</p>
          <h3 className="mt-1.5 text-3xl font-extrabold text-zinc-50">{style.name}</h3>
          <p className="mt-3 text-sm text-zinc-400 leading-relaxed">{style.description}</p>

          <dl className="mt-5 grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-3.5">
              <dt className="text-[10px] uppercase tracking-wider text-zinc-500">Duration</dt>
              <dd className="mt-0.5 font-bold text-zinc-100 inline-flex items-center gap-1.5">
                <HiOutlineClock className="w-4 h-4 text-amber-300" /> {style.durationMin} min
              </dd>
            </div>
            <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-3.5">
              <dt className="text-[10px] uppercase tracking-wider text-zinc-500">Maintenance</dt>
              <dd className="mt-0.5 font-bold text-zinc-100 capitalize">{style.maintenance}</dd>
            </div>
            <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-3.5">
              <dt className="text-[10px] uppercase tracking-wider text-zinc-500">Hair type</dt>
              <dd className="mt-0.5 font-bold text-zinc-100 capitalize">{(style.hairTypes || []).join(', ')}</dd>
            </div>
            <div className="rounded-2xl bg-white/[0.04] border border-amber-400/10 p-3.5">
              <dt className="text-[10px] uppercase tracking-wider text-zinc-500">Length</dt>
              <dd className="mt-0.5 font-bold text-zinc-100 capitalize">{style.length}</dd>
            </div>
          </dl>

          {style.serviceName && (
            <p className="mt-4 text-sm text-zinc-400">
              Booked as <b className="text-zinc-100">{style.serviceName}</b>
              {price ? <> · <b className="text-amber-300">{price}</b></> : null}
            </p>
          )}

          <Link
            to={bookTo}
            className="mt-auto pt-6"
          >
            <span className="w-full py-4 rounded-2xl gradient-primary font-bold flex items-center justify-center gap-2 hover:brightness-110 transition shadow-[0_16px_40px_rgba(212,160,23,0.35)]">
              Book this style <HiOutlineArrowRight className="w-5 h-5" />
            </span>
          </Link>
          <p className="mt-3 text-center text-[11px] text-zinc-500">
            No login needed — your barber sees this photo with your token.
          </p>
        </div>
      </div>
    </div>
  );
}

/** Filterable styles grid. `limit` shows a home-page preview. */
export default function StyleGallery({ styles, limit, showFilters = true }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);

  const visible = useMemo(() => {
    let list = styles || [];
    if (filter !== 'all') list = list.filter((s) => s.category === filter);
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((s) => [s.name, s.description, s.category, ...(s.hairTypes || [])]
        .join(' ').toLowerCase().includes(q));
    }
    return limit ? list.slice(0, limit) : list;
  }, [styles, filter, query, limit]);

  return (
    <div>
      {showFilters && (
        <div className="flex flex-wrap items-center gap-2 mb-6">
          {STYLE_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-4 py-2 rounded-full text-sm font-semibold border transition-colors ${
                filter === f.id
                  ? 'gradient-primary border-transparent'
                  : 'border-zinc-800 bg-white/[0.03] text-zinc-400 hover:border-amber-400/50 hover:text-zinc-100'
              }`}
            >
              {f.label}
            </button>
          ))}
          <label className="ml-auto relative">
            <HiOutlineMagnifyingGlass className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search styles…"
              aria-label="Search haircut styles"
              className="h-10 w-44 sm:w-56 pl-10 pr-4 rounded-full bg-zinc-900/80 border border-zinc-800 text-sm text-zinc-50 placeholder-zinc-600 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20"
            />
          </label>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="text-sm text-zinc-500 py-8 text-center">No styles match — try another filter.</p>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {visible.map((style, i) => (
            <Reveal key={style.id} delay={(i % 4) * 60}>
              <StyleCard style={style} onOpen={setSelected} />
            </Reveal>
          ))}
        </div>
      )}

      <StyleDetailModal style={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

/** Small style thumbnail on a queue entry; tap opens the full reference. */
export function QueueStyleThumb({ item, onOpen, size = 'w-11 h-11' }) {
  const image = item?.style?.image || item?.styleImage;
  const name = item?.style?.name || item?.styleName;
  const customerPhoto = item?.customerPhotoUrl || item?.appointment?.customerPhotoUrl || '';
  if ((!image || !name) && !customerPhoto) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen?.({ name: name || 'Customer photo', image, customerPhotoUrl: customerPhoto });
      }}
      className="inline-flex items-center gap-2 group"
      aria-label={`View ${name || 'customer'} style reference`}
      title={`${name || 'Customer photo'} — tap to view`}
    >
      <span className="relative inline-flex">
        {image && (
          <img
            src={image}
            alt={`${name} style reference`}
            loading="lazy"
            className={`${size} rounded-xl object-cover object-top border border-amber-400/40 group-hover:ring-2 group-hover:ring-amber-400/50 transition-all`}
          />
        )}
        {customerPhoto && (
          <img
            src={imageUrl(customerPhoto)}
            alt="Customer's shared photo"
            loading="lazy"
            className={`${image ? 'absolute -bottom-1.5 -right-1.5 w-6 h-6 border-2 border-[#14100a]' : `${size} border border-amber-400/40`} rounded-full object-cover object-top`}
          />
        )}
      </span>
      <span className="text-xs font-semibold text-amber-300 hidden sm:inline">
        {name || 'Customer photo'}
      </span>
    </button>
  );
}

/** Full-screen style reference for the barber during the haircut. */
export function StyleReferenceModal({ style, onClose }) {
  useEffect(() => {
    if (!style) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [style, onClose]);

  if (!style) return null;
  return (
    <div
      className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${style.name} style reference`}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close style reference"
        className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/10 border border-white/20 text-white flex items-center justify-center hover:bg-white/20"
      >
        <HiOutlineXMark className="w-6 h-6" />
      </button>
      <div className="flex items-end justify-center gap-4 max-w-full" onClick={(e) => e.stopPropagation()}>
        {style.customerPhotoUrl && (
          <figure className="text-center">
            <img
              src={imageUrl(style.customerPhotoUrl)}
              alt="Customer's current hair"
              className="max-h-[68vh] w-auto max-w-[42vw] rounded-3xl object-contain border border-white/25 shadow-2xl"
            />
            <figcaption className="mt-2.5 text-xs font-bold uppercase tracking-wider text-zinc-300">
              Customer now
            </figcaption>
          </figure>
        )}
        {style.image && (
          <figure className="text-center">
            <img
              src={style.image}
              alt={`${style.name} style reference`}
              className="max-h-[78vh] w-auto max-w-full rounded-3xl object-contain border border-amber-400/30 shadow-2xl"
            />
            <figcaption className="mt-2.5 text-xs font-bold uppercase tracking-wider text-amber-300">
              Target style
            </figcaption>
          </figure>
        )}
      </div>
      <p className="mt-4 text-2xl font-extrabold text-white">{style.name}</p>
      <p className="text-sm text-amber-300">Customer's chosen style — cut to this reference</p>
    </div>
  );
}
