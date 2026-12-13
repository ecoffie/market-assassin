export * from './awards-schema';
export * from './acquisition-poll';
export * from './clocks';
export * from './cohort-completeness';
export * from './completeness-gate';
export * from './csv-first-record';
export * from './csv-validate';
export * from './ingest-window';
export * from './job-bytes';
export * from './merge-sql';
export * from './pipeline';
export * from './post-apply-verify';
export * from './source-counts';
export * from './split-member-lead';
export * from './staging-errors';
export * from './staging-load';
export * from './staging-schema';
export * from './staging-schema-types';
export * from './workflow-control';
export * from './zip-members';

export function shouldFailWhenEmailFails(input: {
  staleCount: number;
  notify: boolean;
  emailOk: boolean;
}): boolean {
  return input.staleCount > 0 && input.notify && !input.emailOk;
}
export * from './advancement';
export * from './laggard-debt';
export * from './schema-read';
