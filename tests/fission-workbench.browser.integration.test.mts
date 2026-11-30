// Run the existing real-worker fault scenario through the actual authenticated app.
process.env.FISSION_WORKBENCH_BROWSER = '1';
await import('./fission-batches-render.integration.test.mts');
