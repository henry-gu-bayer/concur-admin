/** Shared contract for the local configuration-export workspace and runner. */
export type ConfigObjectType = 'expenseGroup' | 'policy' | 'expenseType' | 'paymentType' | 'attendeeType' | 'form' | 'formField' | 'list' | 'listItem';
/**
 * `legacy` marks an object whose definition is complete for what its source can
 * ever provide: a v1.1 form field has no v4 metadata and never will, because v4
 * only returns business fields, not Concur's built-in ones. It is a terminal
 * state, not a gap awaiting another run.
 */
export type ConfigStatus = 'resolved' | 'partial' | 'unresolved' | 'conflict' | 'legacy';
export type ConfigRecord = Record<string, unknown>;
export interface ConfigObservation { source: string; retrievedAt: string; data: ConfigRecord; reportId?: string; expenseId?: string }
export interface ConfigObject {
  key: string; type: ConfigObjectType; name: string; sourceIds: Record<string, string>;
  definition: ConfigRecord; observations: ConfigObservation[]; status: ConfigStatus;
}
export interface ConfigEdge { from: string; to: string; type: string; status: ConfigStatus; source: string; policyKey?: string; level?: number }
export interface ConfigAssignment {
  key: string; policyKey: string; expenseTypeKey?: string; formKeys: string[]; observedFormKeys?: string[]; metadataOnly?: boolean;
  status: ConfigStatus; reason: string;
}
export interface ConfigGap { key: string; objectKey?: string; stage: string; reason: string; retryable: boolean }
export interface ConfigExportOptions {
  groupId: string; lookbackDays: number; maxReports: number; maxRequests: number;
  candidateCountry: string; scanReports: boolean; listItems: boolean; refresh: boolean; reportIds: string[];
}
export type ConfigJobState = 'running' | 'pausing' | 'paused' | 'cancelling' | 'cancelled' | 'interrupted' | 'finished' | 'failed';
export interface ConfigExportSummary {
  id: string; entityId: string; groupId: string; groupName: string; state: ConfigJobState;
  startedAt: string; updatedAt: string; revision: number; options: ConfigExportOptions;
  stage: string; requests: number;
  reportsListed: number; reportsInspected: number; reportsAccepted: number; pending: number;
  assignmentsExpected: number; assignmentsObserved: number; assignmentsEnriched: number; listsKnown: number; listsResolved: number;
  itemTasks?: number;
  itemCount: number; gapCount: number; objectCount: number;
}
export type ItemDownloadMode = 'saved' | 'fresh';
export interface ConfigExportView extends ConfigExportSummary {
  objects: ConfigObject[]; relationships: ConfigEdge[]; assignments: ConfigAssignment[]; gaps: ConfigGap[];
  itemSources?: Record<string, { updatedAt: string; complete: boolean; current: boolean }>;
  events: { time: string; stage: string; message: string }[];
}
export interface ConfigGroupChoice { id: string; name: string }
export interface ConfigListItemsPage { items: ConfigObject[]; total: number }
