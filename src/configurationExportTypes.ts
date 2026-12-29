/** Shared contract for the local configuration-export workspace and runner. */
export type ConfigObjectType = 'expenseGroup' | 'policy' | 'expenseType' | 'paymentType' | 'attendeeType' | 'form' | 'formField' | 'list' | 'listItem';
export type ConfigStatus = 'resolved' | 'partial' | 'unresolved' | 'conflict';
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
  groupId: string; lookbackDays: number; maxUsers: number; maxReports: number; maxRequests: number;
  /** Absent on historical checkpoints that used per-user discovery. */
  reportSearch?: 'approvedByExpenseType';
  includeInactive: boolean; candidateCountry: string; candidateCompanyCode: string; scanReports: boolean; listItems: boolean; refresh: boolean; reportIds: string[];
}
export type ConfigJobState = 'running' | 'pausing' | 'paused' | 'cancelling' | 'cancelled' | 'interrupted' | 'finished' | 'failed';
export interface ConfigExportSummary {
  id: string; entityId: string; groupId: string; groupName: string; state: ConfigJobState;
  startedAt: string; updatedAt: string; revision: number; options: ConfigExportOptions;
  stage: string; requests: number; usersChecked: number; usersTotal: number; usersMatched: number;
  reportsListed: number; reportsInspected: number; reportsAccepted: number; pending: number;
  assignmentsExpected: number; assignmentsObserved: number; assignmentsEnriched: number; listsKnown: number; listsResolved: number;
  itemCount: number; gapCount: number; objectCount: number;
}
export interface ConfigExportView extends ConfigExportSummary {
  objects: ConfigObject[]; relationships: ConfigEdge[]; assignments: ConfigAssignment[]; gaps: ConfigGap[];
  events: { time: string; stage: string; message: string }[];
}
export interface ConfigGroupChoice { id: string; name: string }
export interface ConfigListItemsPage { items: ConfigObject[]; total: number }
