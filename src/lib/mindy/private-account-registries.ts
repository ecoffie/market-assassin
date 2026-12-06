type AdvocateAccount = { email: string; name?: string };

type AccountRegistries = {
  advocates: readonly AdvocateAccount[];
  compTestimonial: ReadonlySet<string>;
  internalCanaries: ReadonlySet<string>;
};

const EMPTY: AccountRegistries = {
  advocates: [],
  compTestimonial: new Set(),
  internalCanaries: new Set(),
};

let cached: { raw: string; registries: AccountRegistries } | undefined;

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    throw new Error('Invalid email in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  return value.trim().toLowerCase();
}

function parseRegistries(raw: string): AccountRegistries {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  if (!value || typeof value !== 'object') {
    throw new Error('Expected an object in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  const { advocates, compTestimonial, internalCanaries } = value as Partial<Record<keyof AccountRegistries, unknown>>;
  if (!Array.isArray(advocates) || !Array.isArray(compTestimonial) || !Array.isArray(internalCanaries)) {
    throw new Error('MINDY_PRIVATE_ACCOUNT_REGISTRIES requires advocates, compTestimonial and internalCanaries arrays');
  }
  return {
    advocates: advocates.map((account: unknown) => {
      if (!account || typeof account !== 'object' || !('email' in account)) {
        throw new Error('Invalid advocate in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
      }
      const name = 'name' in account ? account.name : undefined;
      if (name !== undefined && typeof name !== 'string') {
        throw new Error('Invalid advocate name in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
      }
      return { email: normalizeEmail(account.email), name };
    }),
    compTestimonial: new Set(compTestimonial.map(normalizeEmail)),
    internalCanaries: new Set(internalCanaries.map(normalizeEmail)),
  };
}

export function privateAccountRegistries(): AccountRegistries {
  const raw = process.env.MINDY_PRIVATE_ACCOUNT_REGISTRIES;
  if (!raw) {
    if (process.env.NODE_ENV === 'test') return EMPTY;
    throw new Error('Missing MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  if (cached?.raw !== raw) cached = { raw, registries: parseRegistries(raw) };
  return cached.registries;
}
