import * as React from 'react';
import { Check, Copy, Terminal } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

type LangTab = 'curl' | 'js' | 'python' | 'json';

const SNIPPETS: Record<LangTab, string> = {
  curl: `curl -s "https://noobchart.com/api/candles?symbol=XAUUSD&interval=60&limit=120" \\
  -H "Accept: application/json"`,
  js: `const res = await fetch(
  "/api/candles?symbol=INDIA:BANKNIFTY&interval=15&limit=200"
);
const { candles, source, connected } = await res.json();
console.log(source, candles.at(-1));`,
  python: `import requests

r = requests.get(
    "https://noobchart.com/api/candles",
    params={"symbol": "NAS100", "interval": "2h", "limit": 100},
)
bars = r.json()["candles"]
print(f"Latest close: {bars[-1]['close']}")`,
  json: `{
  "ok": true,
  "symbol": "XAUUSD",
  "interval": "7m",
  "feed": "live-stream",
  "candles": [
    { "time": 1796272800, "open": 3648.20, "high": 3655.10, "low": 3646.90, "close": 3654.80 }
  ]
}`,
};

export function BackQuantApiShowcase() {
  const [tab, setTab] = React.useState<LangTab>('python');
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(SNIPPETS[tab]).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  return (
    <div className="nc-bq-terminal-card">
      <div className="nc-bq-terminal-bar">
        <div className="flex items-center gap-2 font-mono text-xs">
          <Terminal className="size-3.5 text-[#4D7CFF]" />
          <span className="text-zinc-300">GET</span>
          <span className="text-zinc-100 font-semibold">/api/candles</span>
          <span className="inline-block h-3.5 w-1.5 bg-[#4D7CFF]" aria-hidden="true" />
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy endpoint snippet"
          className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-100"
        >
          {copied ? <Check className="size-3 text-[#26A69A]" /> : <Copy className="size-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>

      <div className="border-b border-zinc-800/80 px-4 pt-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as LangTab)}>
          <TabsList className="h-8 bg-transparent p-0 gap-4">
            {(['python', 'js', 'curl', 'json'] as LangTab[]).map((id) => (
              <TabsTrigger
                key={id}
                value={id}
                className="rounded-none border-b-2 border-transparent bg-transparent px-0 pb-2 pt-1 font-mono text-xs text-zinc-400 shadow-none hover:text-zinc-200 data-[state=active]:border-[#4D7CFF] data-[state=active]:bg-transparent data-[state=active]:text-zinc-100 data-[state=active]:shadow-none"
              >
                {id === 'js' ? 'JavaScript' : id === 'curl' ? 'cURL' : id === 'json' ? 'Response' : 'Python'}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <pre className="m-0 overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed text-zinc-200">
        <code>{SNIPPETS[tab]}</code>
      </pre>
    </div>
  );
}
