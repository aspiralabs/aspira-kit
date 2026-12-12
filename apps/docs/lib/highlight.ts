// Server side: syntax highlighting for every fenced code block, run inside the
// MDX compile (lib/mdx.ts) so the highlighted markup is baked into the compiled
// doc and no highlighter ships to the browser.
//
// The theme's colours are CSS variables (--code-*, defined in app/globals.css
// for light and dark), so code follows the site's theme toggle without a second
// render. The palette is deliberately quiet: greys and whites, with muted
// accents that keep keys, strings and types apart without shouting.
import { createHighlighter, type ThemeRegistration } from 'shiki'
import rehypeShikiFromHighlighter, { type RehypeShikiCoreOptions } from '@shikijs/rehype/core'

const v = (name: string) => `var(--code-${name})`

const theme: ThemeRegistration = {
  name: 'aspira',
  type: 'dark',
  colors: { 'editor.foreground': v('fg'), 'editor.background': 'transparent' },
  tokenColors: [
    { settings: { foreground: v('fg') } },
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: v('comment'), fontStyle: 'italic' } },
    { scope: ['punctuation', 'meta.brace', 'keyword.operator', 'meta.tag punctuation'], settings: { foreground: v('punctuation') } },
    {
      scope: ['keyword', 'storage', 'storage.type', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'variable.language'],
      settings: { foreground: v('keyword') },
    },
    { scope: ['string', 'string.template', 'punctuation.definition.string', 'markup.inline.raw'], settings: { foreground: v('string') } },
    {
      scope: ['constant.numeric', 'constant.language', 'constant.character', 'support.constant', 'constant.other.color', 'keyword.other.unit'],
      settings: { foreground: v('constant') },
    },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call entity.name.function'], settings: { foreground: v('function') } },
    {
      scope: ['entity.name.type', 'entity.name.class', 'support.class', 'support.type', 'entity.other.inherited-class', 'support.class.component', 'entity.name.tag'],
      settings: { foreground: v('type') },
    },
    {
      scope: [
        'entity.other.attribute-name',
        'meta.object-literal.key',
        'support.type.property-name',
        'variable.other.property',
        'variable.other.object.property',
        'meta.property-name',
      ],
      settings: { foreground: v('key') },
    },
    { scope: ['variable.parameter'], settings: { foreground: v('fg') } },
    { scope: ['markup.heading', 'markup.bold'], settings: { foreground: v('function'), fontStyle: 'bold' } },
    { scope: ['markup.italic'], settings: { fontStyle: 'italic' } },
    { scope: ['markup.underline.link', 'string.other.link'], settings: { foreground: v('type') } },
  ],
}

const LANGS = ['tsx', 'ts', 'jsx', 'js', 'css', 'bash', 'shell', 'json', 'mdx', 'md', 'html'] as const

// One highlighter for the whole process: a build renders every doc page, and
// creating a highlighter per page would reload every grammar each time.
type Highlighter = Awaited<ReturnType<typeof createHighlighter>>
let highlighter: Promise<Highlighter> | undefined

// A rehype plugin entry for @mdx-js/mdx's rehypePlugins.
export async function rehypeHighlight(): Promise<[typeof rehypeShikiFromHighlighter, Highlighter, RehypeShikiCoreOptions]> {
  highlighter ??= createHighlighter({ themes: [theme], langs: [...LANGS] })
  return [
    rehypeShikiFromHighlighter,
    await highlighter,
    {
      theme: 'aspira',
      // Unlabelled and unknown fences render as plain text in the same panel.
      defaultLanguage: 'text',
      fallbackLanguage: 'text',
      transformers: [
        {
          // The panel styling (background, border, padding) lives on the <pre>
          // renderer in components/mdx.tsx; Shiki's inline colours would override it.
          pre(node) {
            delete node.properties.style
          },
        },
      ],
    },
  ]
}
