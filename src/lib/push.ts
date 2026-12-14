import { prisma } from './prisma.js';

/**
 * Firebase Cloud Messaging sender. Completely optional: when
 * FIREBASE_SERVICE_ACCOUNT_JSON is not configured every call is a no-op, so
 * the API keeps working without push.
 */
type Messaging = {
  sendEachForMulticast(message: unknown): Promise<{
    responses: { success: boolean; error?: { code?: string } }[];
  }>;
};

let messaging: Messaging | null | undefined;

async function getMessaging(): Promise<Messaging | null> {
  if (messaging !== undefined) return messaging;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) {
    messaging = null;
    return null;
  }
  try {
    const json = raw.startsWith('{')
      ? raw
      : Buffer.from(raw, 'base64').toString('utf8');
    const credentials = JSON.parse(json) as Record<string, unknown>;
    const { initializeApp, cert, getApps, getApp } = await import(
      'firebase-admin/app'
    );
    const { getMessaging: fcmFor } = await import('firebase-admin/messaging');
    const app = getApps().length
      ? getApp()
      : initializeApp({
          credential: cert(credentials as Parameters<typeof cert>[0]),
        });
    messaging = fcmFor(app) as unknown as Messaging;
  } catch (error) {
    console.error('Push disabled: invalid Firebase credentials.', error);
    messaging = null;
  }
  return messaging;
}

export function pushEnabled(): boolean {
  return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim());
}

export type PushPayload = {
  title: string;
  body: string;
  /** Flat string map delivered to the app (used for deep-linking). */
  data?: Record<string, string>;
};

/** Fire-and-forget push to every device of a user. Never throws. */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  try {
    const fcm = await getMessaging();
    if (!fcm) return;
    const rows = await prisma.deviceToken.findMany({
      where: { userId },
      select: { token: true },
    });
    if (rows.length === 0) return;
    const tokens = rows.map((r) => r.token);
    const result = await fcm.sendEachForMulticast({
      tokens,
      notification: { title: payload.title, body: payload.body },
      data: payload.data ?? {},
      android: {
        priority: 'high',
        notification: { channelId: 'city_link_social', sound: 'default' },
      },
    });
    const dead: string[] = [];
    result.responses.forEach((r, i) => {
      const code = r.error?.code ?? '';
      if (
        !r.success &&
        (code.includes('registration-token-not-registered') ||
          code.includes('invalid-registration-token') ||
          code.includes('invalid-argument'))
      ) {
        dead.push(tokens[i]);
      }
    });
    if (dead.length) {
      await prisma.deviceToken.deleteMany({ where: { token: { in: dead } } });
    }
  } catch (error) {
    console.error('Push send failed', error);
  }
}
