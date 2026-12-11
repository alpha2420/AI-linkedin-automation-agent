import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Send, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { HelloSketch } from './HelloSketch';
import { FALLBACK_ANSWER, GREETING, STARTER_QUESTIONS, findTopic } from './helpModel';

interface ChatMessage {
  from: 'guide' | 'you';
  lines: string[];
  goTo?: { view: string; label: string };
  suggestions?: string[];
}

const SEEN_KEY = 'go4-guide-greeted';

/** Floating "how do I…" guide, bottom-left of the screen (toasts use bottom-right). */
export function HelpAssistant({ onNavigate }: { onNavigate: (view: string) => void }) {
  const [open, setOpen] = useState(false);
  const [teaser, setTeaser] = useState(false);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([{ from: 'guide', lines: GREETING, suggestions: STARTER_QUESTIONS }]);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Say hi once, a moment after the first visit.
  useEffect(() => {
    if (localStorage.getItem(SEEN_KEY)) return;
    const t = setTimeout(() => setTeaser(true), 1500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, typing, open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 200);
  }, [open]);

  const openChat = () => {
    setOpen(true);
    setTeaser(false);
    localStorage.setItem(SEEN_KEY, '1');
  };

  const ask = (question: string) => {
    const q = question.trim();
    if (!q || typing) return;
    setMessages((m) => [...m, { from: 'you', lines: [q] }]);
    setInput('');
    setTyping(true);
    const topic = findTopic(q);
    // A short pause so the answer reads like a reply, not a page jump.
    setTimeout(() => {
      setTyping(false);
      setMessages((m) => [
        ...m,
        topic
          ? { from: 'guide', lines: topic.answer, goTo: topic.goTo, suggestions: topic.next }
          : { from: 'guide', lines: FALLBACK_ANSWER, suggestions: STARTER_QUESTIONS },
      ]);
    }, 450);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(input);
  };

  const last = messages[messages.length - 1];

  return (
    <div className="fixed bottom-4 left-4 z-50 flex flex-col items-start gap-3 md:left-[18.5rem]">
      <AnimatePresence>
        {open && (
          <motion.section
            key="panel"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            className="flex h-[min(560px,calc(100vh-7rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
            aria-label="Help guide"
          >
            <header className="guide-header flex items-center gap-3 border-b border-border px-4 py-3">
              <HelloSketch size={44} />
              <div className="min-w-0 flex-1">
                <p className="font-outfit text-sm font-bold text-foreground">Your guide</p>
                <p className="text-xs text-muted-foreground">Ask how to use anything in the app</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close guide">
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
              {messages.map((m, i) => (
                <div key={i} className={cn('flex', m.from === 'you' ? 'justify-end' : 'justify-start gap-2')}>
                  {m.from === 'guide' && <HelloSketch size={26} waving={false} className="mt-0.5 shrink-0" />}
                  <div className={cn(
                    'max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed',
                    m.from === 'you'
                      ? 'rounded-br-md bg-primary text-primary-foreground'
                      : 'rounded-tl-md border border-border bg-muted/60 text-foreground'
                  )}>
                    {m.lines.map((line, j) => (
                      <p key={j} className={cn(j > 0 && 'mt-1.5', /^(\d+\.|•)/.test(line) && 'pl-1')}>{line}</p>
                    ))}
                    {m.goTo && (
                      <button
                        type="button"
                        onClick={() => { onNavigate(m.goTo!.view); setOpen(false); }}
                        className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-highlight-soft px-2.5 py-1.5 text-xs font-semibold text-highlight-foreground ring-1 ring-highlight/40 hover:bg-highlight/30"
                      >
                        {m.goTo.label} <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {typing && (
                <div className="flex items-center gap-2">
                  <HelloSketch size={26} waving={false} className="shrink-0" />
                  <span className="flex gap-1 rounded-2xl border border-border bg-muted/60 px-3 py-3" aria-label="Guide is typing">
                    {[0, 1, 2].map((d) => <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${d * 120}ms` }} />)}
                  </span>
                </div>
              )}
              {!typing && last.from === 'guide' && last.suggestions?.length ? (
                <div className="flex flex-wrap gap-1.5 pl-8">
                  {last.suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => ask(s)}
                      className="rounded-full border border-primary/25 bg-card px-3 py-1 text-xs font-medium text-primary hover:bg-primary/10">
                      {s}
                    </button>
                  ))}
                </div>
              ) : null}
              <div ref={endRef} />
            </div>

            <form onSubmit={submit} className="flex items-center gap-2 border-t border-border bg-card px-3 py-3">
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask, e.g. why is my campaign waiting?"
                className="h-10 flex-1 rounded-xl border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-primary/50 focus:outline-none"
                aria-label="Your question"
                maxLength={300}
              />
              <button type="submit" disabled={!input.trim() || typing}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground disabled:opacity-40" aria-label="Send question">
                <Send className="h-4 w-4" />
              </button>
            </form>
          </motion.section>
        )}
      </AnimatePresence>

      {!open && (
        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={openChat}
            className="group relative rounded-full shadow-lg ring-4 ring-card transition-transform hover:scale-105"
            aria-label="Open help guide"
          >
            <HelloSketch size={60} />
          </button>
          <AnimatePresence>
            {teaser && (
              <motion.button
                type="button"
                key="teaser"
                onClick={openChat}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                className="mb-3 max-w-[220px] rounded-2xl rounded-bl-md border border-border bg-card px-3.5 py-2.5 text-left text-[13px] shadow-lg"
              >
                <span className="font-semibold text-foreground">Hi there!</span>
                <span className="block text-muted-foreground">Ask me how to use anything.</span>
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
