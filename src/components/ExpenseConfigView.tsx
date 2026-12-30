import { ConfigurationExportView } from './ConfigurationExportView';

/**
 * Expense Group Configuration — the workspace for one group's configuration.
 *
 * This absorbed the former standalone Configuration Export category: selecting a
 * group and retrieving its configuration are the same job, and the expense-group
 * view already offered "Explore configuration" as the entry point.
 *
 * User Configuration used to be a second tab here. It answers a different
 * question — what one login ID is configured with, rather than what a group
 * contains — so it now lives beside the other user-scoped views under User.
 * Keeping it here cost a tab row and confused the object the workspace was about.
 */
export function ExpenseConfigView({ entityId }: { entityId: string }) {
  return <div className="flex h-full min-h-0 flex-col">
    <ConfigurationExportView entityId={entityId}/>
  </div>;
}
