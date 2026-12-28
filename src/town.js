// Picks the town pack: <html data-town="..."> in the browser, HPP_TOWN in Node
// tests, Newton by default. Everything town-specific lives in the pack.
const id = globalThis.document?.documentElement?.dataset?.town || globalThis.HPP_TOWN || 'newton';
export const TOWN = (id === 'brookline' ? await import('./towns/brookline.js') : await import('./towns/newton.js')).default;
