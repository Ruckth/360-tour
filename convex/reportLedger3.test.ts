// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { ledgers } from './testing/reportLedger.test-support';

// The seeds are split over files so that each takes well under a minute (testing/reportLedger).
ledgers(import.meta.glob('./**/*.ts'), [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36]);
