import type { ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * Renders model output as Markdown with nothing that can leave the app: links become their
 * text, images become their alt text, and raw HTML is dropped. The only clickable thing in a
 * conversation stays the link card that Whale builds itself.
 */
const components: Components = {
  a: ({ children }: { children?: ReactNode }) => <span className="inert-link">{children}</span>,
  img: ({ alt }: { alt?: string }) => (alt ? <span className="inert-image">[{alt}]</span> : null)
}

// gfm turns bare URLs into links; they are rendered by `a` above, so they stay inert text.
const remarkPlugins = [remarkGfm]

export function SafeMarkdown({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={remarkPlugins}
      components={components}
      skipHtml
      // Belt and braces: even if a plugin produced them, these elements are never rendered.
      disallowedElements={['script', 'iframe', 'object', 'embed', 'form', 'input', 'button']}
      unwrapDisallowed
      urlTransform={() => ''}
    >
      {text}
    </Markdown>
  )
}
