import type { FastifyInstance } from 'fastify';
import { registerCatalogExtendedResourceRoutes } from './catalog-resources.js';
import { registerMaterialMetricsRoutes } from './material-metrics.js';
import { registerCampaignFinanceRoutes } from './campaign-finance.js';
import { registerOrdersAttributionRoutes } from './orders-attribution.js';

export async function registerCatalogExtendedRoutes(app: FastifyInstance) {
  await registerCatalogExtendedResourceRoutes(app);
  await registerMaterialMetricsRoutes(app);
  await registerCampaignFinanceRoutes(app);
  await registerOrdersAttributionRoutes(app);
}
