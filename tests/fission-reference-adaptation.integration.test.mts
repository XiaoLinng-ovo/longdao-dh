// Reuse the isolated API/worker/storage fixture in its new-task mode.
process.env.FISSION_REFERENCE_ADAPTATION_FIXTURE = '1';
await import('./fission-creative.integration.test.mts');
