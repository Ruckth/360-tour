// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { ledgers } from './testing/reportLedger.test-support';

// The seeds are split over files so that each takes well under a minute (testing/reportLedger).
ledgers(import.meta.glob('./**/*.ts'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
