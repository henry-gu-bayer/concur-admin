import { useState } from 'react';
import { ConfigurationExportView } from './ConfigurationExportView';
import { UserConfigurationPanel } from './UserConfigurationPanel';
import { TabPanel, Tabs } from './ui/Tabs';

/**
 * Expense Group Configuration — the workspace for one group's configuration.
 *
 * This absorbed the former standalone Configuration Export category: selecting a
 * group and retrieving its configuration are the same job, and the expense-group
 * view already offered "Explore configuration" as the entry point. The group
 * workspace is the main stage; retrieval scope moved to Settings, which the
 * design system files under "rare goal — deferred views, never main stage".
 *
 * User Configuration stays as a secondary tab because it answers a different
 * question — what one login ID is configured with, rather than what a group
 * contains — and it would otherwise have no home.
 */
export function ExpenseConfigView({ entityId }: { entityId: string }) {
  const [tab, setTab] = useState<'group' | 'user'>('group');
  return <div className="flex h-full min-h-0 flex-col gap-3">
    <div className="shrink-0 overflow-x-auto whitespace-nowrap">
      <Tabs
        active={tab}
        onChange={id => setTab(id as typeof tab)}
        tabs={[
          { id: 'group', label: 'Group Configuration' },
          { id: 'user', label: 'User Configuration' },
        ]}
      />
    </div>
    {tab === 'group'
      ? <TabPanel><ConfigurationExportView entityId={entityId}/></TabPanel>
      : <TabPanel><UserConfigurationPanel/></TabPanel>}
  </div>;
}
