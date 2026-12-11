import { showToast } from '../toast';
import { apiRequest } from '../lib/apiClient';
import { browserTimeZone, timeZoneOptions } from '../lib/timezone';
import { parseCsv } from '../lib/csv';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Upload,
  AlertCircle,
  Trash2,
  Search,
  ArrowRight,
  ArrowLeft,
  Download,
  Sparkles,
  ShieldAlert,
  Check,
  ChevronRight,
  Info,
  Rocket,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { FIELDS, NOTE_LIMIT, assignField, customFieldsFor, extraColumns, fillTemplate, finishDate, headerFor, limitSafety, validHours } from './campaigns/wizardModel';
import { Toggle } from '../components/ui/Toggle';
import { Spinner } from '../components/ui/Spinner';

const PREVIEW_PAGE_SIZE = 100;

interface CampaignWizardProps {
  token: string;
  onCampaignLaunched: (campaignId: string) => void;
  onCancel: () => void;
}

interface Lead {
  id: string;
  linkedinUrl: string;
  firstName: string;
  lastName: string;
  company: string;
  jobTitle: string;
  email: string;
  location: string;
  [key: string]: string; // for custom fields
}

interface ValidationReport {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateCount: number;
  emptyRowsCount: number;
}

export default function CampaignWizard({ token, onCampaignLaunched, onCancel }: CampaignWizardProps) {
  const [currentStep, setCurrentStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Leads state parsed from CSV
  const [rawLeads, setRawLeads] = useState<Lead[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);

  // Validation State
  const [validationReport, setValidationReport] = useState<ValidationReport>({
    totalRows: 0,
    validRows: 0,
    invalidRows: 0,
    duplicateCount: 0,
    emptyRowsCount: 0
  });

  // Column Mapping
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});

  // Leads table controls
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'valid' | 'invalid'>('all');
  // The preview table renders one page at a time — rendering every row of a multi-thousand-lead
  // CSV (each with several inline-edit cells) made the wizard unusably slow.
  const [previewPage, setPreviewPage] = useState(0);
  const filteredPreviewLeads = useMemo(() => {
    const term = searchTerm.toLowerCase();
    return leads.filter(lead => {
      const matchSearch =
        (lead.firstName || '').toLowerCase().includes(term) ||
        (lead.company || '').toLowerCase().includes(term) ||
        (lead.jobTitle || '').toLowerCase().includes(term);
      const matchFilter =
        filterStatus === 'all' ||
        (filterStatus === 'valid' && lead.isValid) ||
        (filterStatus === 'invalid' && !lead.isValid);
      return matchSearch && matchFilter;
    });
  }, [leads, searchTerm, filterStatus]);
  const previewPageCount = Math.max(1, Math.ceil(filteredPreviewLeads.length / PREVIEW_PAGE_SIZE));
  const currentPreviewPage = Math.min(previewPage, previewPageCount - 1);
  const pagedPreviewLeads = filteredPreviewLeads.slice(
    currentPreviewPage * PREVIEW_PAGE_SIZE,
    (currentPreviewPage + 1) * PREVIEW_PAGE_SIZE
  );
  const [editingLeadId, setEditingLeadId] = useState<string | null>(null);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [selectedLeadIds, setSelectedLeadIds] = useState<Record<string, boolean>>({});

  // Campaign Settings Configuration
  const [campaignName, setCampaignName] = useState('');
  const [dailyLimit, setDailyLimit] = useState(15);
  const [workingDays, setWorkingDays] = useState(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [workingHoursStart, setWorkingHoursStart] = useState('09:00');
  const [workingHoursEnd, setWorkingHoursEnd] = useState('17:00');
  const [randomDelay, setRandomDelay] = useState(60);
  const [timezone, setTimezone] = useState(browserTimeZone);
  const [maxPending, setMaxPending] = useState(100);

  // Message / AI settings
  const [messageOption, setMessageOption] = useState<'NONE' | 'CUSTOM' | 'AI'>('AI');
  const [messageTemplate, setMessageTemplate] = useState('Hi {{firstName}}, I saw your profile and noticed your background as a {{jobTitle}} at {{company}}. Would love to connect and share insights!');
  const [aiPreview, setAiPreview] = useState('');
  const [aiLoading, setAiLoading] = useState(false);

  // Follow-up message settings (sent after a real, verified acceptance)
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUpDelayDays, setFollowUpDelayDays] = useState(3);
  const [followUpOption, setFollowUpOption] = useState<'NONE' | 'CUSTOM' | 'AI'>('AI');
  const [followUpTemplate, setFollowUpTemplate] = useState('Hi {{firstName}}, thanks for connecting! Looking forward to staying in touch.');

  // Warm-up: visit the profile and like their latest post a day before the invite
  const [warmUpEnabled, setWarmUpEnabled] = useState(false);
  const [warmUpWaitHours, setWarmUpWaitHours] = useState(24);

  // Launch state
  const [launchStatus, setLaunchStatus] = useState<'IDLE' | 'PROCESSING_CSV' | 'CREATING_CAMPAIGN' | 'SCHEDULING' | 'LAUNCHED'>('IDLE');
  const [launchedCampaignId, setLaunchedCampaignId] = useState('');

  // Auto-detect mappings when headers are updated
  useEffect(() => {
    if (csvHeaders.length > 0) {
      const initialMap: Record<string, string> = {};
      const lowerHeaders = csvHeaders.map(h => h.toLowerCase().trim());

      const mappingRules: Record<string, string[]> = {
        linkedinUrl: ['linkedin profile url', 'linkedin url', 'profile url', 'linkedin_url', 'profile_url', 'url', 'linkedin'],
        firstName: ['first name', 'firstname', 'fname', 'first_name', 'name'],
        lastName: ['last name', 'lastname', 'lname', 'last_name', 'surname', 'family name'],
        company: ['company', 'company name', 'company_name', 'firm', 'organization', 'organisation', 'org', 'employer'],
        jobTitle: ['job title', 'jobtitle', 'designation', 'role', 'title', 'position', 'headline'],
        email: ['email', 'email address', 'email_address', 'mail'],
        location: ['location', 'city', 'country', 'region', 'address']
      };

      Object.entries(mappingRules).forEach(([platformField, keywords]) => {
        // header.includes(kw) only, not the reverse: a short generic header
        // like "Name" used to also match longer keyword phrases such as
        // "company name" or "last name" (kw.includes(header)), and since the
        // `company`/`lastName` rules run after `firstName`'s in this loop,
        // one of them would silently win and mis-tag the whole column —
        // e.g. a bare "Name" column ending up mapped to `company`. Every
        // legitimate abbreviated header (fname, lname, mail, title, url) is
        // already its own exact keyword entry below, so this direction alone
        // still matches all of those correctly.
        const foundIndex = lowerHeaders.findIndex(header =>
          keywords.some(kw => header.includes(kw))
        );
        // No `else` here: a field that doesn't auto-match should simply stay
        // unmapped (handled by the "default to CUSTOM" pass below), not force
        // the first CSV column back to unmapped — that used to silently wipe
        // out an already-correct earlier match (e.g. linkedinUrl or firstName)
        // any time a later field like `location` failed to find a column,
        // leaving every prospect's name/company blank.
        if (foundIndex !== -1) {
          initialMap[csvHeaders[foundIndex]] = platformField;
        }
      });

      // Fallback for CSVs whose URL column header doesn't match any keyword above (e.g. a
      // bare "Link", "Profile", or auto-generated "Column 3"): sniff the actual cell values
      // instead. Whichever column contains the most linkedin.com links across the sample
      // is almost certainly the profile-URL column, regardless of what its header is called —
      // this is what lets literally any CSV get mapped, not just ones with a recognizable
      // header name.
      const alreadyMappedUrl = Object.values(initialMap).includes('linkedinUrl');
      if (!alreadyMappedUrl && rawLeads.length > 0) {
        const sample = rawLeads.slice(0, 25);
        let bestHeader: string | null = null;
        let bestCount = 0;
        csvHeaders.forEach(header => {
          const count = sample.reduce((acc, row) => acc + (/linkedin\.com\//i.test(row[header] || '') ? 1 : 0), 0);
          if (count > bestCount) {
            bestCount = count;
            bestHeader = header;
          }
        });
        if (bestHeader) {
          initialMap[bestHeader] = 'linkedinUrl';
        }
      }

      // Default the rest of the CSV headers to either custom or empty
      csvHeaders.forEach(header => {
        if (!initialMap[header]) {
          initialMap[header] = 'CUSTOM';
        }
      });

      setColumnMapping(initialMap);
    }
  }, [csvHeaders]);

  // Run validation on leads based on mapping. Must still clear stale results when rawLeads
  // goes back to empty (e.g. "Skip Invalid Rows" filtering out literally everything) —
  // otherwise the old totals/leads linger on screen and the action looks like it did nothing.
  useEffect(() => {
    if (rawLeads.length > 0) {
      validateLeads();
    } else {
      setLeads([]);
      setValidationReport({ totalRows: 0, validRows: 0, invalidRows: 0, duplicateCount: 0, emptyRowsCount: 0 });
      setSelectedLeadIds({});
    }
  }, [rawLeads, columnMapping]);

  // Generate AI preview when template or options change
  useEffect(() => {
    if (leads.length > 0 && currentStep === 4 && messageOption === 'AI') {
      triggerAiPersonalizationPreview();
    }
  }, [currentStep, messageOption]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processCsvFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      processCsvFile(e.target.files[0]);
    }
  };

  const downloadSampleCSV = () => {
    const csvContent =
      "LinkedIn Profile URL,First Name,Last Name,Company,Job Title,Email,Location\n" +
      "https://www.linkedin.com/in/satya-nadella-194729,Satya,Nadella,Microsoft,CEO,satya@microsoft.com,Redmond\n" +
      "https://www.linkedin.com/in/william-gates-8482b8,Bill,Gates,Microsoft,Founder,bill@microsoft.com,Seattle\n" +
      "https://www.linkedin.com/in/jeff-bezos-927492,Jeff,Bezos,Amazon,Founder,jeff@amazon.com,Seattle\n" +
      "https://www.linkedin.com/in/elon-musk-947204,Elon,Musk,Tesla,CEO,elon@tesla.com,Austin\n" +
      "invalid-url,Jane,Doe,Airtel,,jane@airtel.com,Delhi\n" +
      ",John,Smith,Google,Recruiter,john@google.com,London\n" +
      "https://www.linkedin.com/in/satya-nadella-194729,Satya,Nadella,Microsoft,CEO,satya@microsoft.com,Redmond\n"; // duplicate url

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "linkedin_outreach_sample.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const processCsvFile = (uploadedFile: File) => {
    if (uploadedFile.size > 5 * 1024 * 1024) {
      showToast("Maximum file size is 5MB. Please upload a smaller file.", 'error');
      return;
    }
    setFile(uploadedFile);
    setCampaignName(prev => prev || uploadedFile.name.replace(/\.csv$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 80));

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      if (!text) return;

      // RFC 4180 parsing over the whole file — quoted fields may contain commas, escaped quotes
      // and line breaks (e.g. multi-line job titles/notes), which a per-line split mangled.
      const rows = parseCsv(text);
      if (rows.length === 0) return;

      // Extract Headers
      const headers = rows[0].map(h => h.trim());
      setCsvHeaders(headers);

      // Extract rows
      const parsedLeads: Lead[] = [];
      for (let i = 1; i < rows.length; i++) {
        const rowValues = rows[i].map(val => val.trim());
        if (rowValues.every(val => !val)) continue; // Skip empty rows

        const leadData: any = { id: `row_${i}_${Date.now()}` };
        headers.forEach((header, index) => {
          leadData[header] = rowValues[index] || '';
        });

        // Add defaults
        leadData.linkedinUrl = leadData.linkedinUrl || '';
        leadData.firstName = leadData.firstName || '';
        leadData.lastName = leadData.lastName || '';
        leadData.company = leadData.company || '';
        leadData.jobTitle = leadData.jobTitle || '';
        leadData.email = leadData.email || '';
        leadData.location = leadData.location || '';

        parsedLeads.push(leadData as Lead);
      }

      setRawLeads(parsedLeads);
      // Automatically advance to Step 2
      setCurrentStep(2);
    };
    reader.readAsText(uploadedFile);
  };

  // Run full validation based on mapped fields
  const validateLeads = () => {
    // 1. Get header that is mapped to linkedinUrl
    const urlHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'linkedinUrl')?.[0];
    const fnameHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'firstName')?.[0];
    const lnameHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'lastName')?.[0];
    const compHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'company')?.[0];
    const jobHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'jobTitle')?.[0];
    const emailHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'email')?.[0];
    const locHeader = Object.entries(columnMapping).find(([_, platformField]) => platformField === 'location')?.[0];

    const validatedList = rawLeads.map((rawLead) => {
      const url = (urlHeader ? rawLead[urlHeader] : '').trim();
      const firstName = (fnameHeader ? rawLead[fnameHeader] : '').trim();
      const lastName = (lnameHeader ? rawLead[lnameHeader] : '').trim();
      const company = (compHeader ? rawLead[compHeader] : '').trim();
      const jobTitle = (jobHeader ? rawLead[jobHeader] : '').trim();
      const email = (emailHeader ? rawLead[emailHeader] : '').trim();
      const location = (locHeader ? rawLead[locHeader] : '').trim();

      // Check if URL is valid. Must match the backend's own check (isValidLinkedinUrl in
      // routes/campaigns.ts) — only personal profile URLs (linkedin.com/in/...) can receive
      // a connection invite, so company/school/sales-nav links have to be rejected here too,
      // not just server-side, or the wizard auto-selects rows the backend will drop anyway.
      const hasUrl = !!url;
      const isValidUrl = /linkedin\.com\/in\//i.test(url);

      return {
        ...rawLead,
        linkedinUrl: url,
        firstName,
        lastName,
        company,
        jobTitle,
        email,
        location,
        // Extra columns travel as customFields so {{Industry}}-style blanks resolve when sending
        // (the server only reads customFields; without it those prospects were skipped).
        customFields: customFieldsFor(rawLead, columnMapping),
        isValid: hasUrl && isValidUrl,
        validationErrors: {
          missingUrl: !hasUrl,
          invalidUrl: hasUrl && !isValidUrl
        }
      } as any;
    });

    // Detect duplicates
    const urlCounts: Record<string, number> = {};
    validatedList.forEach((lead: any) => {
      if (lead.linkedinUrl) {
        urlCounts[lead.linkedinUrl] = (urlCounts[lead.linkedinUrl] || 0) + 1;
      }
    });

    const finalLeads = validatedList.map((lead: any) => {
      const isDuplicate = lead.linkedinUrl ? urlCounts[lead.linkedinUrl] > 1 : false;
      return {
        ...lead,
        isDuplicate,
        isValid: lead.isValid && !isDuplicate
      };
    });

    setLeads(finalLeads);

    // Calculate validation counts
    const total = finalLeads.length;
    const valid = finalLeads.filter((l: any) => l.isValid).length;
    const duplicates = finalLeads.filter((l: any) => l.isDuplicate).length;
    const invalid = finalLeads.filter((l: any) => !l.isValid && !l.isDuplicate).length;

    setValidationReport({
      totalRows: total,
      validRows: valid,
      invalidRows: invalid,
      duplicateCount: duplicates,
      emptyRowsCount: 0
    });

    // Auto-select all valid rows
    const initialSelect: Record<string, boolean> = {};
    finalLeads.forEach((l: any) => {
      if (l.isValid) {
        initialSelect[l.id] = true;
      }
    });
    setSelectedLeadIds(initialSelect);
  };

  const removeDuplicates = () => {
    // Keep first occurrence of each URL
    const seenUrls = new Set<string>();
    const uniqueLeads = leads.filter((lead: any) => {
      if (!lead.linkedinUrl) return true;
      if (seenUrls.has(lead.linkedinUrl)) {
        return false;
      }
      seenUrls.add(lead.linkedinUrl);
      return true;
    });
    setRawLeads(uniqueLeads);
  };

  const skipInvalidRows = () => {
    const validOnly = leads.filter((lead: any) => lead.isValid);
    setRawLeads(validOnly);
  };

  const downloadErrorReport = () => {
    const errorRows = leads.filter((lead: any) => !lead.isValid);
    if (errorRows.length === 0) {
      showToast("No errors detected!", 'info');
      return;
    }

    let csvContent = "Row ID,LinkedIn URL,First Name,Company,Error Reason\n";
    errorRows.forEach((lead: any) => {
      let reason = "";
      if (lead.validationErrors.missingUrl) reason += "Missing LinkedIn Profile URL; ";
      if (lead.validationErrors.invalidUrl) reason += "Invalid LinkedIn URL structure; ";
      if (lead.isDuplicate) reason += "Duplicate LinkedIn URL; ";
      csvContent += `"${lead.id}","${lead.linkedinUrl}","${lead.firstName}","${lead.company}","${reason}"\n`;
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "csv_validation_errors.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Preview lead inline editing
  const handleStartEdit = (leadId: string, field: string, value: string) => {
    setEditingLeadId(leadId);
    setEditingField(field);
    setEditingValue(value);
  };

  const handleSaveEdit = (leadId: string) => {
    if (!editingField) return;
    const updated = leads.map(l => {
      if (l.id === leadId) {
        return {
          ...l,
          [editingField]: editingValue
        };
      }
      return l;
    });
    setLeads(updated);

    // Also update rawLeads to keep validations updated
    const updatedRaw = rawLeads.map(l => {
      if (l.id === leadId) {
        return {
          ...l,
          [editingField]: editingValue
        };
      }
      return l;
    });
    setRawLeads(updatedRaw);

    setEditingLeadId(null);
    setEditingField(null);
  };

  const handleSelectAll = (checked: boolean) => {
    const updated: Record<string, boolean> = {};
    if (checked) {
      // Only rows that can actually be invited; the backend drops the rest anyway.
      leads.forEach((l: any) => {
        if (l.isValid) updated[l.id] = true;
      });
    }
    setSelectedLeadIds(updated);
  };

  const handleSelectRow = (leadId: string, checked: boolean) => {
    setSelectedLeadIds(prev => ({
      ...prev,
      [leadId]: checked
    }));
  };

  const handleRemoveLeadRow = (leadId: string) => {
    const updatedRaw = rawLeads.filter(l => l.id !== leadId);
    setRawLeads(updatedRaw);
  };

  const triggerAiPersonalizationPreview = async () => {
    const sampleLead = leads.find(l => l.isValid) || leads[0];
    if (!sampleLead) return;

    setAiLoading(true);
    try {
      const data = await apiRequest<{ message: string }>('/api/linkedin/campaigns/personalize-preview', {
        method: 'POST',
        body: {
          firstName: sampleLead.firstName,
          lastName: sampleLead.lastName,
          company: sampleLead.company,
          jobTitle: sampleLead.jobTitle,
          location: sampleLead.location,
          template: messageTemplate
        }
      });
      setAiPreview(data.message);
    } catch (e) {
      console.error(e);
      setAiPreview(`Hi ${sampleLead.firstName || 'there'}, noticed your background at ${sampleLead.company || 'your company'}. Let's connect!`);
    } finally {
      setAiLoading(false);
    }
  };

  const handleLaunchCampaign = async () => {
    setLaunchStatus('PROCESSING_CSV');

    // Select only leads that are checked/selected
    const campaignLeads = leads.filter(l => selectedLeadIds[l.id]);

    // These are purely cosmetic progress steps, not tied to real request state — they must be
    // cancelled on failure, or a stale timer fires after the catch block has already reset
    // launchStatus to IDLE and shown the error, resurrecting a "still working" spinner next to
    // the error toast.
    const progressTimer1 = setTimeout(() => {
      setLaunchStatus('CREATING_CAMPAIGN');
    }, 1500);

    const progressTimer2 = setTimeout(() => {
      setLaunchStatus('SCHEDULING');
    }, 3000);

    try {
      const payload = {
        name: campaignName,
        dailyLimit,
        workingDays: workingDays.join(','),
        workingHours: `${workingHoursStart}-${workingHoursEnd}`,
        randomDelay,
        timezone,
        maxPending,
        messageOption,
        messageTemplate: messageOption === 'AI' ? 'AI_PERSONALIZED' : (messageOption === 'CUSTOM' ? messageTemplate : null),
        followUpEnabled,
        followUpDelayDays,
        followUpOption: followUpEnabled ? followUpOption : 'NONE',
        followUpTemplate: followUpEnabled && followUpOption === 'CUSTOM' ? followUpTemplate : null,
        warmUpEnabled,
        warmUpWaitHours,
        prospects: campaignLeads
      };

      const campaignData = await apiRequest<{ id: string }>('/api/linkedin/campaigns', {
        method: 'POST',
        body: payload
      });

      setTimeout(() => {
        setLaunchStatus('LAUNCHED');
        setLaunchedCampaignId(campaignData.id);

        // Start campaign running immediately. The campaign record already exists at this
        // point (created above), so a failure here must not fail silently — otherwise the UI
        // shows "Launched" while the campaign actually sits stuck in PAUSED with no visible
        // indication anything is wrong.
        apiRequest(`/api/linkedin/campaigns/${campaignData.id}/status`, {
          method: 'PATCH',
          body: { status: 'RUNNING' }
        }).catch(err => {
          console.error("Auto-start campaign failed:", err);
          showToast("Campaign created, but couldn't be started automatically. Start it manually from the Campaigns list.", 'error');
        });

      }, 4500);

    } catch (e: any) {
      clearTimeout(progressTimer1);
      clearTimeout(progressTimer2);
      console.error(e);
      showToast(e?.message || "Error launching campaign. Check backend logs.", 'error');
      setLaunchStatus('IDLE');
    }
  };

  // Helper values
  const totalImported = leads.length;
  const totalSelected = leads.filter(l => selectedLeadIds[l.id]).length;
  const finish = finishDate(totalSelected, dailyLimit, workingDays);
  const estimatedDays = finish?.workDays ?? 0;
  const estimatedCompletionDate = () => finish ? finish.date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const safety = limitSafety(dailyLimit);
  const hoursOk = validHours(workingHoursStart, workingHoursEnd);
  const urlHeader = headerFor(columnMapping, 'linkedinUrl');
  const extras = extraColumns(columnMapping);
  const sampleLead = leads.find(l => l.isValid) || leads[0];
  const sampleNote = messageOption === 'CUSTOM'
    ? fillTemplate(messageTemplate, sampleLead || { firstName: 'Sarah', lastName: 'Jenkins', company: 'Cloudtech', jobTitle: 'VP of Engineering', location: 'Austin' } as any)
    : aiPreview;

  const STEP_INFO = [
    { label: 'Upload', title: 'Upload your list', desc: 'A CSV file with one LinkedIn profile link per row.' },
    { label: 'Check list', title: 'Check your list', desc: 'Match the columns, fix problems, and choose who to invite.' },
    { label: 'Schedule', title: 'When to send', desc: 'A few invites each working day keeps your account safe.' },
    { label: 'Message', title: 'The invite note', desc: 'What each person reads with your connection request.' },
    { label: 'Launch', title: 'Review and launch', desc: 'Check everything once, then start the campaign.' },
  ];
  const LAST = STEP_INFO.length;
  const canContinue =
    currentStep === 1 ? !!file
      : currentStep === 2 ? totalSelected > 0
        : currentStep === 3 ? campaignName.trim().length > 0 && workingDays.length > 0 && hoursOk
          : currentStep === 4 ? !(messageOption === 'CUSTOM' && (!messageTemplate.trim() || messageTemplate.length > NOTE_LIMIT))
            : true;
  const blockReason =
    currentStep === 2 && totalSelected === 0 ? 'Select at least one person with a valid profile link.'
      : currentStep === 3 && !campaignName.trim() ? 'Give the campaign a name.'
        : currentStep === 3 && workingDays.length === 0 ? 'Pick at least one working day.'
          : currentStep === 3 && !hoursOk ? 'End time must be at least an hour after the start time.'
            : currentStep === 4 && messageOption === 'CUSTOM' && messageTemplate.length > NOTE_LIMIT ? `LinkedIn notes are limited to ${NOTE_LIMIT} characters.`
              : '';

  const field = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
  const label = 'text-xs font-semibold text-muted-foreground';

  const editCell = (lead: any, key: string, placeholder = '—', mono = false) => (
    editingLeadId === lead.id && editingField === key ? (
      <input
        type="text"
        value={editingValue}
        onChange={e => setEditingValue(e.target.value)}
        onBlur={() => handleSaveEdit(lead.id)}
        onKeyDown={e => { if (e.key === 'Enter') handleSaveEdit(lead.id); if (e.key === 'Escape') { setEditingLeadId(null); setEditingField(null); } }}
        className="w-full rounded-md border border-primary bg-card px-2 py-1 text-xs outline-none ring-4 ring-primary/10"
        autoFocus
      />
    ) : (
      <button type="button" title="Click to edit" onClick={() => handleStartEdit(lead.id, key, lead[key] || '')}
        className={`max-w-full truncate rounded px-1 py-0.5 text-left transition hover:bg-highlight-soft ${mono ? 'font-mono text-[11px] text-primary' : ''} ${lead[key] ? '' : 'text-muted-foreground'}`}>
        {lead[key] || placeholder}
      </button>
    )
  );

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">

      {/* Header: step title + progress */}
      {launchStatus === 'IDLE' && (
        <div className="border-b border-border bg-gradient-to-r from-highlight-soft/80 via-card to-card px-6 pt-5 pb-5 sm:px-8">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-highlight-foreground">New campaign · Step {currentStep} of {LAST}</p>
              <h2 className="mt-0.5 text-xl font-bold text-foreground">{STEP_INFO[currentStep - 1].title}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">{STEP_INFO[currentStep - 1].desc}</p>
            </div>
            <button type="button" onClick={onCancel} className="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground">Cancel</button>
          </div>
          <ol className="grid grid-cols-5 gap-2">
            {STEP_INFO.map((s, idx) => {
              const step = idx + 1;
              const done = currentStep > step;
              const current = currentStep === step;
              const reachable = !!file && step < currentStep;
              return (
                <li key={s.label}>
                  <button type="button" disabled={!reachable} onClick={() => reachable && setCurrentStep(step)} className="group w-full text-left" aria-current={current ? 'step' : undefined}>
                    <span className={`block h-1.5 rounded-full transition ${done ? 'bg-highlight' : current ? 'bg-primary' : 'bg-border'}`} />
                    <span className={`mt-2 flex items-center gap-1.5 text-xs font-semibold ${current ? 'text-foreground' : done ? 'text-highlight-foreground' : 'text-muted-foreground'} ${reachable ? 'group-hover:text-primary' : ''}`}>
                      {done ? <Check className="h-3.5 w-3.5" /> : <span className="tabular-nums">{step}.</span>}
                      <span className="truncate">{s.label}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      <div className="px-6 py-6 sm:px-8">
        <AnimatePresence mode="wait">
          {launchStatus !== 'IDLE' ? (
            <motion.div key="launching" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
              className="flex flex-col items-center justify-center py-10 text-center">
              {launchStatus !== 'LAUNCHED' ? (
                <div className="space-y-8">
                  <div className="relative mx-auto flex h-20 w-20 items-center justify-center">
                    <div className="absolute inset-0 animate-spin rounded-full border-4 border-primary/10 border-t-primary" />
                    <Rocket className="h-8 w-8 text-primary" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-foreground">Setting up your campaign…</h3>
                    <p className="mt-1 text-sm text-muted-foreground">This takes a few seconds.</p>
                  </div>
                  <ol className="mx-auto w-72 space-y-3 text-left text-sm">
                    {[['PROCESSING_CSV', 'Saving your list'], ['CREATING_CAMPAIGN', 'Creating the campaign'], ['SCHEDULING', 'Scheduling the first invites']].map(([key, text], i) => {
                      const order = ['PROCESSING_CSV', 'CREATING_CAMPAIGN', 'SCHEDULING'];
                      const pos = order.indexOf(launchStatus);
                      const state = i < pos ? 'done' : i === pos ? 'now' : 'todo';
                      return (
                        <li key={key} className="flex items-center gap-3">
                          <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${state === 'done' ? 'bg-primary text-primary-foreground' : state === 'now' ? 'bg-highlight text-foreground animate-pulse' : 'bg-muted text-muted-foreground'}`}>
                            {state === 'done' ? <Check className="h-3.5 w-3.5" /> : i + 1}
                          </span>
                          <span className={state === 'todo' ? 'text-muted-foreground' : 'text-foreground'}>{text}</span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ) : (
                <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-lg">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30"><Check className="h-8 w-8" strokeWidth={3} /></div>
                  <h3 className="mt-5 text-2xl font-bold text-foreground">Your campaign is live</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Co-Pilot sends invites during your working hours and stops at your daily limit.</p>
                  <div className="mt-6 grid grid-cols-2 gap-3 text-left sm:grid-cols-4">
                    {[['Campaign', campaignName], ['People', totalSelected.toLocaleString()], ['Per day', `${dailyLimit}`], ['Done around', finish ? finish.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '—']].map(([k, v]) => (
                      <div key={k} className="rounded-xl bg-muted/60 p-3"><p className="text-[11px] text-muted-foreground">{k}</p><p className="truncate text-sm font-bold text-foreground">{v}</p></div>
                    ))}
                  </div>
                  <div className="mt-6 flex gap-3">
                    <Button size="lg" className="flex-1" onClick={() => onCampaignLaunched(launchedCampaignId)}>Open campaign <ArrowRight className="h-4 w-4" /></Button>
                    <Button size="lg" variant="secondary" className="flex-1" onClick={() => { setFile(null); setRawLeads([]); setLeads([]); setCsvHeaders([]); setCurrentStep(1); setLaunchStatus('IDLE'); }}>Start another</Button>
                  </div>
                </motion.div>
              )}
            </motion.div>
          ) : (
            <motion.div key={currentStep} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.18 }}>

              {/* STEP 1: UPLOAD */}
              {currentStep === 1 && (
                <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
                  <div
                    onDragEnter={handleDrag} onDragOver={handleDrag} onDragLeave={handleDrag} onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
                    className={`flex min-h-[300px] cursor-pointer flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed p-10 text-center transition ${dragActive ? 'border-primary bg-primary/5' : 'border-border bg-muted/30 hover:border-highlight hover:bg-highlight-soft/40'}`}>
                    <input type="file" ref={fileInputRef} className="hidden" accept=".csv,text/csv" onChange={handleFileChange} />
                    <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25"><Upload className="h-7 w-7" /></span>
                    <div>
                      <p className="text-base font-semibold text-foreground">{file ? file.name : 'Drop your CSV here, or click to choose'}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{file ? `${rawLeads.length.toLocaleString()} rows read · click to choose another file` : 'Up to 5 MB · .csv'}</p>
                    </div>
                    {file && <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">File loaded</span>}
                  </div>

                  <div className="space-y-4">
                    <div className="rounded-2xl border border-border p-5">
                      <p className="text-sm font-semibold text-foreground">What the file needs</p>
                      <ul className="mt-3 space-y-2 text-sm">
                        <li className="flex gap-2"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">!</span><span><b>LinkedIn profile link</b> for each person <span className="text-muted-foreground">(required)</span></span></li>
                        <li className="flex gap-2"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-bold text-muted-foreground">+</span><span className="text-muted-foreground">Name, company, job title, location: optional, but they make the notes personal</span></li>
                        <li className="flex gap-2"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-bold text-muted-foreground">+</span><span className="text-muted-foreground">Any other column can be used in your note, like {'{{industry}}'}</span></li>
                      </ul>
                    </div>
                    <div className="rounded-2xl border border-highlight/40 bg-highlight-soft/60 p-5">
                      <p className="text-sm font-semibold text-highlight-foreground">Not sure about the format?</p>
                      <p className="mt-1 text-sm text-foreground/80">Download the template, fill it in Excel or Google Sheets, and save as CSV.</p>
                      <Button variant="secondary" size="sm" className="mt-3" onClick={(e) => { e.stopPropagation(); downloadSampleCSV(); }}><Download className="h-3.5 w-3.5" /> Download template</Button>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: CHECK LIST (columns + problems + people) */}
              {currentStep === 2 && (
                <div className="space-y-6">
                  {/* Summary */}
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    {[
                      ['Rows in file', validationReport.totalRows, 'text-foreground', 'bg-muted/50'],
                      ['Ready to invite', validationReport.validRows, 'text-teal-700', 'bg-teal-50'],
                      ['Duplicates', validationReport.duplicateCount, 'text-amber-700', 'bg-amber-50'],
                      ['Missing or bad link', validationReport.invalidRows, 'text-rose-700', 'bg-rose-50'],
                    ].map(([k, v, tone, bg]) => (
                      <div key={k as string} className={`rounded-2xl p-4 ${bg}`}>
                        <p className="text-xs font-semibold text-muted-foreground">{k as string}</p>
                        <p className={`mt-1 text-2xl font-bold tabular-nums ${tone}`}>{(v as number).toLocaleString()}</p>
                      </div>
                    ))}
                  </div>

                  {(validationReport.duplicateCount > 0 || validationReport.invalidRows > 0) && (
                    <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:flex-row sm:items-center">
                      <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" />
                      <p className="flex-1 text-sm text-amber-900">Some rows can’t be invited. They’re left unticked, so you can launch as is, or clean them up now.</p>
                      <div className="flex flex-wrap gap-2">
                        {validationReport.duplicateCount > 0 && <Button size="sm" variant="secondary" onClick={removeDuplicates}>Remove duplicates</Button>}
                        {validationReport.invalidRows > 0 && <Button size="sm" variant="secondary" onClick={skipInvalidRows}>Remove bad rows</Button>}
                        {validationReport.invalidRows > 0 && <Button size="sm" variant="ghost" onClick={downloadErrorReport}><Download className="h-3.5 w-3.5" /> Problem list</Button>}
                      </div>
                    </div>
                  )}

                  <div className="grid gap-6 xl:grid-cols-[340px_1fr]">
                    {/* Columns */}
                    <div className="space-y-3 self-start rounded-2xl border border-border p-5">
                      <div>
                        <p className="text-sm font-semibold text-foreground">Match your columns</p>
                        <p className="text-xs text-muted-foreground">We guessed these from your file. Change any that look wrong.</p>
                      </div>
                      {FIELDS.map((f) => {
                        const current = headerFor(columnMapping, f.key);
                        const sample = current && sampleLead ? String((rawLeads.find(r => r.id === sampleLead.id) as any)?.[current] || '') : '';
                        return (
                          <div key={f.key} className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-foreground">{f.label}{f.required && <span className="text-rose-600"> *</span>}</span>
                              {current ? <Check className="h-3.5 w-3.5 text-primary" /> : f.required ? <AlertCircle className="h-3.5 w-3.5 text-rose-500" /> : null}
                            </div>
                            <select value={current} onChange={(e) => setColumnMapping(prev => assignField(prev, f.key, e.target.value))}
                              className={`h-9 w-full rounded-lg border bg-card px-2.5 text-sm outline-none focus:border-primary/60 ${f.required && !current ? 'border-rose-300' : 'border-border'}`}>
                              <option value="">— Not in my file —</option>
                              {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                            </select>
                            {sample && <p className="truncate text-[11px] text-muted-foreground">e.g. {sample}</p>}
                          </div>
                        );
                      })}
                      {extras.length > 0 && (
                        <div className="border-t border-border pt-3">
                          <p className="text-xs font-semibold text-foreground">Extra columns</p>
                          <p className="text-[11px] text-muted-foreground">Use them in a written note.</p>
                          <div className="mt-2 flex flex-wrap gap-1.5">{extras.map(h => <span key={h} className="rounded-md bg-highlight-soft px-2 py-0.5 font-mono text-[11px] text-highlight-foreground">{`{{${h}}}`}</span>)}</div>
                        </div>
                      )}
                    </div>

                    {/* People */}
                    <div className="min-w-0 space-y-3">
                      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                        <div>
                          <p className="text-sm font-semibold text-foreground">People <span className="ml-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">{totalSelected.toLocaleString()} selected</span></p>
                          <p className="text-xs text-muted-foreground">Untick anyone you don’t want to invite. Click a value to fix it.</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1 md:w-56">
                            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                            <input type="text" placeholder="Search people…" value={searchTerm} onChange={e => { setSearchTerm(e.target.value); setPreviewPage(0); }}
                              className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-3 text-sm outline-none focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
                          </div>
                          <div className="flex rounded-lg bg-muted p-0.5 text-xs">
                            {([['all', `All ${leads.length}`], ['valid', `Ready ${leads.filter(l => l.isValid).length}`], ['invalid', `Problems ${leads.filter(l => !l.isValid).length}`]] as const).map(([v, l]) => (
                              <button key={v} type="button" onClick={() => { setFilterStatus(v); setPreviewPage(0); }}
                                className={`rounded-md px-2.5 py-1.5 font-semibold transition ${filterStatus === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'}`}>{l}</button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {!urlHeader ? (
                        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center text-sm text-rose-800">Choose which column has the <b>LinkedIn profile link</b> on the left to see who can be invited.</div>
                      ) : (
                        <div className="max-h-[420px] overflow-auto rounded-2xl border border-border">
                          <table className="w-full text-left text-xs">
                            <thead className="sticky top-0 z-10 bg-muted/90 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
                              <tr>
                                <th className="w-10 px-3 py-2.5"><input type="checkbox" aria-label="Select all" checked={leads.length > 0 && leads.filter(l => l.isValid).every(l => selectedLeadIds[l.id])} onChange={(e) => handleSelectAll(e.target.checked)} className="accent-[hsl(var(--primary))]" /></th>
                                <th className="px-2 py-2.5">Name</th><th className="px-2 py-2.5">Company</th><th className="px-2 py-2.5">Job title</th>
                                <th className="px-2 py-2.5">Profile link</th><th className="px-2 py-2.5">Status</th><th className="w-10 px-2 py-2.5" />
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                              {pagedPreviewLeads.map((lead: any) => (
                                <tr key={lead.id} className={selectedLeadIds[lead.id] ? 'bg-primary/[0.03]' : 'hover:bg-muted/30'}>
                                  <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${lead.firstName || 'row'}`} checked={!!selectedLeadIds[lead.id]} disabled={!lead.isValid} onChange={(e) => handleSelectRow(lead.id, e.target.checked)} className="accent-[hsl(var(--primary))] disabled:opacity-30" /></td>
                                  <td className="max-w-[140px] px-2 py-2 font-medium text-foreground">{editCell(lead, 'firstName', 'Add name')}</td>
                                  <td className="max-w-[140px] px-2 py-2">{editCell(lead, 'company')}</td>
                                  <td className="max-w-[140px] px-2 py-2">{editCell(lead, 'jobTitle')}</td>
                                  <td className="max-w-[180px] px-2 py-2">{editCell(lead, 'linkedinUrl', 'Add link', true)}</td>
                                  <td className="px-2 py-2">
                                    {lead.isValid ? <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700">Ready</span>
                                      : lead.isDuplicate ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Duplicate</span>
                                        : <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700" title={lead.validationErrors?.missingUrl ? 'No profile link' : 'Not a linkedin.com/in/ profile link'}>{lead.validationErrors?.missingUrl ? 'No link' : 'Bad link'}</span>}
                                  </td>
                                  <td className="px-2 py-2 text-right">
                                    <button type="button" onClick={() => handleRemoveLeadRow(lead.id)} aria-label={`Remove ${lead.firstName || lead.linkedinUrl || 'row'}`} title="Remove from list"
                                      className="rounded-md p-1 text-muted-foreground transition hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                                  </td>
                                </tr>
                              ))}
                              {pagedPreviewLeads.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-muted-foreground">No one matches.</td></tr>}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {filteredPreviewLeads.length > PREVIEW_PAGE_SIZE && (
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>{currentPreviewPage * PREVIEW_PAGE_SIZE + 1}–{Math.min((currentPreviewPage + 1) * PREVIEW_PAGE_SIZE, filteredPreviewLeads.length)} of {filteredPreviewLeads.length.toLocaleString()}</span>
                          <div className="flex items-center gap-2">
                            <Button size="sm" variant="secondary" disabled={currentPreviewPage === 0} onClick={() => setPreviewPage(currentPreviewPage - 1)}>Previous</Button>
                            <span>Page {currentPreviewPage + 1} of {previewPageCount}</span>
                            <Button size="sm" variant="secondary" disabled={currentPreviewPage >= previewPageCount - 1} onClick={() => setPreviewPage(currentPreviewPage + 1)}>Next</Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 3: SCHEDULE */}
              {currentStep === 3 && (
                <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
                  <div className="space-y-6">
                    <label className="block space-y-1.5">
                      <span className={label}>Campaign name</span>
                      <input type="text" value={campaignName} onChange={e => setCampaignName(e.target.value)} className={`${field} text-base font-semibold`} placeholder="e.g. Ops leaders — India" maxLength={120} />
                    </label>

                    <div className="space-y-2 rounded-2xl border border-border p-5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-foreground">Invites per day</span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{dailyLimit}</span>
                      </div>
                      <input type="range" min={5} max={25} value={dailyLimit} onChange={e => setDailyLimit(Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" aria-label="Invites per day" />
                      <div className="flex justify-between text-[11px] text-muted-foreground"><span>5</span><span>15</span><span>25</span></div>
                      <p className={`rounded-lg px-3 py-2 text-xs font-medium ${safety === 'safe' ? 'bg-teal-50 text-teal-800' : safety === 'moderate' ? 'bg-amber-50 text-amber-800' : 'bg-rose-50 text-rose-800'}`}>
                        {safety === 'safe' ? 'Safe. Looks like normal activity to LinkedIn.' : safety === 'moderate' ? 'Fine for older, active accounts. New accounts should stay at 15 or less.' : 'High. LinkedIn may limit accounts that send this many every day.'}
                      </p>
                    </div>

                    <div className="space-y-2">
                      <span className={label}>Working days</span>
                      <div className="flex flex-wrap gap-2">
                        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => {
                          const active = workingDays.includes(day);
                          return (
                            <button type="button" key={day} onClick={() => setWorkingDays(prev => active ? prev.filter(d => d !== day) : [...prev, day])}
                              className={`h-10 w-14 rounded-xl text-sm font-semibold ring-1 transition ${active ? 'bg-primary text-primary-foreground ring-primary' : 'bg-card text-muted-foreground ring-border hover:ring-primary/40'}`}>{day}</button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-3">
                      <label className="block space-y-1.5"><span className={label}>From</span><input type="time" value={workingHoursStart} onChange={e => setWorkingHoursStart(e.target.value)} className={field} /></label>
                      <label className="block space-y-1.5"><span className={label}>Until</span><input type="time" value={workingHoursEnd} onChange={e => setWorkingHoursEnd(e.target.value)} className={`${field} ${hoursOk ? '' : 'border-rose-300'}`} /></label>
                      <label className="block space-y-1.5"><span className={label}>Time zone</span>
                        <select value={timezone} onChange={e => setTimezone(e.target.value)} className={field}>
                          {timeZoneOptions(timezone).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                        </select>
                      </label>
                    </div>

                    <details className="group rounded-2xl border border-border p-4">
                      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-foreground">Advanced safety settings <ChevronRight className="h-4 w-4 text-muted-foreground transition group-open:rotate-90" /></summary>
                      <div className="mt-4 grid gap-4 sm:grid-cols-2">
                        <label className="block space-y-1.5"><span className={label}>Wait between invites (seconds)</span>
                          <input type="number" min={45} max={900} value={randomDelay} onChange={e => setRandomDelay(Number(e.target.value))} className={field} />
                          <span className="block text-[11px] text-muted-foreground">A random pause up to this long, so sends don’t look automated.</span></label>
                        <label className="block space-y-1.5"><span className={label}>Most invites waiting for an answer</span>
                          <input type="number" min={10} max={500} value={maxPending} onChange={e => setMaxPending(Number(e.target.value))} className={field} />
                          <span className="block text-[11px] text-muted-foreground">Sending pauses when this many are still pending.</span></label>
                      </div>
                    </details>
                  </div>

                  <aside className="space-y-4 self-start lg:sticky lg:top-4">
                    <div className="rounded-2xl bg-gradient-to-br from-primary to-teal-700 p-5 text-primary-foreground shadow-lg shadow-primary/20">
                      <p className="text-xs font-semibold uppercase tracking-wide opacity-80">Estimate</p>
                      <p className="mt-2 text-3xl font-bold">{finish ? `${estimatedDays} working day${estimatedDays === 1 ? '' : 's'}` : '—'}</p>
                      <p className="mt-1 text-sm opacity-90">{finish ? `Last invite around ${estimatedCompletionDate()}` : 'Pick working days to see an estimate'}</p>
                      <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
                        <div className="rounded-xl bg-white/15 p-3"><p className="text-[11px] opacity-80">People</p><p className="font-bold">{totalSelected.toLocaleString()}</p></div>
                        <div className="rounded-xl bg-white/15 p-3"><p className="text-[11px] opacity-80">Per week</p><p className="font-bold">{(dailyLimit * workingDays.length).toLocaleString()}</p></div>
                      </div>
                    </div>
                    <div className="rounded-2xl border border-highlight/40 bg-highlight-soft/60 p-4 text-sm text-foreground/80">
                      <p className="font-semibold text-highlight-foreground">Tip</p>
                      <p className="mt-1">Weekdays during office hours get the most accepts. LinkedIn also caps invites at about 100 a week per account.</p>
                    </div>
                  </aside>
                </div>
              )}

              {/* STEP 4: MESSAGE */}
              {currentStep === 4 && (
                <div className="space-y-6">
                  <div className="grid gap-3 md:grid-cols-3">
                    {([
                      ['AI', 'AI writes each note', 'A unique note for every person, from their title, company and your About you settings.', 'Recommended'],
                      ['CUSTOM', 'I’ll write it', 'One template with {{firstName}}-style blanks filled in for each person.', ''],
                      ['NONE', 'No note', 'Just the connection request. Fast, but fewer people accept.', ''],
                    ] as const).map(([opt, title, desc, tag]) => (
                      <button key={opt} type="button" onClick={() => setMessageOption(opt)}
                        className={`relative rounded-2xl border p-4 text-left transition ${messageOption === opt ? 'border-primary bg-gradient-to-br from-highlight-soft/60 to-card shadow-md ring-1 ring-primary' : 'border-border hover:-translate-y-0.5 hover:border-highlight hover:shadow-md'}`}>
                        {tag && <span className="absolute right-3 top-3 rounded-full bg-highlight-soft px-2 py-0.5 text-[10px] font-bold text-highlight-foreground ring-1 ring-highlight/40">{tag}</span>}
                        <p className="text-sm font-semibold text-foreground">{title}</p>
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{desc}</p>
                      </button>
                    ))}
                  </div>

                  <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
                    <div className="space-y-4">
                      {messageOption === 'CUSTOM' && (
                        <>
                          <label className="block space-y-1.5">
                            <span className="flex justify-between"><span className={label}>Your note</span><span className={`text-xs tabular-nums ${messageTemplate.length > NOTE_LIMIT ? 'font-semibold text-rose-600' : 'text-muted-foreground'}`}>{messageTemplate.length} / {NOTE_LIMIT}</span></span>
                            <textarea rows={6} value={messageTemplate} onChange={e => setMessageTemplate(e.target.value)} className={`${field} resize-y leading-relaxed ${messageTemplate.length > NOTE_LIMIT ? 'border-rose-400' : ''}`} placeholder="Hi {{firstName}}, …" />
                          </label>
                          <div>
                            <p className={label}>Click to insert</p>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {['firstName', 'lastName', 'company', 'jobTitle', 'location', ...extras].map(v => (
                                <button type="button" key={v} onClick={() => setMessageTemplate(p => `${p}${p.endsWith(' ') || !p ? '' : ' '}{{${v}}}`)}
                                  className="rounded-lg border border-border bg-card px-2.5 py-1 font-mono text-xs text-foreground transition hover:border-highlight hover:bg-highlight-soft">{`{{${v}}}`}</button>
                              ))}
                            </div>
                          </div>
                        </>
                      )}
                      {messageOption === 'AI' && (
                        <div className="rounded-2xl border border-border p-5 text-sm">
                          <p className="flex items-center gap-2 font-semibold text-foreground"><Sparkles className="h-4 w-4 text-highlight-foreground" /> How the AI writes</p>
                          <ul className="mt-3 space-y-2 text-muted-foreground">
                            <li>• Reads each person’s name, title, company and location from your file</li>
                            <li>• Uses your voice from <b className="text-foreground">Settings → About you</b></li>
                            <li>• Keeps every note under LinkedIn’s {NOTE_LIMIT}-character limit</li>
                          </ul>
                        </div>
                      )}
                      {messageOption === 'NONE' && (
                        <div className="rounded-2xl border border-border bg-muted/30 p-6 text-sm text-muted-foreground">People get a plain connection request with no note.</div>
                      )}
                    </div>

                    {messageOption !== 'NONE' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className={label}>Preview{sampleLead?.firstName ? ` for ${sampleLead.firstName}` : ''}</span>
                          {messageOption === 'AI' && <button type="button" onClick={triggerAiPersonalizationPreview} disabled={aiLoading} className="text-xs font-semibold text-primary hover:underline disabled:opacity-50">↻ Write another</button>}
                        </div>
                        <div className="rounded-2xl border border-border bg-white p-4 shadow-sm dark:bg-card">
                          <div className="flex items-center gap-3 border-b border-border pb-3">
                            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-sm font-bold text-primary">{(sampleLead?.firstName || 'S').charAt(0).toUpperCase()}</span>
                            <div className="min-w-0"><p className="truncate text-sm font-semibold text-foreground">{[sampleLead?.firstName, sampleLead?.lastName].filter(Boolean).join(' ') || 'Sarah Jenkins'}</p><p className="truncate text-xs text-muted-foreground">{[sampleLead?.jobTitle, sampleLead?.company].filter(Boolean).join(' at ') || 'VP of Engineering at Cloudtech'}</p></div>
                          </div>
                          {aiLoading && messageOption === 'AI' ? (
                            <div className="flex h-28 items-center justify-center gap-2 text-xs text-muted-foreground"><Spinner /> Writing a note…</div>
                          ) : (
                            <p className="min-h-[7rem] whitespace-pre-wrap pt-3 text-sm leading-relaxed text-foreground">{sampleNote || <span className="text-muted-foreground">The note will appear here.</span>}</p>
                          )}
                          {sampleNote && <p className={`text-right text-[11px] tabular-nums ${sampleNote.length > NOTE_LIMIT ? 'text-rose-600' : 'text-muted-foreground'}`}>{sampleNote.length} / {NOTE_LIMIT}</p>}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Warm-up */}
                  <div className="rounded-2xl border border-border">
                    <div className="flex items-center justify-between gap-4 p-5">
                      <div>
                        <p className="text-sm font-semibold text-foreground">Warm up before inviting</p>
                        <p className="text-xs text-muted-foreground">Visits each person’s profile and likes their latest post (if it’s from the last 30 days). The invite follows later, when your name already looks familiar. Never comments or messages.</p>
                      </div>
                      <Toggle checked={warmUpEnabled} onChange={setWarmUpEnabled} label="Warm up before inviting" />
                    </div>
                    {warmUpEnabled && (
                      <div className="grid gap-4 border-t border-border p-5 md:grid-cols-[200px_1fr]">
                        <label className="block space-y-1.5"><span className={label}>Invite after (hours)</span>
                          <input type="number" min={4} max={168} value={warmUpWaitHours} onChange={e => setWarmUpWaitHours(Number(e.target.value))} className={field} /></label>
                        <p className="self-end rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">Up to your daily limit of visits a day, and at most 25 likes a day per LinkedIn account. The first invites start about {warmUpWaitHours} hours after the campaign starts.</p>
                      </div>
                    )}
                  </div>

                  {/* Follow-up */}
                  <div className="rounded-2xl border border-border">
                    <div className="flex items-center justify-between gap-4 p-5">
                      <div>
                        <p className="text-sm font-semibold text-foreground">Send a follow-up after they accept</p>
                        <p className="text-xs text-muted-foreground">A short message once they’re connected. Only sent after a real, confirmed accept.</p>
                      </div>
                      <Toggle checked={followUpEnabled} onChange={setFollowUpEnabled} label="Send a follow-up" />
                    </div>
                    {followUpEnabled && (
                      <div className="grid gap-4 border-t border-border p-5 md:grid-cols-[200px_1fr]">
                        <label className="block space-y-1.5"><span className={label}>Days after accept</span>
                          <input type="number" min={1} max={30} value={followUpDelayDays} onChange={e => setFollowUpDelayDays(Number(e.target.value))} className={field} /></label>
                        <div className="space-y-3">
                          <div className="flex w-fit rounded-lg bg-muted p-0.5 text-xs">
                            {([['AI', 'AI writes it'], ['CUSTOM', 'I’ll write it']] as const).map(([o, l]) => (
                              <button type="button" key={o} onClick={() => setFollowUpOption(o)} className={`rounded-md px-3 py-1.5 font-semibold transition ${followUpOption === o ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'}`}>{l}</button>
                            ))}
                          </div>
                          {followUpOption === 'CUSTOM' ? (
                            <label className="block space-y-1.5">
                              <span className="flex justify-between"><span className={label}>Follow-up message</span><span className="text-xs tabular-nums text-muted-foreground">{followUpTemplate.length} / 500</span></span>
                              <textarea rows={3} value={followUpTemplate} onChange={e => setFollowUpTemplate(e.target.value)} className={`${field} resize-y`} maxLength={500} />
                            </label>
                          ) : (
                            <p className="rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">The AI writes a short, friendly follow-up for each person after they accept.</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* STEP 5: REVIEW */}
              {currentStep === 5 && (
                <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
                  <div className="space-y-3">
                    {[
                      { step: 2, title: 'People', lines: [`${totalSelected.toLocaleString()} people will be invited`, totalImported > totalSelected ? `${(totalImported - totalSelected).toLocaleString()} rows left out` : 'Every row is included', file?.name || ''] },
                      { step: 3, title: 'Schedule', lines: [`${dailyLimit} invites a day · ${workingDays.join(', ')}`, `${workingHoursStart}–${workingHoursEnd} (${timezone})`, finish ? `Last invite around ${estimatedCompletionDate()}` : ''] },
                      { step: 4, title: 'Message', lines: [messageOption === 'AI' ? 'AI writes a personal note for each person' : messageOption === 'CUSTOM' ? `Your note: “${messageTemplate.slice(0, 90)}${messageTemplate.length > 90 ? '…' : ''}”` : 'No note', followUpEnabled ? `Follow-up ${followUpDelayDays} day${followUpDelayDays === 1 ? '' : 's'} after accept (${followUpOption === 'AI' ? 'AI' : 'your message'})` : 'No follow-up', warmUpEnabled ? `Warm-up: profile visit + like, invite ${warmUpWaitHours}h later` : ''] },
                    ].map((s) => (
                      <div key={s.title} className="flex items-start gap-4 rounded-2xl border border-border p-5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-highlight-soft text-highlight-foreground"><Check className="h-4 w-4" /></span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-foreground">{s.title}</p>
                          {s.lines.filter(Boolean).map((l, i) => <p key={i} className={`truncate text-sm ${i === 0 ? 'text-foreground' : 'text-muted-foreground'}`}>{l}</p>)}
                        </div>
                        <button type="button" onClick={() => setCurrentStep(s.step)} className="text-xs font-semibold text-primary hover:underline">Edit</button>
                      </div>
                    ))}
                  </div>
                  <aside className="space-y-4 self-start">
                    <div className="rounded-2xl border border-border p-5">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Campaign</p>
                      <p className="mt-1 truncate text-lg font-bold text-foreground">{campaignName}</p>
                      <div className="mt-4 grid grid-cols-2 gap-2">
                        <div className="rounded-xl bg-muted/60 p-3"><p className="text-[11px] text-muted-foreground">People</p><p className="text-lg font-bold tabular-nums">{totalSelected.toLocaleString()}</p></div>
                        <div className="rounded-xl bg-muted/60 p-3"><p className="text-[11px] text-muted-foreground">Working days</p><p className="text-lg font-bold tabular-nums">{estimatedDays}</p></div>
                      </div>
                    </div>
                    <p className="rounded-2xl border border-highlight/40 bg-highlight-soft/60 p-4 text-sm text-foreground/80">It starts right away and only sends inside your working hours. You can pause it any time.</p>
                  </aside>
                </div>
              )}

            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Footer */}
      {launchStatus === 'IDLE' && (
        <div className="flex flex-col gap-3 border-t border-border bg-muted/20 px-6 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <Button variant="ghost" onClick={() => (currentStep === 1 ? onCancel() : setCurrentStep(prev => prev - 1))}>
            <ArrowLeft className="h-4 w-4" /> {currentStep === 1 ? 'Cancel' : 'Back'}
          </Button>
          <div className="flex items-center gap-3">
            {blockReason ? <span className="text-xs text-rose-600">{blockReason}</span>
              : currentStep > 1 && totalSelected > 0 && <span className="hidden text-xs text-muted-foreground sm:inline">{totalSelected.toLocaleString()} people · {dailyLimit}/day{finish ? ` · ~${estimatedDays} working days` : ''}</span>}
            {currentStep < LAST ? (
              <Button size="lg" disabled={!canContinue} onClick={() => setCurrentStep(prev => prev + 1)}>
                Next: {STEP_INFO[currentStep].label.toLowerCase()} <ArrowRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button size="lg" disabled={totalSelected === 0} onClick={handleLaunchCampaign}>
                <Rocket className="h-4 w-4" /> Launch campaign
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
