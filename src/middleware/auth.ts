import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  try {
    req.user = await adminAuth.verifyIdToken(token);
    next();
    return;
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid token' });
    return;
  }
};

function getConfiguredAdminAllowlist(): { adminUid: string; adminEmail: string } {
  return {
    adminUid: (process.env['ADMIN_UID'] ?? '').trim(),
    adminEmail: (process.env['ADMIN_EMAIL'] ?? '').trim().toLowerCase(),
  };
}

export function isAdminAllowlistConfigured(): boolean {
  const { adminUid, adminEmail } = getConfiguredAdminAllowlist();
  return adminUid.length > 0 || adminEmail.length > 0;
}

export function isAdminDecodedToken(user: DecodedIdToken): boolean {
  const { adminUid, adminEmail } = getConfiguredAdminAllowlist();
  if (!adminUid && !adminEmail) return false;
  if (adminUid && user.uid === adminUid) return true;
  if (
    adminEmail &&
    user.email_verified === true &&
    typeof user.email === 'string' &&
    user.email.trim().toLowerCase() === adminEmail
  ) {
    return true;
  }
  return false;
}

/**
 * Optionally inspects Authorization: Bearer <token> and returns the verified
 * DecodedIdToken only when it matches the server's admin allowlist.
 * Returns null silently for anonymous or non-admin callers.
 */
export async function verifyOptionalAdmin(req: Request): Promise<DecodedIdToken | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    return isAdminDecodedToken(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  await requireAuth(req, res, () => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized: Missing verified user' });
      return;
    }
    if (!isAdminAllowlistConfigured()) {
      res.status(403).json({
        error:
          'Admin mode is not configured yet. Set ADMIN_EMAIL or ADMIN_UID in Settings > Secrets (or your server .env) and restart.',
        reason: 'not_configured',
        email: req.user.email ?? '',
        uid: req.user.uid,
      });
      return;
    }
    if (!isAdminDecodedToken(req.user)) {
      res.status(403).json({
        error: 'This Google account is not authorized for admin access.',
        reason: 'forbidden',
        email: req.user.email ?? '',
        uid: req.user.uid,
      });
      return;
    }
    next();
  });
};

