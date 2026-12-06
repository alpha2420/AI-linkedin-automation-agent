import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/cn';
import { EmptyState } from './EmptyState';
import { Spinner } from './Spinner';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  className?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Returns the strings to match a row against the search query. */
  searchFields?: (row: T) => (string | null | undefined)[];
  /** Extra filter controls (e.g. a status <select>) rendered next to the search box. */
  toolbar?: ReactNode;
  loading?: boolean;
  emptyState?: ReactNode;
  maxHeight?: string;
  onRowClick?: (row: T) => void;
  className?: string;
}

/** Single searchable/scrollable table implementation — replaces the two near-identical
 * hand-rolled tables previously duplicated between the campaign wizard's lead preview and
 * the campaign dashboard's prospects list. */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  searchable,
  searchPlaceholder = 'Search...',
  searchFields,
  toolbar,
  loading,
  emptyState,
  maxHeight = 'max-h-[480px]',
  onRowClick,
  className,
}: DataTableProps<T>) {
  const [query, setQuery] = useState('');

  const filteredRows = useMemo(() => {
    if (!searchable || !query.trim() || !searchFields) return rows;
    const q = query.trim().toLowerCase();
    return rows.filter((row) => searchFields(row).some((field) => (field || '').toLowerCase().includes(q)));
  }, [rows, query, searchable, searchFields]);

  return (
    <div className={cn('flex flex-col', className)}>
      {(searchable || toolbar) && (
        <div className="flex items-center gap-2 mb-3">
          {searchable && (
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full h-9 pl-8 pr-3 text-sm rounded-lg border border-border bg-card focus:outline-none focus:ring-4 focus:ring-primary/10 focus:border-primary/60"
              />
            </div>
          )}
          {toolbar}
        </div>
      )}

      <div className={cn('overflow-auto rounded-xl border border-border bg-card', maxHeight)}>
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner />
          </div>
        ) : filteredRows.length === 0 ? (
          emptyState || <EmptyState title="No results" description="Nothing to show here yet." />
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted/80 backdrop-blur z-10">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className={cn(
                      'text-left px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground border-b border-border',
                      col.className
                    )}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => (
                <tr
                  key={rowKey(row)}
                  onClick={() => onRowClick?.(row)}
                  className={cn(
                    'border-b border-border last:border-0',
                    onRowClick ? 'cursor-pointer hover:bg-primary/5' : 'hover:bg-muted/40'
                  )}
                >
                  {columns.map((col) => (
                    <td key={col.key} className={cn('px-3 py-2.5 align-middle', col.className)}>
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
