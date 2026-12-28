import fs from 'node:fs';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

let projectId: string | undefined = process.env['GOOGLE_CLOUD_PROJECT'];
try {
  const raw = fs.readFileSync(new URL('../../firebase-applet-config.json', import.meta.url), 'utf8');
  const parsed = JSON.parse(raw) as { projectId?: string };
  if (parsed.projectId) {
    projectId = parsed.projectId;
  }
} catch {
  // Fall back to environment default credentials if config file is unavailable
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp(projectId ? { projectId } : undefined);

export const adminAuth = getAuth(adminApp);
