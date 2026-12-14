import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import homeRoutes from './routes/home.js';
import liveRoutes from './routes/live.js';
import matchesRoutes from './routes/matches.js';
import tournamentsRoutes from './routes/tournaments.js';
import newsRoutes from './routes/news.js';
import profileRoutes from './routes/profile.js';
import watchHistoryRoutes from './routes/watchHistory.js';
import adminRoutes from './routes/admin.js';
import showsRoutes from './routes/shows.js';
import dailyUpdateRoutes from './routes/daily-updates.js';
import socialRoutes from './routes/social.js';
import socialGraphRoutes from './routes/social-graph.js';
import usersRoutes from './routes/users.js';
import appVersionRoutes from './routes/app-version.js';
import analyticsRoutes from './routes/analytics.js';
import { pollsPublicRouter, pollsAdminRouter } from './routes/polls.js';
import { adsPublicRouter, adsAdminRouter } from './routes/ads.js';
import { requireAdmin, requireAuth } from './middleware/auth.js';
import { UPLOAD_DIR } from './lib/uploads.js';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'city-link-api', phase: 3 });
  });

  app.use('/auth', authRoutes);
  app.use('/home', homeRoutes);
  app.use('/live', liveRoutes);
  app.use('/matches', matchesRoutes);
  app.use('/tournaments', tournamentsRoutes);
  app.use('/news', newsRoutes);
  app.use('/profile', profileRoutes);
  app.use('/watch-history', watchHistoryRoutes);
  app.use('/shows', showsRoutes);
  app.use('/daily-updates', dailyUpdateRoutes);
  app.use('/social', socialGraphRoutes);
  app.use('/social', socialRoutes);
  app.use('/users', usersRoutes);
  app.use('/app', appVersionRoutes);
  app.use('/analytics', analyticsRoutes);
  app.use('/polls', pollsPublicRouter);
  app.use('/admin/polls', requireAuth, requireAdmin, pollsAdminRouter);
  app.use('/ads', adsPublicRouter);
  app.use('/admin/ads', requireAuth, requireAdmin, adsAdminRouter);
  app.use('/admin', adminRoutes);

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error(err);
      res.status(500).json({ error: 'Internal server error.' });
    },
  );

  return app;
}
