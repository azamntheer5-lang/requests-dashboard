export type ClientSource = "polling_status" | "deploy_check" | "unknown";

export function watcherHasRole(role: string | null | undefined, required: string): boolean {
  const flags = (value: string | null | undefined) => new Set(
    (value || "monitor").split("+").map((part) => part.trim().toLowerCase()).filter(Boolean),
  );
  const requiredFlags = [...flags(required)];
  const actualFlags = flags(role);
  return requiredFlags.every((flag) => actualFlags.has(flag));
}

export type ResolvedClient = {
  connected: boolean | null;
  exact: boolean;
  readsChats: number | null;
};

type IndexedClient = {
  connected: boolean | null;
  readsChats: number | null;
  role: string | null;
  entries: number;
};

export type ClientIndex = {
  index: Map<string, IndexedClient>;
  maskedCount: number;
  connectedCount: number;
  source: ClientSource;
};

// المفتاح يعتمد على القيمة phone المقنّعة، لا على account_id/HMAC.
export function maskedKeyOf(masked: string): string | null {
  const match = /^(\d+)([•]+)(\d+)$/.exec(masked.replace(/^\+/, ""));
  if (!match) return null;
  return `${match[1]}|${match[3]}|${match[2].length}`;
}

export function candidatesOf(digits: string): string[] {
  // المطابقة الأدق أولًا: الطول + آخر 4 أرقام. مفاتيح القناع القديمة
  // تبقى للتوافق مع نسخ البوت التي لم تُحدَّث بعد.
  const out = /^\d{4,}$/.test(digits) ? [`digits:${digits.length}:${digits.slice(-4)}`] : [];
  const last2 = digits.slice(-2);
  for (let countryCodeLength = 1; countryCodeLength <= 4; countryCodeLength += 1) {
    const hidden = digits.length - countryCodeLength - 2;
    if (hidden >= 1) out.push(`${digits.slice(0, countryCodeLength)}|${last2}|${hidden}`);
  }
  return out;
}

function nonNegativeInt(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

function exactMatchKeyOf(value: Record<string, unknown> | null): string | null {
  const digits = nonNegativeInt(value?.phone_digits);
  const tail = value?.phone_tail4;
  if (digits == null || digits < 4 || typeof tail !== "string" || !/^\d{4}$/.test(tail)) return null;
  return `digits:${digits}:${tail}`;
}

export function buildClientIndex(input: unknown, source: ClientSource = "unknown"): ClientIndex {
  const index = new Map<string, IndexedClient>();
  let maskedCount = 0;
  let connectedCount = 0;
  const entries = Array.isArray(input)
    ? input.map((value, position) => [String(position), value] as const)
    : input && typeof input === "object"
      ? Object.entries(input as Record<string, unknown>)
      : [];

  for (const [objectKey, raw] of entries) {
    const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    // deploy_check القديم كان يضع القناع في المفتاح؛ الحالي يضع account_id
    // في المفتاح وphone داخل القيمة. polling_status يعيد مصفوفة fleet_phones.
    const masked = typeof value?.phone === "string" ? value.phone : objectKey;
    const key = exactMatchKeyOf(value) ?? maskedKeyOf(masked);
    if (!key) continue;

    const connected = typeof raw === "boolean"
      ? raw
      : typeof value?.connected === "boolean"
        ? value.connected
        : null;
    const readsChats = nonNegativeInt(value?.reads_chats);
    const role = typeof value?.role === "string" ? value.role : null;
    maskedCount += 1;
    if (connected === true) connectedCount += 1;

    const previous = index.get(key);
    if (!previous) {
      index.set(key, { connected, readsChats, role, entries: 1 });
      continue;
    }
    // قناع واحد لأكثر من حساب لا يثبت حالة كل حساب على حدة. إن تعارضت
    // الحالات تصبح غير محددة بدل أن يكسب آخر عنصر في الاستجابة.
    index.set(key, {
      connected: previous.connected === connected ? connected : null,
      readsChats: previous.readsChats === readsChats ? readsChats : null,
      role: previous.role === role ? role : null,
      entries: previous.entries + 1,
    });
  }

  return { index, maskedCount, connectedCount, source };
}

export function resolveClients(
  phones: string[],
  clientIndex: ClientIndex,
): { userClients: Record<string, ResolvedClient>; collisions: number } {
  const matchCount = new Map<string, number>();
  const phoneToKey = new Map<string, string>();

  for (const phone of phones) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 6) continue;
    for (const candidate of candidatesOf(digits)) {
      if (clientIndex.index.has(candidate)) {
        matchCount.set(candidate, (matchCount.get(candidate) ?? 0) + 1);
        phoneToKey.set(phone, candidate);
        break;
      }
    }
  }

  const userClients: Record<string, ResolvedClient> = {};
  let collisions = 0;
  for (const phone of phones) {
    const key = phoneToKey.get(phone);
    if (!key) {
      userClients[phone] = { connected: null, exact: false, readsChats: null };
      continue;
    }
    const entry = clientIndex.index.get(key);
    if (!entry) {
      userClients[phone] = { connected: null, exact: false, readsChats: null };
      continue;
    }
    const shared = (matchCount.get(key) ?? 1) > 1 || entry.entries > 1;
    if (shared) collisions += 1;
    userClients[phone] = {
      connected: entry.connected,
      exact: !shared,
      // الحساب غير الجاهز لا يقرأ الآن حتى لو بقي له إسناد تاريخي موجب.
      readsChats: entry.connected === false
        ? 0
        : entry.connected === true && !shared
          ? entry.readsChats
          : null,
    };
  }
  return { userClients, collisions };
}
