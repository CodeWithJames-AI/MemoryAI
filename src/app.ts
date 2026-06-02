import express, { Application, Request, Response } from 'express';
import { initSentry, sentryRequestHandler, sentryErrorHandler } from './config/sentry';
import healthRouter from './routes/health';

// Initialize Sentry as early as possible
initSentry();

export function createApp(): Application {
  const app = express();

  // Sentry request handler must be first
  sentryRequestHandler(app);

  app.use(express.json());

  // Routes
  app.use('/health', healthRouter);

  // Root endpoint
  app.get('/', (_req: Request, res: Response) => {
    res.json({
      name: 'MemoryAI',
      version: '0.1.0',
      status: 'running',
    });
  });

  // 404 handler
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Sentry error handler — after routes, before custom error handler
  sentryErrorHandler(app);

  // Custom error handler (must be last)
  app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
