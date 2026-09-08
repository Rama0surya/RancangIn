import { memo, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Mermaid berat (ratusan KB) dan hanya dipakai kalau dokumen benar-benar berisi
// diagram, jadi dimuat sekali saat blok pertama muncul — bukan saat aplikasi dimuat.
let mermaidPromise = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: isDark() ? 'dark' : 'default',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif'
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

const isDark = () => {
  const explicit = document.documentElement.getAttribute('data-theme');
  if (explicit) return explicit === 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
};

let diagramSeq = 0;

function Mermaid({ code }) {
  const [svg, setSvg] = useState('');
  const [failed, setFailed] = useState(false);
  const idRef = useRef(`mmd-${++diagramSeq}`);

  useEffect(() => {
    let alive = true;
    setFailed(false);

    loadMermaid()
      .then((mermaid) => mermaid.render(idRef.current, code))
      .then(({ svg: out }) => alive && setSvg(out))
      .catch(() => alive && setFailed(true));

    return () => {
      alive = false;
    };
  }, [code]);

  // Diagram yang tidak valid tetap ditampilkan sebagai kode supaya isinya tidak
  // hilang dari mata pengguna — sintaks mermaid dari model kadang meleset.
  if (failed) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }

  if (!svg) {
    return (
      <div className="rounded-lg border border-line bg-raised px-3 py-6 text-center text-xs text-faint">
        Menggambar diagram…
      </div>
    );
  }

  return (
    <div
      className="overflow-x-auto rounded-lg border border-line bg-raised p-3 text-center"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

const COMPONENTS = {
  code({ inline, className, children, ...props }) {
    const text = String(children).replace(/\n$/, '');
    const lang = /language-(\w+)/.exec(className || '')?.[1];

    if (!inline && lang === 'mermaid') return <Mermaid code={text} />;

    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
  a({ children, ...props }) {
    return (
      <a {...props} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
};

/** Buang penanda bagian internal supaya tidak terbaca pengguna. */
const clean = (s) => String(s || '').replace(/<!-- \/?rancang:[a-z]+ -->\n?/g, '');

function Markdown({ children, className = '' }) {
  return (
    <div className={`prose-doc ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {clean(children)}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
