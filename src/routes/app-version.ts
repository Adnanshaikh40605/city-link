import { Router } from 'express';

const router = Router();

function intEnv(name: string): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Public, cacheable release gate for the mobile apps.
 *
 * The Android app primarily relies on Google Play's In-App Updates API, which
 * detects every new Play release automatically. This endpoint is the safety net
 * for devices where that API cannot run (e.g. app not installed from Play):
 * set ANDROID_MIN_VERSION_CODE on the server to force older builds to update.
 * It defaults to 0 (never blocks), so no per-release change is required.
 */
router.get('/version', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({
    android: {
      minVersionCode: intEnv('ANDROID_MIN_VERSION_CODE'),
      storeUrl:
        process.env.ANDROID_STORE_URL ??
        'https://play.google.com/store/apps/details?id=com.citylink.city_link',
    },
    ios: {
      minVersionCode: intEnv('IOS_MIN_VERSION_CODE'),
      storeUrl: process.env.IOS_STORE_URL ?? '',
    },
  });
});

export default router;
