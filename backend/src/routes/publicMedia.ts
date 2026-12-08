import { Router } from 'express';
import { verifyMediaToken } from '../services/platforms/publicMedia';

// GET /media/p/:token — serves one uploaded file to a platform that downloads media itself
// (Instagram). No sign-in: the HMAC token names exactly one file and expires (see publicMedia.ts).
const router = Router();

router.get('/:token', (req, res) => {
  const verified = verifyMediaToken(req.params.token);
  if (!verified) return res.sendStatus(403);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.sendFile(verified.filePath, (error) => { if (error && !res.headersSent) res.sendStatus(404); });
});

export default router;
