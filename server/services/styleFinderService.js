const { HAIRCUT_STYLES, enrichStyle } = require('../config/haircutStyles');

/**
 * Style finder recommendation engine.
 *
 * Honest method: there is no vision model analysing the customer's
 * photo. The guest answers guided questions (face shape, hair type,
 * desired length, maintenance, beard, vibe) and each catalogue style
 * is scored against its curated tags with fixed weights. The photo is
 * for the guest's own side-by-side comparison (and, only with explicit
 * consent, for the barber to see their current hair).
 *
 * "not-sure" / missing answers are neutral: that attribute is excluded
 * from both the score and the maximum, so match % stays meaningful.
 */

const FACE_SHAPES = Object.freeze(['oval', 'round', 'square', 'heart', 'diamond', 'oblong']);
const HAIR_TYPES = Object.freeze(['straight', 'wavy', 'curly']);
const LENGTHS = Object.freeze(['short', 'medium', 'long']);
const MAINTENANCE = Object.freeze(['low', 'medium', 'high']);
const BEARD_PREFS = Object.freeze(['keep-trim', 'clean-shave', 'grow']);
const VIBES = Object.freeze(['sharp', 'classic', 'trendy', 'natural']);

const WEIGHTS = Object.freeze({
  faceShape: 30,
  hairType: 20,
  length: 15,
  maintenance: 15,
  beard: 10,
  vibe: 10,
});

const LABELS = {
  faceShape: (v) => `Suits ${v} face`,
  hairType: (v) => `Works with ${v} hair`,
  length: (v) => `${v[0].toUpperCase()}${v.slice(1)} length`,
  maintenance: (v) => `${v[0].toUpperCase()}${v.slice(1)} maintenance`,
  beardKeep: 'Pairs well with a beard',
  beardGrow: 'Great while growing a beard',
  beardClean: 'Clean-shaven friendly',
  vibe: (v) => `${v[0].toUpperCase()}${v.slice(1)} look`,
};

function cleanAnswer(value, allowed) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/_/g, '-');
  if (!v || v === 'not-sure' || v === 'unsure') return null;
  return allowed.includes(v) ? v : null;
}

/** Normalise raw answers; unknown / not-sure values become null (neutral). */
function normalizeAnswers(raw = {}) {
  return {
    faceShape: cleanAnswer(raw.faceShape ?? raw.face_shape, FACE_SHAPES),
    hairType: cleanAnswer(raw.hairType ?? raw.hair_type, HAIR_TYPES),
    length: cleanAnswer(raw.length, LENGTHS),
    maintenance: cleanAnswer(raw.maintenance, MAINTENANCE),
    beard: cleanAnswer(raw.beard, BEARD_PREFS),
    vibe: cleanAnswer(raw.vibe, VIBES),
  };
}

const LEVEL = { low: 0, medium: 1, high: 2, short: 0, long: 2 };

function gradedScore(wanted, actual, weight) {
  const diff = Math.abs((LEVEL[wanted] ?? 1) - (LEVEL[actual] ?? 1));
  if (diff === 0) return weight;
  if (diff === 1) return weight / 2;
  return 0;
}

/**
 * Score one style against normalised answers.
 * Returns { score, maxScore, matchPercent, reasons[] }.
 */
function scoreStyle(style, answers = {}) {
  const a = normalizeAnswers(answers);
  let score = 0;
  let maxScore = 0;
  const reasons = [];

  if (a.faceShape) {
    maxScore += WEIGHTS.faceShape;
    if ((style.faceShapes || []).includes(a.faceShape)) {
      score += WEIGHTS.faceShape;
      reasons.push(LABELS.faceShape(a.faceShape));
    }
  }

  if (a.hairType) {
    maxScore += WEIGHTS.hairType;
    if ((style.hairTypes || []).includes(a.hairType)) {
      score += WEIGHTS.hairType;
      reasons.push(LABELS.hairType(a.hairType));
    }
  }

  if (a.length) {
    maxScore += WEIGHTS.length;
    const pts = gradedScore(a.length, style.length, WEIGHTS.length);
    score += pts;
    if (pts === WEIGHTS.length) reasons.push(LABELS.length(a.length));
  }

  if (a.maintenance) {
    maxScore += WEIGHTS.maintenance;
    const pts = gradedScore(a.maintenance, style.maintenance, WEIGHTS.maintenance);
    score += pts;
    if (pts === WEIGHTS.maintenance) reasons.push(LABELS.maintenance(a.maintenance));
  }

  if (a.beard) {
    maxScore += WEIGHTS.beard;
    if (a.beard === 'clean-shave') {
      // A beard service makes no sense clean-shaven; haircuts all fit.
      if (style.category !== 'beard') {
        score += WEIGHTS.beard;
        reasons.push(LABELS.beardClean);
      }
    } else if (style.beardFriendly) {
      score += WEIGHTS.beard;
      reasons.push(a.beard === 'grow' ? LABELS.beardGrow : LABELS.beardKeep);
      // The beard service itself is the strongest match for beard care.
      if (style.category === 'beard') score += WEIGHTS.beard / 2;
    }
    if (a.beard !== 'clean-shave' && style.category === 'beard') {
      maxScore += WEIGHTS.beard / 2;
    }
  }

  if (a.vibe) {
    maxScore += WEIGHTS.vibe;
    if ((style.vibe || []).includes(a.vibe)) {
      score += WEIGHTS.vibe;
      reasons.push(LABELS.vibe(a.vibe));
    }
  }

  const matchPercent = maxScore > 0
    ? Math.round(Math.min(100, Math.max(0, (score / maxScore) * 100)))
    : 0;

  return { score, maxScore, matchPercent, reasons };
}

/**
 * Rank the whole catalogue for the answers, best first.
 * Ties keep catalogue order (stable). Each row is the enriched style
 * (price/service when services are given) + match fields.
 */
function recommendStyles(rawAnswers = {}, services = []) {
  const answers = normalizeAnswers(rawAnswers);
  return HAIRCUT_STYLES
    .map((style, index) => {
      const scored = scoreStyle(style, answers);
      return {
        ...enrichStyle(style, services),
        matchPercent: scored.matchPercent,
        score: scored.score,
        reasons: scored.reasons,
        _index: index,
      };
    })
    .sort((x, y) => y.matchPercent - x.matchPercent || y.score - x.score || x._index - y._index)
    .map(({ _index, ...row }) => row);
}

module.exports = {
  FACE_SHAPES,
  HAIR_TYPES,
  LENGTHS,
  MAINTENANCE,
  BEARD_PREFS,
  VIBES,
  WEIGHTS,
  normalizeAnswers,
  scoreStyle,
  recommendStyles,
};
