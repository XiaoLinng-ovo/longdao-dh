import type { MySqlConfig } from './config';

export type SqlValue = string | number | boolean | Date | null;

export type QueryResult<Row extends Record<string, unknown> = Record<string, unknown>> = {
  rows: Row[];
  rowCount: number;
};

export type DatabaseHealth =
  | { status: 'connected'; database: 'mysql'; databaseName: string }
  | { status: 'unavailable'; database: 'mysql'; reason: 'transport_not_configured' | 'not_configured' };

export type SqlRequest = {
  database: string;
  sql: string;
  params: readonly SqlValue[];
};

/**
 * Provider-neutral transport boundary for an HTTP/HTTPS-compatible MySQL
 * gateway. A concrete provider must implement this contract before Workers
 * can execute MySQL queries; no provider is assumed by this project yet.
 */
export interface MySqlTransport {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    request: SqlRequest,
  ): Promise<QueryResult<Row>>;
  execute(request: SqlRequest): Promise<{ affectedRows: number }>;
  transaction<Result>(work: (transaction: MySqlTransport) => Promise<Result>): Promise<Result>;
}

export interface DatabaseAdapter {
  readonly dialect: 'mysql';
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<QueryResult<Row>>;
  execute(sql: string, params?: readonly SqlValue[]): Promise<{ affectedRows: number }>;
  transaction<Result>(work: (transaction: DatabaseAdapter) => Promise<Result>): Promise<Result>;
  health(): Promise<DatabaseHealth>;
}

export class DatabaseTransportNotConfiguredError extends Error {
  constructor() {
    super('MySQL transport is not configured for the current Cloudflare Workers runtime.');
    this.name = 'DatabaseTransportNotConfiguredError';
  }
}

/**
 * This is the stable boundary used by future repositories. It intentionally
 * exposes no driver-specific connection or pool types.
 */
export abstract class Repository {
  protected constructor(protected readonly database: DatabaseAdapter) {}

  protected query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<QueryResult<Row>> {
    return this.database.query<Row>(sql, params);
  }

  protected execute(sql: string, params?: readonly SqlValue[]): Promise<{ affectedRows: number }> {
    return this.database.execute(sql, params);
  }

  protected transaction<Result>(work: (transaction: DatabaseAdapter) => Promise<Result>): Promise<Result> {
    return this.database.transaction(work);
  }
}

type MySqlAdapterOptions = {
  /** A selected HTTP/HTTPS transport can be injected when available. */
  transport?: MySqlTransport;
};

/**
 * Creates the Workers-safe MySQL adapter. Until a real HTTP/HTTPS-compatible
 * transport is injected, query operations fail explicitly instead of falling
 * back to D1 or pretending that a TCP connection exists in Workers.
 */
export function createMySqlAdapter(config: MySqlConfig, options: MySqlAdapterOptions = {}): DatabaseAdapter {
  return new MySqlAdapter(config, options.transport);
}

class MySqlAdapter implements DatabaseAdapter {
  readonly dialect = 'mysql' as const;

  constructor(
    private readonly config: MySqlConfig,
    private readonly transport?: MySqlTransport,
  ) {}

  async query<Row extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<QueryResult<Row>> {
    return this.requireTransport().query<Row>({ database: this.config.database, sql, params });
  }

  async execute(sql: string, params: readonly SqlValue[] = []): Promise<{ affectedRows: number }> {
    return this.requireTransport().execute({ database: this.config.database, sql, params });
  }

  async transaction<Result>(work: (transaction: DatabaseAdapter) => Promise<Result>): Promise<Result> {
    const transport = this.requireTransport();
    return transport.transaction((transactionTransport) =>
      work(new MySqlAdapter(this.config, transactionTransport)),
    );
  }

  async health(): Promise<DatabaseHealth> {
    if (!this.transport) {
      return { status: 'unavailable', database: 'mysql', reason: 'transport_not_configured' };
    }

    try {
      const result = await this.query<{ ok: number; database_name: string }>(
        'SELECT 1 AS ok, DATABASE() AS database_name',
      );
      const row = result.rows[0];
      return row?.ok === 1 && row.database_name === this.config.database
        ? { status: 'connected', database: 'mysql', databaseName: row.database_name }
        : { status: 'unavailable', database: 'mysql', reason: 'not_configured' };
    } catch {
      return { status: 'unavailable', database: 'mysql', reason: 'not_configured' };
    }
  }

  private requireTransport(): MySqlTransport {
    if (!this.transport) throw new DatabaseTransportNotConfiguredError();
    return this.transport;
  }
}
