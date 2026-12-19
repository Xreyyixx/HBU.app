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
        // Winter 2027 Champagne Gold (заменяет резкий оранжево-жёлтый янтарь по всему сайту)
        amber: {
          50: '#fffaf3',
          100: '#fff2e0',
          200: '#fce3c2',
          300: '#f5cb99',
          400: '#e8b178',
          500: '#d8965d',
          600: '#b97442',
          700: '#8f522b',
          800: '#68391f',
          900: '#452414',
          950: '#24110a',
        },
        crimson: {
          300: '#f78aa6',
          400: '#eb557d',
          500: '#cf2453',
          600: '#a8143e',
          700: '#7f0e2f',
          900: '#3f0718',
          950: '#24050e',
        },
        pine: {
          300: '#5ec7a0',
          400: '#34a37b',
          500: '#1f7a5a',
          600: '#155c43',
          700: '#0f4431',
          900: '#09241a',
          950: '#051510',
        },
      },
    },
  },
  plugins: []
};
