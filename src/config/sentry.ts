import { Application } from 'express';
import * as Sentry from '@sentry/node';

export function setupSentry(app: Application): void {
  const dsn = process.env.SENTRY_DSN;

  if (!dsn) {
    console.warn('SENTRY_DSN not set — skipping Sentry initialization');
    return;
  }

  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 1.0,
  });

  // Sentry request handler must be first middleware
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(Sentry.Handlers.requestHandler() as any);

  // Sentry error handler must be before other error handlers
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(Sentry.Handlers.errorHandler() as any);

  console.log('Sentry initialized');
}
