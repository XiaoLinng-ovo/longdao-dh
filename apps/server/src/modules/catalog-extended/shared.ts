import type { FastifyRequest } from 'fastify';
import { HttpError, pageProperties as httpPageProperties } from '../../infrastructure/http.js';
import { workspaceUser } from '../../infrastructure/http.js';

export const catalogPageProperties = { ...httpPageProperties };

export type PageQuery = {
  page: number;
  pageSize: number;
};

export async function requireWorkspaceUser(request: FastifyRequest) {
  return workspaceUser(request);
}

export async function requireWriter(request: FastifyRequest) {
  return workspaceUser(request, ['brand_operator', 'creator', 'agency_operator', 'tenant_admin', 'platform_admin']);
}

export function asDateString(value: string | undefined, field: string) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'INVALID_DATE', `${field} must use YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'INVALID_DATE', `${field} must be a valid date`);
  return value;
}

export function requireDateRange(start: string | undefined, end: string | undefined) {
  if (start && end && end < start) throw new HttpError(400, 'INVALID_DATE_RANGE', 'periodEnd must not be before periodStart');
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ensureObjectOptional(value: unknown) {
  if (value === undefined || value === null) return {};
  if (!isObjectRecord(value)) throw new HttpError(400, 'INVALID_JSON_OBJECT');
  return value;
}
