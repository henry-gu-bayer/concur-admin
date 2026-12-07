import { createEntitySessionCache } from '../state/entitySessionCache';
import type { ReportBatchRowStatus } from '../types';

export type ReportBatchStatusFilter = 'all' | ReportBatchRowStatus;

/**
 * Keeps the selected run, filters, selection, and scroll position when the
 * admin switches categories. Runs and results are persisted server-side, so
 * nothing large lives here; the pasted textarea is deliberately not kept.
 */
export interface ReportBatchViewSession {
  /** `null` while the all-reports view is shown; the last run is kept for switching back. */
  selectedRunId: string | null;
  showAllReports: boolean;
  statusFilter: ReportBatchStatusFilter;
  textFilter: string;
  selectedReportId: string | null;
  scrollTop: number;
}

export const reportBatchViewSessions = createEntitySessionCache<ReportBatchViewSession>();
