// An independent first upload at mobile width, not a desktop-created batch resized afterward.
process.env.FISSION_INTAKE_BROWSER='1';
process.env.FISSION_INTAKE_WIDTH='390';
await import('./fission-batches-render.integration.test.mts');
