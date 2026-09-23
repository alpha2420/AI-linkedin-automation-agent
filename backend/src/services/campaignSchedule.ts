type Schedule = { workingDays: string; workingHours: string; timezone: string };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function validateCampaignSchedule(schedule: Schedule): string | null {
  if (typeof schedule.workingDays !== 'string' || typeof schedule.workingHours !== 'string' || typeof schedule.timezone !== 'string') {
    return 'Working days, hours, and timezone must be strings.';
  }
  const days = schedule.workingDays.split(',').map(day => day.trim());
  if (days.length === 0 || days.some(day => !DAYS.includes(day))) return 'Choose valid working days such as Mon,Tue,Wed.';
  const hours = HOURS.exec(schedule.workingHours);
  if (!hours || `${hours[1]}:${hours[2]}` === `${hours[3]}:${hours[4]}`) return 'Working hours must be a nonzero HH:MM-HH:MM interval.';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: schedule.timezone }).format(new Date());
  } catch {
    return 'Choose a valid IANA timezone such as Asia/Kolkata.';
  }
  return null;
}

export function isWithinCampaignSchedule(schedule: Schedule, now = new Date()): boolean {
  if (validateCampaignSchedule(schedule)) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  const [, sh, sm, eh, em] = HOURS.exec(schedule.workingHours)!;
  const start = Number(sh) * 60 + Number(sm);
  const end = Number(eh) * 60 + Number(em);
  const activeDays = new Set(schedule.workingDays.split(',').map(day => day.trim()));
  if (start < end) return activeDays.has(values.weekday) && minutes >= start && minutes < end;
  // In an overnight window, 00:30 on Tuesday belongs to Monday's schedule.
  if (minutes >= start) return activeDays.has(values.weekday);
  const previousDay = DAYS[(DAYS.indexOf(values.weekday) + 6) % 7];
  return minutes < end && activeDays.has(previousDay);
}
