const express = require('express');
const multer = require('multer');
const {
  bookGuest, joinGuestQueue, trackGuest, createGuestReview,
} = require('../controllers/guestController');
const { rateLimit } = require('../middleware/rateLimit');
const { saveUpload } = require('../services/storageService');

const router = express.Router();

// Guest endpoints are unauthenticated by design (name + phone is the
// identity), so they are rate-limited per IP.
const bookLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: 'Too many booking attempts. Please try again in a few minutes.' });
const trackLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 300, message: 'Too many tracking requests. Please try again shortly.' });
const reviewLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, message: 'Too many review attempts. Please try again later.' });
const photoLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many photo uploads. Please try again in a few minutes.' });

router.post('/book', bookLimiter, bookGuest);
router.post('/queue/join', bookLimiter, joinGuestQueue);
router.get('/track/:queueId', trackLimiter, trackGuest);
router.post('/reviews', reviewLimiter, createGuestReview);

// Style-finder selfie upload. The client only calls this when the
// guest explicitly consents to share their photo with the salon;
// without consent the photo never leaves their device. Same image
// validation as owner uploads (MIME allowlist, 5 MB cap, extension
// from validated MIME in storageService). Ownership is recorded as
// 'guest', so only the owner can delete it via /api/uploads/delete.
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_TYPES.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Unsupported file type. Please upload a JPG, PNG, WEBP or GIF image.'));
  },
});

router.post('/photo', photoLimiter, (req, res, next) => {
  photoUpload.single('image')(req, res, async (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Image is too large. Maximum size is 5 MB.'
        : err.message || 'Image upload failed. Please try again.';
      return res.status(400).json({ message });
    }
    try {
      if (!req.file) return res.status(400).json({ message: 'No image was selected.' });
      const result = await saveUpload(req.file, 'guest');
      return res.status(201).json({ url: result.url, message: 'Photo uploaded' });
    } catch (error) {
      return next(error);
    }
  });
});

module.exports = router;
