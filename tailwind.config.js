/**
 * Every value here resolves to a heyrav system token (app/heyrav.css,
 * system.heyrav.in), so utilities and component classes draw from one source.
 * The colour names are the token names: `text-ink-3` is `var(--ink-3)`.
 * @type {import('tailwindcss').Config}
 */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/client/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { DEFAULT: 'var(--ink)', 2: 'var(--ink-2)', 3: 'var(--ink-3)', body: 'var(--ink-body)', hover: 'var(--ink-hover)', inv: 'var(--ink-inv)' },
        mut: { DEFAULT: 'var(--mut)', inv: 'var(--mut-inv)' },
        paper: 'var(--paper)',
        surface: { DEFAULT: 'var(--surface)', 2: 'var(--surface-2)', 3: 'var(--surface-3)' },
        line: { DEFAULT: 'var(--line)', 2: 'var(--line-2)' },
        tint: 'var(--tint)',
        ok: { DEFAULT: 'var(--ok)', bg: 'var(--ok-bg)' },
        warn: { DEFAULT: 'var(--warn)', bg: 'var(--warn-bg)' },
        danger: { DEFAULT: 'var(--danger)', bg: 'var(--danger-bg)' },
        sel: 'var(--sel)',
      },
      fontFamily: {
        sans: 'var(--sans)',
        mono: 'var(--mono)',
      },
      fontSize: {
        label: 'var(--t-label)',
        ui: 'var(--t-ui)',
        body: 'var(--t-body)',
      },
      borderRadius: {
        xs: 'var(--r-xs)',
        sm: 'var(--r-sm)',
        md: 'var(--r-md)',
        lg: 'var(--r-lg)',
        pill: 'var(--r-pill)',
      },
      boxShadow: {
        pop: 'var(--shadow-pop)',
      },
      maxWidth: {
        wrap: 'var(--wrap)',
      },
    },
  },
  plugins: [],
};
