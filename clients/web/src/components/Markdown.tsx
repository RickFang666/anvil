import { memo, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/common";

const PLUGINS = [remarkGfm];

const CodeBlock = memo(function CodeBlock({ code, language }: { code: string; language?: string }) {
	const html = useMemo(() => {
		if (language !== undefined && hljs.getLanguage(language) !== undefined) {
			return hljs.highlight(code, { language, ignoreIllegals: true }).value;
		}
		return hljs.highlightAuto(code).value;
	}, [code, language]);
	return (
		<pre className="my-2 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-xs leading-relaxed">
			<code className="hljs font-mono" dangerouslySetInnerHTML={{ __html: html }} />
		</pre>
	);
});

const components: Components = {
	code({ node, className, children, ...props }) {
		const text = String(children ?? "").replace(/\n$/, "");
		const language = /language-([\w+-]+)/.exec(className ?? "")?.[1];
		if (language === undefined && !text.includes("\n")) {
			return (
				<code className="rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[0.85em] text-zinc-200" {...props}>
					{children}
				</code>
			);
		}
		return <CodeBlock code={text} language={language} />;
	},
	a({ node, children, href, ...props }) {
		return (
			<a
				href={href}
				target="_blank"
				rel="noreferrer"
				className="text-amber-300 underline decoration-amber-500/40 underline-offset-2 hover:decoration-amber-300"
				{...props}
			>
				{children}
			</a>
		);
	},
	table({ node, children, ...props }) {
		return (
			<div className="my-2 overflow-x-auto">
				<table className="w-full border-collapse text-xs" {...props}>
					{children}
				</table>
			</div>
		);
	},
};

/** What the model wrote, as Markdown with tables and highlighted code. */
export const MarkdownView = memo(function MarkdownView({ text }: { text: string }) {
	return (
		<div className="markdown">
			<Markdown remarkPlugins={PLUGINS} components={components}>
				{text}
			</Markdown>
		</div>
	);
});
