import { useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Upload, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { focusRing, inputClass } from './format';
import { IMPORT_FIELDS, gridToRows, mapRows, previewImport, suggestMapping, type Mapping, type SourceRow } from './leadMapping';
import { FieldLabel, Panel, SectionHeader, StatCard } from './ui';

/** Spreadsheet import with explicit column mapping. Kept mounted while the admin switches
 *  sections so an in-progress mapping is never lost. */
export function LeadImportCard({ onImported, fileInputId }: { onImported: () => Promise<void>; fileInputId: string }) {
  const { accountsData, activeAccounts } = useAdmin();
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<SourceRow[]>([]);
  const [mapping, setMapping] = useState<Mapping>({});
  const [ownerId, setOwnerId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const { run, isBusy } = useInFlight();

  const effectiveOwner = ownerId || accountsData.users[0]?.id || '';
  const ownerAccounts = useMemo(() => activeAccounts.filter((account) => !effectiveOwner || account.owner.id === effectiveOwner), [activeAccounts, effectiveOwner]);
  const mapped = useMemo(() => mapRows(rows, mapping), [rows, mapping]);
  const preview = useMemo(() => previewImport(mapped), [mapped]);

  const reset = () => { setHeaders([]); setRows([]); setMapping({}); setFileName(''); if (inputRef.current) inputRef.current.value = ''; };

  const readFile = async (file?: File) => {
    if (!file) return;
    setError('');
    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const grid = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: '' });
      const parsed = gridToRows(grid);
      if (!parsed.headers.length || !parsed.rows.length) throw new Error('The file needs a header row and at least one data row.');
      setFileName(file.name); setHeaders(parsed.headers); setRows(parsed.rows); setMapping(suggestMapping(parsed.headers));
      showToast(`${parsed.rows.length.toLocaleString()} rows loaded. Review their mapping before import.`, 'success');
    } catch (cause: any) { setError(cause.message || 'Could not read this file.'); }
  };

  const importLeads = () => run('import', async () => {
    if (!effectiveOwner) { setError('Choose the platform owner for this import.'); return; }
    setError('');
    try {
      const result = await apiRequest<{ importedCount: number; duplicateCount: number }>('/api/admin/imports', {
        method: 'POST', body: { fileName, ownerUserId: effectiveOwner, accountId: accountId || undefined, leads: mapped }
      });
      showToast(`${result.importedCount} leads imported. ${result.duplicateCount} duplicates were skipped.`, 'success');
      reset();
      await onImported();
    } catch (cause: any) { setError(cause.message || 'Could not import the mapped leads.'); }
  });

  return (
    <Panel id="admin-lead-import">
      <SectionHeader
        icon={<Upload className="h-5 w-5" />}
        title="Import lead data"
        description="CSV, XLSX, and XLS files. You decide exactly how each header maps before importing."
        actions={<>
          {rows.length > 0 && <Button size="sm" variant="ghost" onClick={reset}><X className="h-3.5 w-3.5" /> Discard file</Button>}
          <label htmlFor={fileInputId} className={cn('inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-primary hover:bg-primary/90 px-4 text-sm font-semibold text-white focus-within:ring-2 focus-within:ring-accent/60', focusRing)}>
            <FileSpreadsheet className="h-4 w-4" /> {rows.length ? 'Choose another file' : 'Choose file'}
            <input ref={inputRef} id={fileInputId} className="sr-only" type="file" accept=".csv,.xlsx,.xls" onChange={(event) => void readFile(event.target.files?.[0])} />
          </label>
        </>}
      />
      {error && !rows.length && <p role="alert" className="mt-4 rounded-lg bg-danger/10 p-3 text-sm text-danger">{error}</p>}

      {rows.length > 0 && (
        <div className="mt-6 space-y-5 border-t border-border pt-5">
          <div className="grid gap-3 md:grid-cols-2">
            <FieldLabel label="Platform owner">
              <select className={inputClass} value={effectiveOwner} onChange={(event) => { setOwnerId(event.target.value); setAccountId(''); }}>
                <option value="">Choose owner</option>
                {accountsData.users.map((user) => <option key={user.id} value={user.id}>{user.name} — {user.email}</option>)}
              </select>
            </FieldLabel>
            <FieldLabel label="Optional account assignment">
              <select className={inputClass} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                <option value="">Keep unassigned</option>
                {ownerAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} — {account.username}</option>)}
              </select>
            </FieldLabel>
          </div>
          <div>
            <h3 className="font-bold text-foreground">Column mapping — {fileName}</h3>
            <p className="mt-1 text-xs text-muted-foreground">All unmapped source data remains attached to the lead. URL and email duplicates are rejected again by the server.</p>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {IMPORT_FIELDS.map((field) => (
              <FieldLabel key={field.key} label={field.label}>
                <select className={inputClass} value={mapping[field.key] || ''} onChange={(event) => setMapping({ ...mapping, [field.key]: event.target.value || undefined })}>
                  <option value="">Do not import</option>
                  {headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </FieldLabel>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Rows in file" value={rows.length} detail="Detected data rows" />
            <StatCard label="Ready to import" value={preview.ready} detail="After file-level cleanup" />
            <StatCard label="Need LinkedIn" value={preview.needsLinkedin} detail="Kept for enrichment" />
            <StatCard label="Duplicate / blank" value={preview.duplicate + preview.blank} detail="Not imported" />
          </div>
          {error && <p role="alert" className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{error}</p>}
          <Button onClick={() => void importLeads()} loading={isBusy('import')} disabled={!effectiveOwner}><Upload className="h-4 w-4" /> Import mapped leads</Button>
        </div>
      )}
    </Panel>
  );
}
