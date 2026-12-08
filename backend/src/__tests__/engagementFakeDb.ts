// A tiny in-memory stand-in for the Prisma models the engagement autopilot uses, so the
// orchestration tests exercise real queries (where / unique constraints / counts) without Postgres.

type Row = Record<string, any>;

function matchValue(value: any, cond: any): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime();
    return value === cond;
  }
  if ('in' in cond && !cond.in.includes(value)) return false;
  if ('notIn' in cond && cond.notIn.includes(value)) return false;
  if ('not' in cond && value === cond.not) return false;
  if ('gte' in cond && !(value != null && value >= cond.gte)) return false;
  if ('lt' in cond && !(value != null && value < cond.lt)) return false;
  if ('gt' in cond && !(value != null && value > cond.gt)) return false;
  return true;
}

export function matches(row: Row, where: any = {}): boolean {
  for (const [k, cond] of Object.entries(where || {})) {
    if (k === 'OR') { if (!(cond as any[]).some((w) => matches(row, w))) return false; continue; }
    if (k === 'AND') { if (!(cond as any[]).every((w) => matches(row, w))) return false; continue; }
    if (k === 'campaign') continue; // relation filters are not modelled
    if (!matchValue(row[k], cond)) return false;
  }
  return true;
}

let seq = 0;

function model(name: string, uniques: string[][] = [], defaults: Row = {}) {
  const rows: Row[] = [];
  const uniqueClash = (data: Row) => uniques.some((keys) => rows.some((r) => keys.every((k) => r[k] === data[k])));
  // { userId_threadUrl: { userId, threadUrl } } → { userId, threadUrl }
  const whereUnique = (where: any) => {
    const keys = Object.keys(where);
    const flat = keys.length === 1 && keys[0].includes('_') && typeof where[keys[0]] === 'object' ? where[keys[0]] : where;
    return rows.find((r) => matches(r, flat));
  };
  const api = {
    rows,
    async findUnique({ where }: any) { return whereUnique(where) ?? null; },
    async findFirst({ where }: any = {}) { return rows.find((r) => matches(r, where)) ?? null; },
    async findMany({ where, take, orderBy }: any = {}) {
      let out = rows.filter((r) => matches(r, where));
      if (orderBy) {
        const [[key, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy) as [string, string][];
        out = [...out].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      return take ? out.slice(0, take) : out;
    },
    async count({ where }: any = {}) { return rows.filter((r) => matches(r, where)).length; },
    async create({ data }: any) {
      const row = { id: `${name}-${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...defaults, ...data };
      if (uniqueClash(row)) { const e: any = new Error('Unique constraint failed'); e.code = 'P2002'; throw e; }
      rows.push(row);
      return row;
    },
    async update({ where, data }: any) {
      const row = whereUnique(where);
      if (!row) throw new Error(`${name} not found`);
      Object.assign(row, data, { updatedAt: new Date() });
      return row;
    },
    async updateMany({ where, data }: any) {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data, { updatedAt: new Date() }));
      return { count: hit.length };
    },
    async upsert({ where, create, update }: any) {
      const row = whereUnique(where);
      if (row) { Object.assign(row, update, { updatedAt: new Date() }); return row; }
      return api.create({ data: create });
    },
  };
  return api;
}

export function makeFakeDb() {
  return {
    engagementSettings: model('settings', [['userId']], {
      feedEnabled: false, feedLikesEnabled: true, feedCommentMode: 'DRAFT', feedKeywords: '', feedUseHomeFeed: true,
      competitors: '', minRelevance: 70, maxPostAgeDays: 14, dailyLikeLimit: 25, dailyCommentLimit: 8,
      reengageEnabled: false, reengageMode: 'DRAFT', reengageSilentDays: 30, reengageCooldownDays: 90,
      dailyReengageLimit: 10, reengageScanLimit: 40, keywordCursor: 0,
      lastFeedRunAt: null, lastReengageRunAt: null, pausedUntil: null, pauseReason: null,
    }),
    aIMemory: model('memory', [['userId']]),
    linkedInAccount: model('account'),
    campaignProspect: model('prospect'),
    engagedPost: model('post', [['userId', 'postUrn']], { likedAt: null, skipReason: null }),
    commentSuggestion: model('comment', [], { kind: 'REPLY', status: 'PENDING', sentAt: null, engagedPostId: null }),
    suggestedReply: model('reply', [], { kind: 'REPLY', status: 'PENDING' }),
    reengagementContact: model('contact', [['userId', 'threadUrl']], { contactedAt: null, nextEligibleAt: null, draftId: null }),
    notification: model('notification'),
    job: model('job', [], { status: 'PENDING' }),
    analyticsLog: model('analytics'),
    // Session check used by authenticateToken.
    user: { rows: [] as Row[], findUnique: async () => ({ email: 'customer@example.test' }) },
  };
}

export type FakeDb = ReturnType<typeof makeFakeDb>;

export function resetFakeDb(db: FakeDb) {
  for (const m of Object.values(db)) (m as any).rows.length = 0;
}
