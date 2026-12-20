import Markdown from 'react-markdown'
import gfm from 'remark-gfm'

// Notes are local. Disable HTML and remote images; links require an explicit click.
export default function FormattedNote({ value }: { value: string }) {
  return (
    <Markdown
      remarkPlugins={[gfm]}
      skipHtml
      components={{
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ children, href }) => (
          <a href={href} rel="noopener noreferrer" target="_blank">
            {children}
          </a>
        ),
        input: ({ checked }) => <span>{checked ? '☑ ' : '☐ '}</span>,
      }}
    >
      {value}
    </Markdown>
  )
}
