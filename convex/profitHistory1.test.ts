// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { histories } from './testing/reportHistory.test-support';

// The seeds are split over files so that each takes well under a minute (testing/reportHistory).
histories(import.meta.glob('./**/*.ts'), [1, 2, 3, 4, 5, 6], 'visits');
