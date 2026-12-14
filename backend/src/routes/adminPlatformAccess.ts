// /api/admin/platform-access — people waiting to be added as testers so they can connect
// Facebook or Instagram (see services/platforms/accessRequests.ts). Admin only.

import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { requireAdmin } from '../services/adminAccess';
import { AccessRequestError, deleteAccessRequest, listAccessRequests, setAccessStatus, setOpenToAll } from '../services/platforms/accessRequests';

const router = Router();
router.use(authenticateToken, requireAdmin);

/** Runs a change, then answers with the fresh list. */
const handle = (change: ((req: AuthenticatedRequest) => Promise<void>) | null, fallback: string) => async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (change) await change(req);
    return res.json(await listAccessRequests());
  } catch (error: any) {
    if (error instanceof AccessRequestError) return res.status(error.status).json({ error: error.message });
    console.error(`[PlatformAccess] ${fallback}:`, error?.message || error);
    return res.status(500).json({ error: fallback });
  }
};

router.get('/', handle(null, 'Could not load the requests.'));
router.put('/mode', handle((req) => setOpenToAll(req.body?.platform, req.body?.open, req.userId!), 'Could not change the setting.'));
router.patch('/:id', handle((req) => setAccessStatus(req.params.id, req.body?.status, req.body?.handle, req.userId!), 'Could not update the request.'));
router.delete('/:id', handle((req) => deleteAccessRequest(req.params.id), 'Could not remove the request.'));

export default router;
