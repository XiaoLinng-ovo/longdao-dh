import '@testing-library/jest-dom/vitest';

beforeEach(() => {
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});
