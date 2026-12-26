import { memo, useEffect, useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/common";
import { Check, Copy } from "lucide-react";

const PLUGINS = [remarkGfm];

const CodeBlock = memo(function CodeBlock({ code, language }: { code: string; language?: string }) {
	const html = useMemo(() => {
		if (language !== undefined && hljs.getLanguage(language) !== undefined) {
			return hljs.highlight(code, { language, ignoreIllegals: true }).value;
		}
		return hljs.highlightAuto(code).value;
	}, [code, language]);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), 1600);
		return () => window.clearTimeout(timer);
	}, [copied]);

	const copy = () => {
		if (navigator.clipboard === undefined) return;
		void navigator.clipboard.writeText(code).then(
			() => setCopied(true),
			() => undefined,
		);
	};

	return (
		<div className="my-2.5 overflow-hidden rounded-card border border-line bg-surface-0">
			<div className="flex items-center justify-between gap-2 border-b border-line/70 bg-surface-2/60 px-3 py-1">
				<span className="font-mono text-[11px] text-fg-subtle">{language ?? "code"}</span>
				<button
					type="button"
					onClick={copy}
					aria-label="Copy code"
					title="Copy code"
					className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11px] text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
				>
					{copied ? <Check className="size-3 text-emerald-400" aria-hidden /> : <Copy className="size-3" aria-hidden />}
					{copied ? "Copied" : "Copy"}
				</button>
			</div>
			<pre className="overflow-x-auto p-3 text-xs leading-relaxed">
				<code className="hljs font-mono" dangerouslySetInnerHTML={{ __html: html }} />
			</pre>
		</div>
	);
});

const components: Components = {
	code({ node, className, children, ...props }) {
		const text = String(children ?? "").replace(/\n$/, "");
		const language = /language-([\w+-]+)/.exec(className ?? "")?.[1];
		if (language === undefined && !text.includes("\n")) {
			return (
				<code
					className="rounded-[5px] border border-line bg-surface-2 px-1 py-px font-mono text-[0.85em] text-zinc-200"
					{...props}
				>
					{children}
				</code>
			);
		}
		return <CodeBlock code={text} language={language} />;
	},
	a({ node, children, href, ...props }) {
		return (
			<a href={href} target="_blank" rel="noreferrer" {...props}>
				{children}
			</a>
		);
	},
	table({ node, children, ...props }) {
		return (
			<div className="my-2.5 overflow-x-auto rounded-card border border-line">
				<table {...props}>{children}</table>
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
