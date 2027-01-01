import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  HiOutlineArrowLeft, HiOutlineArrowRight, HiOutlineCamera, HiOutlineCheck,
  HiOutlinePhoto, HiOutlineShieldCheck, HiOutlineSparkles, HiOutlineTrash,
} from 'react-icons/hi2';
import { PublicHeader, PublicFooter, SectionTitle } from '../../components/public/chrome';
import { salonAPI } from '../../services/api';
import { stylePrice } from '../../components/public/StyleGallery';
import { FINDER_PHOTO_KEY } from '../../utils/salon';


const FACE_SHAPES = [
  { id: 'oval', label: 'Oval', hint: 'Balanced, gently rounded', radius: '50% 50% 48% 48% / 58% 58% 42% 42%' },
  { id: 'round', label: 'Round', hint: 'Full cheeks, soft jaw', radius: '50%' },
  { id: 'square', label: 'Square', hint: 'Strong, wide jaw', radius: '18% 18% 22% 22%' },
  { id: 'heart', label: 'Heart', hint: 'Wide forehead, narrow chin', radius: '46% 46% 50% 50% / 34% 34% 66% 66%' },
  { id: 'diamond', label: 'Diamond', hint: 'Wide cheekbones', radius: '50% 50% 50% 50% / 30% 30% 70% 70%' },
  { id: 'oblong', label: 'Oblong', hint: 'Longer than wide', radius: '46% 46% 46% 46% / 62% 62% 38% 38%' },
];

const QUESTIONS = [
  {
    key: 'hairType', title: 'Your hair type?',
    options: [
      { id: 'straight', label: 'Straight' },
      { id: 'wavy', label: 'Wavy' },
      { id: 'curly', label: 'Curly' },
      { id: 'not-sure', label: 'Not sure' },
    ],
  },
  {
    key: 'length', title: 'Length you want on top?',
    options: [
      { id: 'short', label: 'Short' },
      { id: 'medium', label: 'Medium' },
      { id: 'long', label: 'Long' },
      { id: 'not-sure', label: 'Not sure' },
    ],
  },
  {
    key: 'maintenance', title: 'Daily styling effort?',
    options: [
      { id: 'low', label: 'Low — wash & go' },
      { id: 'medium', label: 'Medium — a little product' },
      { id: 'high', label: 'High — style it daily' },
      { id: 'not-sure', label: 'Not sure' },
    ],
  },
  {
    key: 'beard', title: 'Beard plan?',
    options: [
      { id: 'keep-trim', label: 'Keep it trimmed' },
      { id: 'clean-shave', label: 'Clean shave' },
      { id: 'grow', label: 'Growing it' },
      { id: 'not-sure', label: 'Not sure' },
    ],
  },
  {
    key: 'vibe', title: 'Your vibe?',
    options: [
      { id: 'sharp', label: 'Sharp' },
      { id: 'classic', label: 'Classic' },
      { id: 'trendy', label: 'Trendy' },
      { id: 'natural', label: 'Natural' },
      { id: 'not-sure', label: 'Not sure' },
    ],
  },
];

/** Downscale a selfie to max 900px JPEG so preview/storage stay light. */
function readPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type?.startsWith('image/')) {
      reject(new Error('Please choose an image file (JPG, PNG or WEBP).'));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Photo is too large. Please choose one under 8 MB.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 900 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that photo. Try another one.')); };
    img.src = url;
  });
}

function OptionChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`px-4 py-2.5 rounded-full text-sm font-semibold border transition-colors ${
        active
          ? 'gradient-primary border-transparent'
          : 'border-zinc-800 bg-white/[0.03] text-zinc-300 hover:border-amber-400/50'
      }`}
    >
      {children}
    </button>
  );
}

