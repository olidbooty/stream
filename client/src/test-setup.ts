import { options } from 'preact';

// A hook's state change (the Help button's aria-expanded, say) renders at
// once instead of on the next microtask, so tests can check it straight away.
options.debounceRendering = (callback) => callback();
