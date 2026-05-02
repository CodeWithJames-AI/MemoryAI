import express, { Application, Request, Response } from 'express';
import { setupSentry } from './config/sentry';
import healthRouter from './routes/health';

export function createApp(): Application {
  const app = express();

  app.use(express.json());

  // Setup Sentry before routes
  setupSentry(app);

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

  // Error handler (must be last)
  app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
