import { Application } from 'express';
import * as Sentry from '@sentry/node';

export function initSentry(): void {
  const dsn = process.env.SENTRY_DSN;

  if (!dsn) {
    console.warn('SENTRY_DSN not set — skipping Sentry initialization');
    return;
  }

  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 1.0,
    sendDefaultPii: true,
  });

  console.log('Sentry initialized');
}

export function sentryRequestHandler(app: Application): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(Sentry.Handlers.requestHandler() as any);
}

export function sentryErrorHandler(app: Application): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(Sentry.Handlers.errorHandler() as any);
}
