import { MotionGlobalConfig } from 'motion/react';

// happy-dom's Web Animations stub never finishes (it cancels with AbortError), so Motion would keep
// closing content in the DOM. Tests check states, not motion: finish every animation at once.
MotionGlobalConfig.skipAnimations = true;