export default function StyleFinderPage() {
  const navigate = useNavigate();
  const fileRef = useRef(null);
  const [photo, setPhoto] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [answers, setAnswers] = useState({ faceShape: 'not-sure' });
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sharePhoto, setSharePhoto] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const answered = useMemo(
    () => Object.values(answers).filter((v) => v && v !== 'not-sure').length,
    [answers]
  );

  const pickPhoto = async (file) => {
    setPhotoError('');
    try {
      setPhoto(await readPhoto(file));
      setResults(null);
    } catch (e) {
      setPhotoError(e.message);
    }
  };

  const findStyles = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await salonAPI.recommendStyles(answers);
      setResults(res.data.recommendations || []);
      setShowAll(false);
      setTimeout(() => document.getElementById('finder-results')?.scrollIntoView({ behavior: 'smooth' }), 60);
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load recommendations. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const bookStyle = (style) => {
    try {
      if (photo) {
        sessionStorage.setItem(FINDER_PHOTO_KEY, JSON.stringify({ dataUrl: photo, share: sharePhoto }));
      } else {
        sessionStorage.removeItem(FINDER_PHOTO_KEY);
      }
    } catch { /* storage full/blocked: booking still works without photo */ }
    navigate(`/book?style=${encodeURIComponent(style.id)}${style.serviceId ? `&service=${encodeURIComponent(style.serviceId)}` : ''}`);
  };

  const top = results?.slice(0, 3) || [];
  const rest = results?.slice(3) || [];

  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
      <PublicHeader />
      <main className="max-w-6xl mx-auto px-4 sm:px-5 py-12 sm:py-16">
        <Link to="/styles" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-amber-300">
          <HiOutlineArrowLeft className="w-4 h-4" /> All styles
        </Link>
        <div className="mt-4">
          <SectionTitle
            eyebrow="Style finder"
            title="Upload your photo — find your style"
            sub="Add your selfie, answer a few quick questions, and see the styles that suit you — side by side with your own photo."
          />
        </div>

        <div className="grid lg:grid-cols-[380px_1fr] gap-6 items-start">
          {/* Step 1: photo */}
          <section className="glass-card rounded-[28px] p-6">
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-400">Step 1 · Your photo</p>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="user"
              className="hidden"
              aria-label="Upload your selfie"
              onChange={(e) => pickPhoto(e.target.files?.[0])}
            />
            {photo ? (
              <div className="mt-4">
                <img src={photo} alt="Your uploaded selfie preview"
                  className="w-full aspect-[4/5] object-cover object-top rounded-3xl border border-amber-400/30" />
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => fileRef.current?.click()}
                    className="flex-1 py-3 rounded-2xl border border-zinc-700 font-semibold text-sm inline-flex items-center justify-center gap-2 hover:border-amber-400/50">
                    <HiOutlineCamera className="w-4.5 h-4.5" /> Retake / change
                  </button>
                  <button type="button" aria-label="Remove photo"
                    onClick={() => { setPhoto(''); setSharePhoto(false); }}
                    className="px-4 py-3 rounded-2xl border border-zinc-700 text-zinc-300 hover:border-red-400/50 hover:text-red-300">
                    <HiOutlineTrash className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => { e.preventDefault(); setDragging(false); pickPhoto(e.dataTransfer.files?.[0]); }}
                className={`mt-4 w-full aspect-[4/5] rounded-3xl border-2 border-dashed flex flex-col items-center justify-center gap-3 text-center px-6 transition-colors ${
                  dragging ? 'border-amber-300 bg-amber-400/10' : 'border-zinc-700 bg-white/[0.02] hover:border-amber-400/50'
                }`}
              >
                <span className="w-16 h-16 rounded-2xl gradient-primary flex items-center justify-center">
                  <HiOutlinePhoto className="w-8 h-8" />
                </span>
                <span className="font-extrabold text-lg">Upload your selfie</span>
                <span className="text-sm text-zinc-400">Tap to take a photo or choose one — or drag &amp; drop here.</span>
              </button>
            )}
            {photoError && <p className="mt-3 text-sm text-red-300">{photoError}</p>}
            <p className="mt-4 text-xs text-zinc-500 leading-relaxed inline-flex gap-1.5">
              <HiOutlineShieldCheck className="w-4 h-4 text-emerald-300 flex-shrink-0 mt-0.5" />
              Your photo stays on your phone. It is only sent to the salon if you tick
              &ldquo;share my photo&rdquo; while booking — so the barber can see your current hair.
            </p>
          </section>

          {/* Step 2: questions */}
          <section className="glass-card rounded-[28px] p-6 sm:p-7">
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-400">Step 2 · Quick questions</p>
            <h2 className="mt-1.5 font-extrabold text-xl">Which face shape looks like yours?</h2>
            <p className="text-sm text-zinc-400 mt-1">Compare with your selfie — or tap &ldquo;Not sure&rdquo;, no problem.</p>
            <div className="mt-4 grid grid-cols-3 sm:grid-cols-6 gap-2.5">
              {FACE_SHAPES.map((shape) => {
                const active = answers.faceShape === shape.id;
                return (
                  <button
                    key={shape.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAnswers((a) => ({ ...a, faceShape: shape.id }))}
                    className={`rounded-2xl border p-3 text-center transition-all ${
                      active ? 'border-amber-300 bg-amber-400/10' : 'border-zinc-800 bg-white/[0.03] hover:border-amber-400/40'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="block mx-auto w-10 h-12 bg-gradient-to-b from-amber-200/70 to-amber-500/40 border border-amber-300/50"
                      style={{ borderRadius: shape.radius }}
                    />
                    <span className="block mt-2 text-xs font-bold">{shape.label}</span>
                    <span className="block text-[10px] text-zinc-500 leading-tight mt-0.5">{shape.hint}</span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3">
              <OptionChip
                active={answers.faceShape === 'not-sure'}
                onClick={() => setAnswers((a) => ({ ...a, faceShape: 'not-sure' }))}
              >
                Not sure
              </OptionChip>
            </div>

            {QUESTIONS.map((q) => (
              <div key={q.key} className="mt-6">
                <h3 className="font-bold">{q.title}</h3>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {q.options.map((opt) => (
                    <OptionChip
                      key={opt.id}
                      active={answers[q.key] === opt.id}
                      onClick={() => setAnswers((a) => ({ ...a, [q.key]: opt.id }))}
                    >
                      {opt.label}
                    </OptionChip>
                  ))}
                </div>
              </div>
            ))}

            {error && (
              <p className="mt-5 rounded-xl bg-red-500/10 border border-red-400/30 text-red-200 text-sm px-4 py-3">{error}</p>
            )}
            <button
              type="button"
              onClick={findStyles}
              disabled={loading}
              className="mt-7 w-full py-4 rounded-2xl gradient-primary font-bold inline-flex items-center justify-center gap-2 hover:brightness-110 transition disabled:opacity-50 shadow-[0_16px_40px_rgba(212,160,23,0.3)]"
            >
              <HiOutlineSparkles className="w-5 h-5" />
              {loading ? 'Finding your styles…' : `Find my style${answered ? ` (${answered} answered)` : ''}`}
            </button>
            <p className="mt-3 text-center text-[11px] text-zinc-500">
              Recommendations come from your answers matched against our style catalogue —
              your photo is for comparing looks, it is not analysed.
            </p>
          </section>
        </div>

        {/* Step 3: results */}
        {results && (
          <section id="finder-results" className="mt-12">
            <SectionTitle
              eyebrow="Recommended for you"
              title="Your top matches"
              sub={photo
                ? 'Your photo next to each style — imagine the cut on you, then book it.'
                : 'Based on your answers. Add your photo above to compare side by side.'}
            />

            {photo && (
              <label className="mb-6 flex items-start gap-3 glass-card rounded-2xl px-5 py-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sharePhoto}
                  onChange={(e) => setSharePhoto(e.target.checked)}
                  className="mt-0.5 w-5 h-5 accent-amber-400"
                />
                <span className="text-sm text-zinc-300">
                  <b className="text-zinc-50">Share my photo with the salon</b> so the barber can see
                  my current hair when I book. <span className="text-zinc-500">Off by default — without this, your photo never leaves your phone.</span>
                </span>
              </label>
            )}

            <div className="grid md:grid-cols-3 gap-4">
              {top.map((style, i) => (
                <article key={style.id} className="glass-card rounded-[28px] overflow-hidden flex flex-col">
                  <div className={`grid ${photo ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    {photo && (
                      <figure className="relative aspect-[4/5]">
                        <img src={photo} alt="Your selfie" className="absolute inset-0 w-full h-full object-cover object-top" />
                        <figcaption className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/60 text-[10px] font-bold uppercase tracking-wider text-white">
                          You now
                        </figcaption>
                      </figure>
                    )}
                    <figure className="relative aspect-[4/5]">
                      <img src={style.image} alt={style.alt || style.name}
                        className="absolute inset-0 w-full h-full object-cover object-top" />
                      <figcaption className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/60 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                        {style.name}
                      </figcaption>
                      <span className="absolute top-2 right-2 px-2.5 py-1 rounded-full gradient-primary text-xs font-extrabold shadow-lg">
                        {style.matchPercent}% match
                      </span>
                      {i === 0 && (
                        <span className="absolute top-2 left-2 px-2.5 py-1 rounded-full bg-black/60 border border-amber-400/40 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                          Top pick
                        </span>
                      )}
                    </figure>
                  </div>
                  <div className="p-5 flex flex-col flex-1">
                    <h3 className="font-extrabold text-lg">{style.name}</h3>
                    <p className="text-sm text-zinc-400 mt-1">
                      {stylePrice(style) ? <b className="text-amber-300">{stylePrice(style)}</b> : null}
                      {stylePrice(style) ? ' · ' : ''}{style.durationMin} min · {style.maintenance} maintenance
                    </p>
                    {style.reasons?.length > 0 && (
                      <ul className="mt-3 space-y-1.5">
                        {style.reasons.map((reason) => (
                          <li key={reason} className="text-[13px] text-zinc-300 inline-flex items-center gap-1.5 mr-3">
                            <HiOutlineCheck className="w-4 h-4 text-emerald-300 flex-shrink-0" /> {reason}
                          </li>
                        ))}
                      </ul>
                    )}
                    <button
                      type="button"
                      onClick={() => bookStyle(style)}
                      className="mt-auto pt-5"
                    >
                      <span className="w-full py-3.5 rounded-2xl gradient-primary font-bold flex items-center justify-center gap-2 hover:brightness-110 transition">
                        Book this style <HiOutlineArrowRight className="w-5 h-5" />
                      </span>
                    </button>
                  </div>
                </article>
              ))}
            </div>

            {rest.length > 0 && (
              <div className="mt-8">
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="text-sm font-bold text-amber-300 hover:text-amber-200"
                >
                  {showAll ? 'Hide other styles' : `See all ${results.length} styles ranked`}
                </button>
                {showAll && (
                  <ul className="mt-4 grid sm:grid-cols-2 gap-3">
                    {rest.map((style) => (
                      <li key={style.id} className="glass-card rounded-2xl p-3.5 flex items-center gap-3.5">
                        <img src={style.image} alt={style.alt || style.name}
                          className="w-14 h-14 rounded-xl object-cover object-top flex-shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold truncate">{style.name}
                            <span className="ml-2 text-amber-300 text-sm">{style.matchPercent}%</span>
                          </p>
                          <p className="text-xs text-zinc-500 truncate">
                            {(style.reasons || []).join(' · ') || style.description}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => bookStyle(style)}
                          className="px-4 py-2.5 rounded-xl border border-amber-400/40 text-amber-200 text-sm font-bold hover:bg-amber-400/10 flex-shrink-0"
                        >
                          Book
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}
      </main>
      <PublicFooter />
    </div>
  );
}
