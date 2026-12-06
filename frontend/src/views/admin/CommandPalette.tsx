import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import {
  PALETTE_GROUP_ORDER, SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS,
  buildStaticCommands, filterCommands, orderByGroup, searchResultItems, wrapIndex,
  type PaletteItem, type PaletteTarget
} from './palette';
import type { SearchResults } from './types';

export function CommandPalette({ open, onClose, onSelect }: { open: boolean; onClose: () => void; onSelect: (target: PaletteTarget) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const staticCommands = useMemo(() => buildStaticCommands(), []);

  // Reset and focus when opened; restore focus to the opener when closed.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery(''); setResults(null); setSearchError(''); setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => { window.clearTimeout(timer); if (opener && document.contains(opener)) opener.focus(); };
  }, [open]);

  // Debounced live search (min 2 chars). A newer keystroke aborts the older request.
  useEffect(() => {
    const term = query.trim();
    if (!open || term.length < SEARCH_MIN_CHARS) { setResults(null); setSearching(false); setSearchError(''); return; }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const next = await apiRequest<SearchResults>(`/api/admin/search?q=${encodeURIComponent(term)}`, { signal: controller.signal });
        if (!controller.signal.aborted) { setResults(next); setSearchError(''); }
      } catch (error: any) {
        if (!controller.signal.aborted) { setResults(null); setSearchError(error.message || 'Search is unavailable.'); }
      } finally { if (!controller.signal.aborted) setSearching(false); }
    }, SEARCH_DEBOUNCE_MS);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, open]);

  const items = useMemo(() => orderByGroup([...filterCommands(staticCommands, query), ...searchResultItems(results)]), [staticCommands, query, results]);
  useEffect(() => { setActiveIndex((index) => items.length ? Math.min(index, items.length - 1) : 0); }, [items.length]);
  useEffect(() => { setActiveIndex(0); }, [query]);

  const activeItem = items[activeIndex];
  const optionId = (item: PaletteItem) => `${baseId}-opt-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  useEffect(() => {
    if (!activeItem) return;
    document.getElementById(optionId(activeItem))?.scrollIntoView?.({ block: 'nearest' });
  }, [activeItem]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    onSelect(item.target);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => wrapIndex(index, 1, items.length)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => wrapIndex(index, -1, items.length)); }
    else if (event.key === 'Home') { event.preventDefault(); setActiveIndex(0); }
    else if (event.key === 'End') { event.preventDefault(); setActiveIndex(Math.max(0, items.length - 1)); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(activeItem); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    else if (event.key === 'Tab') { event.preventDefault(); } // single-field dialog: keep focus in the input
  };

  if (!open) return null;
  const term = query.trim();

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh]">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="glass-panel-heavy relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border shadow-xl" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? optionId(activeItem) : undefined}
            aria-label="Search sections, actions, users, accounts, campaigns and leads"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Go to a section, run an action, or search…"
            className="h-12 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground sm:inline">Esc</kbd>
        </div>

        <div ref={listRef} id={listboxId} role="listbox" aria-label="Results" className="flex-1 overflow-y-auto p-2">
          {PALETTE_GROUP_ORDER.map((group) => {
            const groupItems = items.filter((item) => item.group === group);
            if (!groupItems.length) return null;
            return (
              <div key={group} role="group" aria-labelledby={`${baseId}-group-${group.replace(/\s/g, '')}`} className="mb-2 last:mb-0">
                <p id={`${baseId}-group-${group.replace(/\s/g, '')}`} className="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{group}</p>
                {groupItems.map((item) => {
                  const isActive = item === activeItem;
                  return (
                    <div
                      key={item.id}
                      id={optionId(item)}
                      role="option"
                      aria-selected={isActive}
                      onMouseMove={() => { const index = items.indexOf(item); if (index !== activeIndex) setActiveIndex(index); }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => choose(item)}
                      className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm', isActive ? 'bg-accent/10 text-foreground' : 'text-foreground', item.danger && 'text-danger')}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{item.label}</span>
                        {item.hint && <span className="block truncate text-xs text-muted-foreground">{item.hint}</span>}
                      </span>
                      {isActive && <CornerDownLeft aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {!items.length && !searching && <p className="px-3 py-8 text-center text-sm text-muted-foreground">No matches{term ? ` for “${term}”` : ''}.</p>}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2 text-xs text-muted-foreground" aria-live="polite">
          <span>
            {searching ? 'Searching…'
              : searchError ? `Live search unavailable: ${searchError}`
              : term.length > 0 && term.length < SEARCH_MIN_CHARS ? `Type ${SEARCH_MIN_CHARS} or more characters to search records`
              : `${items.length} result${items.length === 1 ? '' : 's'}`}
          </span>
          <span className="hidden sm:inline">↑↓ to move, Enter to open</span>
        </div>
      </div>
    </div>
  );
}
