// Server side: compile a doc body to a function-body module string. The client
// evaluates it with the component scope (see components/doc-body.tsx). MDX
// export statements survive this path, which next-mdx-remote strips, and the
// docs use them for interactive demos. Code fences are syntax highlighted
// here too (lib/highlight.ts), so the client only renders the result.
import { compile } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'
import rehypeSlug from 'rehype-slug'
import { rehypeHighlight } from '@/lib/highlight'

export async function compileDoc(body: string): Promise<string> {
  const file = await compile(body, {
    outputFormat: 'function-body',
    development: false,
    remarkPlugins: [remarkGfm],
    rehypePlugins: [rehypeSlug, await rehypeHighlight()],
  })
  return String(file)
}
