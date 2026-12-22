import {useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Check, Copy} from 'lucide-react';

function CodeBlock({className, children}: {className?: string; children?: React.ReactNode}) {
  const [copied, setCopied] = useState(false);
  const raw = String(children || '').replace(/\n$/, '');
  const langMatch = /language-(\w+)/.exec(className || '');

  const onCopy = () => {
    navigator.clipboard?.writeText(raw).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-900 text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs text-slate-400">
        <span className="font-mono">{langMatch?.[1] || 'code'}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 text-slate-300 hover:text-white transition-colors"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed font-mono" dir="ltr">
        <code>{raw}</code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({content}: {content: string}) {
  return (
    <div className="izanagi-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({children}) {
            return <>{children}</>;
          },
          code({className, children}) {
            const isBlock = Boolean(className) || String(children).includes('\n');
            if (isBlock) {
              return <CodeBlock className={className}>{children}</CodeBlock>;
            }
            return <code className={className}>{children}</code>;
          },
          a({href, children}) {
            const safe = href && /^https?:\/\//i.test(href) ? href : '#';
            return (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
