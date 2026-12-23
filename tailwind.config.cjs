// Сборка статического CSS вместо cdn.tailwindcss.com: npm run build:css
module.exports = {
  content: ['./*.html', './*.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Manrope', 'system-ui', '-apple-system', 'sans-serif'],
        serif: ['"Playfair Display"', 'Georgia', 'serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        // Winter 2027 Radiant Champagne Gold (яркое, тёплое сияние шампани)
        amber: {
          50: '#fffcf7',
          100: '#fff5e6',
          200: '#ffe7c7',
          300: '#ffd39e',
          400: '#f5bb7c',
          500: '#e8a25e',
          600: '#cc8242',
          700: '#a35f2c',
          800: '#78421f',
          900: '#4e2914',
          950: '#2a1309',
        },
        crimson: {
          300: '#f56e80',
          400: '#e0314b',
          500: '#c41835',
          600: '#9c0f28',
          700: '#780a1e',
          900: '#4d0613',
          950: '#2c030a',
        },
        pine: {
          300: '#5ec992',
          400: '#2fa66b',
          500: '#1c804e',
          600: '#14633c',
          700: '#0e4a2d',
          900: '#082e1b',
          950: '#051c11',
        },
      },
    },
  },
  plugins: []
};
