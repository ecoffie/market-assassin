/**
 * How many NEW SBA calendar rows one extract-sam-events run may insert. SAM notices are not capped.
 */
export const NEW_CALENDAR_EVENTS_PER_RUN = 15;
/** Past rows marked per run. Requires the expired_at column. Not a delete. */
export const EXPIRE_PER_RUN = 200;
