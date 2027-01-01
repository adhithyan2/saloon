import { useEffect, useState } from 'react';
import { HiOutlineStar } from 'react-icons/hi2';
import { customerAPI } from '../../services/api';
import Button from '../ui/Button';

/**
 * Phase 5: post-visit review prompt. Lists completed visits not yet
 * reviewed; one review per visit (enforced server-side).
 */
export default function ReviewPrompt() {
  const [visits, setVisits] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [busyKey, setBusyKey] = useState(null);
  const [error, setError] = useState('');

  const load = () => customerAPI.getReviewableVisits()
    .then((res) => setVisits((res.data.visits || []).filter((v) => !v.reviewed)))
    .catch(() => setVisits([]));

  useEffect(() => { load(); }, []);

  if (!visits.length) return null;

  const keyOf = (v) => v.queueId || v.appointmentId;
  const submit = async (v) => {
    const key = keyOf(v);
    const draft = drafts[key] || {};
    if (!draft.rating) { setError('Pick a star rating first'); return; }
    setBusyKey(key);
    setError('');
    try {
      await customerAPI.createReview({
        queueId: v.queueId, appointmentId: v.appointmentId,
        rating: draft.rating, comment: draft.comment || '',
      });
      await load();
    } catch (e) {
      setError(e.response?.data?.message || 'Could not submit review');
    } finally { setBusyKey(null); }
  };

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5 space-y-4">
      <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Rate your visit</h2>
      {error && <p className="text-xs font-medium text-red-500">{error}</p>}
      {visits.slice(0, 3).map((v) => {
        const key = keyOf(v);
        const draft = drafts[key] || {};
        return (
          <div key={key} className="border-b border-zinc-50 dark:border-zinc-800/50 pb-4 last:border-0 last:pb-0">
            <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
              {v.businessName || 'Salon'}{v.serviceName ? ` · ${v.serviceName}` : ''}
              {v.barberName ? ` · ${v.barberName}` : ''}
            </p>
            <div className="flex items-center gap-1 mt-2">
              {[1, 2, 3, 4, 5].map((star) => (
                <button key={star} type="button" aria-label={`${star} stars`}
                  onClick={() => setDrafts({ ...drafts, [key]: { ...draft, rating: star } })}>
                  <HiOutlineStar className={`w-6 h-6 ${star <= (draft.rating || 0) ? 'text-amber-400 fill-amber-400' : 'text-zinc-300 dark:text-zinc-600'}`} />
                </button>
              ))}
            </div>
            <div className="flex gap-2 mt-2">
              <input value={draft.comment || ''}
                onChange={(e) => setDrafts({ ...drafts, [key]: { ...draft, comment: e.target.value } })}
                placeholder="How was it? (optional)"
                className="flex-1 h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-800 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-primary/20" />
              <Button onClick={() => submit(v)} disabled={busyKey === key}>
                {busyKey === key ? 'Posting…' : 'Post review'}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
