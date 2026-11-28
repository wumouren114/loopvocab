/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          'sans-serif',
        ],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        paper: {
          50: '#FAF9F6',
          100: '#F3F1EC',
          200: '#E7E3DA',
        },
        sage: {
          50: '#F1F7F4',
          100: '#DCF0E5',
          500: '#2E8B6E',
          600: '#24735A',
          700: '#1D5C48',
        },
      },
    },
  },
  plugins: [],
};
