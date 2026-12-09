// The two typefaces the product is set in, served from this site's own /fonts/ (copied from the font packages by the
// site plugin), so no page asks another host for anything. The same rules are written into every public page and into
// the app's page.

const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

export interface FontFile { file: string; from: string; family: string; style: 'normal' | 'italic'; weight: string; range: string; format: string }

const franklin = (subset: 'latin' | 'latin-ext', style: 'normal' | 'italic'): FontFile => ({
  file: `libre-franklin-${subset}-wght-${style}.woff2`,
  from: `@fontsource-variable/libre-franklin/files/libre-franklin-${subset}-wght-${style}.woff2`,
  family: 'Libre Franklin Variable', style, weight: '100 900', range: subset === 'latin' ? LATIN : LATIN_EXT, format: "format('woff2-variations')",
});
const marcellus = (subset: 'latin' | 'latin-ext'): FontFile => ({
  file: `marcellus-${subset}-400-normal.woff2`,
  from: `@fontsource/marcellus/files/marcellus-${subset}-400-normal.woff2`,
  family: 'Marcellus', style: 'normal', weight: '400', range: subset === 'latin' ? LATIN : LATIN_EXT, format: "format('woff2')",
});

export const FONT_FILES: readonly FontFile[] = [
  marcellus('latin'), marcellus('latin-ext'),
  franklin('latin', 'normal'), franklin('latin-ext', 'normal'), franklin('latin', 'italic'), franklin('latin-ext', 'italic'),
];

/** The two upright latin files every page asks for first. */
export const PRELOADED: readonly string[] = ['marcellus-latin-400-normal.woff2', 'libre-franklin-latin-wght-normal.woff2'];

export const fontCss = (): string => FONT_FILES.map((f) =>
  `@font-face { font-family: '${f.family}'; font-style: ${f.style}; font-display: swap; font-weight: ${f.weight}; src: url(/fonts/${f.file}) ${f.format}; unicode-range: ${f.range}; }`).join('\n');

/** The head lines every page shares: the preloads, the icons and the colour a phone gives its address bar. */
export const headLinks = (): string => [
  ...PRELOADED.map((file) => `<link rel="preload" href="/fonts/${file}" as="font" type="font/woff2" crossorigin>`),
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
  '<link rel="icon" href="/icon-192.png" type="image/png" sizes="192x192">',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
  '<meta name="theme-color" content="#232833">',
].join('\n');
