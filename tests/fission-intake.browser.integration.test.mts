// Exercise first upload and actual analysis rather than seeding an analysis receipt.
process.env.FISSION_INTAKE_BROWSER='1';
process.env.FISSION_INTAKE_WIDTH='1440';
await import('./fission-batches-render.integration.test.mts');
