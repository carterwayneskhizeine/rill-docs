import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const config: Config = {
  title: 'Rill Developer Handbook',
  tagline: '通过 Rill 的真实源码学习 Agentic AI Systems',
  favicon: 'img/rill-logo.png',
  url: process.env.RILL_DOCS_URL || 'https://rill-agent-docs.goldierill.com',
  baseUrl: '/',
  trailingSlash: true,
  onBrokenLinks: 'throw',
  i18n: {defaultLocale: 'zh-Hans', locales: ['zh-Hans']},
  markdown: {mermaid: true},
  themes: [
    '@docusaurus/theme-mermaid',
    ['@easyops-cn/docusaurus-search-local', {
      hashed: true,
      language: ['zh', 'en'],
      indexBlog: false,
      docsRouteBasePath: '/',
    }],
  ],
  presets: [
    ['classic', {
      docs: {sidebarPath: './sidebars.ts', routeBasePath: '/'},
      blog: false,
      theme: {customCss: './src/css/custom.css'},
    } satisfies Preset.Options],
  ],
  themeConfig: {
    colorMode: {respectPrefersColorScheme: true},
    navbar: {
      title: 'Rill',
      logo: {alt: 'Rill', src: 'img/rill-logo.svg'},
      items: [
        {type: 'docSidebar', sidebarId: 'handbook', position: 'left', label: '开发者手册'},
        {href: 'https://github.com/carterwayneskhizeine/rill-agent', label: '源码 · GitHub', position: 'right'},
      ],
    },
    footer: {
      style: 'dark',
      copyright: 'Rill Developer Handbook · Learn by building',
    },
    prism: {theme: prismThemes.github, darkTheme: prismThemes.dracula, additionalLanguages: ['bash', 'json']},
  } satisfies Preset.ThemeConfig,
};

export default config;
