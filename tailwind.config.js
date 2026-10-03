/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          forest: '#1A5129',
          green: '#5F982F',
          lime: '#C5D933',
          cream: '#F2E8DD',
          sage: '#B9B78F',
          wine: '#7B1E1E',
          navy: '#1E293B',
          slate: '#475569',
        },
      },
      fontSize: {
        xxs: ['0.625rem', { lineHeight: '0.875rem' }],
      },
      boxShadow: {
        border: 'var(--shadow-border)',
        float: 'var(--shadow-float)',
      },
    },
  },
  plugins: [],
};
