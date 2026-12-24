import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

/**
 * Testing Library's 1 s `waitFor`/`findBy` budget is measured in wall-clock
 * time, so a loaded machine running the suite in parallel can miss it even when
 * the behaviour under test is correct. The server suites already get a larger
 * budget; keep the UI side consistent so a slow CI box reports real failures
 * instead of scheduler noise.
 */
configure({ asyncUtilTimeout: 5_000 });
