import { Hono } from 'hono';
import type { D1Database } from '@cloudflare/workers-types';
import { checkDatabase } from './db';

type AppVariables = {
  requestId: string;
};

type AppEnv = {
  Bindings: {
    DB?: D1Database;
  };
  Variables: AppVariables;
};

const app = new Hono<AppEnv>();

app.use('*', async (context, next) => {
  const requestId = crypto.randomUUID();
  context.set('requestId', requestId);
  context.header('X-Request-ID', requestId);
  await next();
});

app.get('/api/health', async (context) => {
  const database = await checkDatabase(context.env.DB);

  return context.json({
    code: 'OK',
    data: {
      status: database === 'connected' ? 'healthy' : 'degraded',
      database,
    },
    requestId: context.get('requestId'),
  });
});

app.notFound((context) => {
  return context.json(
    {
      code: 'NOT_FOUND',
      data: null,
      requestId: context.get('requestId'),
    },
    404,
  );
});

app.onError((error, context) => {
  console.error('Unhandled API error', error);

  return context.json(
    {
      code: 'INTERNAL_ERROR',
      data: null,
      requestId: context.get('requestId'),
    },
    500,
  );
});

export default app;
