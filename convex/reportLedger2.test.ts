// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { ledgers } from './testing/reportLedger.test-support';

// The seeds are split over files so that each takes well under a minute (testing/reportLedger).
ledgers(import.meta.glob('./**/*.ts'), [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
