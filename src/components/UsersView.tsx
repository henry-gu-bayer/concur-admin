import { FormEvent, ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { XIcon } from './ui/icons';
import { downloadActiveUsersCsv, getActiveUsersBrowseProgress, getActiveUsersProgress, getActiveUsersSummary, queryActiveUsersLocal, refreshActiveUsersSnapshot, restartActiveUsersSnapshot, resumeActiveUsersBrowseIndex, resumeActiveUsersSnapshot } from '../api/activeUsersApi';
import { getUserProfile, resolveIdentityUserIdV4, searchUsers } from '../api/identityApi';
import { getSpendUser } from '../api/spendUserApi';
import { getTravelUser } from '../api/travelUserApi';
import { refreshUserProfile } from '../api/userProfileRefreshApi';
import { getSpendProfileLocalDetail } from '../api/spendProfilesApi';
import { getActiveEntityId } from '../entities/entityStore';
import { createEntitySessionCache } from '../state/entitySessionCache';
import { takeUserProfile } from '../state/viewNavigation';
import { WorkspaceVisible } from '../state/workspaceVisibility';
import { loadUsersViewSession, saveUsersViewSession } from '../users/userSearchSessionCache';
import {
  ActiveUserSortKey,
  ActiveUsersBrowseProgress,
  ActiveUsersProgress,
  ActiveUsersSummary,
  IdentityEmail,
  IdentitySearchResponse,
  IdentityUserProfile,
  IdentityUserSummary,
  SpendFilterGroup,
  SpendProfileLocalDetail,
  SpendUserProfile,
  TravelUserProfile,
  UserSearchCriterion,
} from '../types';
import { ProfileDetailField, ProfileDetailsHeader, ProfileDetailSection, ProfileSchemaTable, profileDetailsPanelClass, ProfileDetailsStateContent } from './ProfileDetailsUI';
import { UserReportsButton } from './UserReportsButton';
import { UserConfigurationPanel } from './UserConfigurationPanel';
import { LocalSnapshotLoadingState } from './LocalSnapshotLoadingState';
import { SpendProfileDetailSections } from './SpendProfileDetailSections';
import { TravelProfileDetailSections } from './TravelProfileDetailSections';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { ColumnResizeHandle, ResizableDetailLayout, useColumnWidths, useKeyedColumnWidths } from './ui/Resizable';
import { EmptyPanel } from './ui/AsyncState';
import { cleanFilters, ColumnChooser, countConditions, countGroups, DisplayColumn, emptyFilters, filterExpression, FilterGroupEditor, LocalSpendDetail, SpendProfilesWorkspace, TravelProfilesWorkspace } from './SpendProfilesWorkspace';
import { useVirtualTableRows, VIRTUAL_TABLE_ROW_HEIGHT } from './useVirtualTableRows';

const ENTERPRISE_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

const criteria: { id: UserSearchCriterion; label: string; placeholder: string }[] = [
  { id: 'loginId', label: 'Login ID starts with', placeholder: 'firstName.lastName' },
  { id: 'employeeId', label: 'Employee ID', placeholder: '08699477' },
  { id: 'email', label: 'Work email starts with', placeholder: 'firstName.lastName' },
  { id: 'userId', label: 'UUID', placeholder: '55b626dd-66a4-4722-af6d-d855ca8ded6c' },
];

export function UsersView() {
  const visible = useContext(WorkspaceVisible);
  const [entityId] = useState(() => getActiveEntityId());
  const [cached] = useState(() => {
    const session = loadUsersViewSession(entityId);
    if (!session || session.value.trim()) return session;
    return { ...session, response: null, selectedUserId: null, profile: null, spendProfile: null, travelProfile: null };
  });
  const [criterion, setCriterion] = useState<UserSearchCriterion>(cached?.criterion ?? 'loginId');
  const [value, setValue] = useState(cached?.value ?? '');
  const [response, setResponse] = useState<IdentitySearchResponse | null>(cached?.response ?? null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(cached?.selectedUserId ?? null);
  const [profile, setProfile] = useState<IdentityUserProfile | null>(cached?.profile ?? null);
  const [spendProfile, setSpendProfile] = useState<SpendUserProfile | null>(cached?.spendProfile ?? null);
  const [travelProfile, setTravelProfile] = useState<TravelUserProfile | null>(cached?.travelProfile ?? null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [spendLoading, setSpendLoading] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);
  const [travelLoading, setTravelLoading] = useState(false);
  const [travelError, setTravelError] = useState<string | null>(null);
  const [profileRefreshing, setProfileRefreshing] = useState(false);
  const [localDetail, setLocalDetail] = useState<SpendProfileLocalDetail | null>(null);
  const [mode, setMode] = useState<'find-one' | 'all-active' | 'spend-profiles' | 'travel-profiles' | 'configuration'>('find-one');
  const findColumns = useColumnWidths([190, 230, 150, 230, 100]);

  // Monotonic request ids: a response is applied only if no newer request
  // of the same kind has started since it was issued.
  const searchSeq = useRef(0);
  const profileSeq = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const users = response?.Resources ?? [];
  const activeCriterion = criteria.find((item) => item.id === criterion) ?? criteria[0];
  const trimmedValue = value.trim();
  const canClearSearch = Boolean(value || response || selectedUserId || searchError || searching);

  const clearProfileDetails = () => {
    profileSeq.current += 1;
    setSelectedUserId(null);
    setProfile(null);
    setSpendProfile(null);
    setTravelProfile(null);
    setLocalDetail(null);
    setProfileError(null);
    setSpendError(null);
    setTravelError(null);
    setProfileLoading(false);
    setSpendLoading(false);
    setTravelLoading(false);
    setProfileRefreshing(false);
  };

  const clearSearch = () => {
    searchSeq.current += 1;
    clearProfileDetails();
    setValue('');
    setResponse(null);
    setSearchError(null);
    setSearching(false);
    searchInputRef.current?.focus();
  };

  const updateSearchValue = (nextValue: string) => {
    setValue(nextValue);
    if (!nextValue.trim()) {
      searchSeq.current += 1;
      clearProfileDetails();
      setSearching(false);
    }
  };

  useEffect(() => {
    saveUsersViewSession(entityId, { criterion, value, response, selectedUserId, profile, spendProfile, travelProfile });
  }, [criterion, entityId, profile, response, selectedUserId, spendProfile, travelProfile, value]);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmedValue || searching) return;

    const seq = ++searchSeq.current;
    clearProfileDetails();
    setResponse(null);
    setSearching(true);
    setSearchError(null);
    try {
      const result = await searchUsers(criterion, trimmedValue);
      if (seq !== searchSeq.current) return;
      setResponse(result);
    } catch (error) {
      if (seq !== searchSeq.current) return;
      setResponse(null);
      setSearchError(error instanceof Error ? error.message : String(error));
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  const showProfile = async (user: IdentityUserSummary) => {
    const seq = ++profileSeq.current;
    setSelectedUserId(user.id);
    setProfile(null);
    setSpendProfile(null);
    setTravelProfile(null);
    setLocalDetail(null);
    setProfileError(null);
    setSpendError(null);
    setTravelError(null);
    setProfileRefreshing(false);
    setProfileLoading(true);
    try {
      const cachedDetail = await getSpendProfileLocalDetail(user.id);
      if (seq !== profileSeq.current) return;
      setLocalDetail(cachedDetail);
      setProfileLoading(false);
      setSpendLoading(false);
      setTravelLoading(false);
      return;
    } catch {
      // A user absent from the local snapshots falls back to the live APIs.
    }

    if (seq !== profileSeq.current || getActiveEntityId() !== entityId) return;
    setSpendLoading(true);
    setTravelLoading(true);
    const [identityResult, spendResult, travelResult] = await Promise.allSettled([
      getUserProfile(user.id),
      getSpendUser(user.id),
      getTravelUser(user.id),
    ]);
    if (seq !== profileSeq.current) return;
    if (identityResult.status === 'fulfilled') setProfile(identityResult.value);
    else setProfileError(identityResult.reason instanceof Error ? identityResult.reason.message : String(identityResult.reason));
    if (spendResult.status === 'fulfilled') setSpendProfile(spendResult.value);
    else setSpendError(spendResult.reason instanceof Error ? spendResult.reason.message : String(spendResult.reason));
    if (travelResult.status === 'fulfilled') setTravelProfile(travelResult.value);
    else setTravelError(travelResult.reason instanceof Error ? travelResult.reason.message : String(travelResult.reason));
    setProfileLoading(false);
    setSpendLoading(false);
    setTravelLoading(false);
  };

  // Consume the handoff on arrival so it works for an existing workspace.
  // Use the UUID when available and keep the usual profile loader.
  useEffect(() => {
    if (!visible) return;
    const request = takeUserProfile(entityId);
    if (!request) return;
    const { userId, loginId, displayName } = request;
    const searchValue = userId || loginId;
    if (!searchValue) return;

    const seq = ++searchSeq.current;
    setMode('find-one');
    clearProfileDetails();
    setResponse(null);
    setCriterion(userId ? 'userId' : 'loginId');
    setValue(searchValue);
    setSearching(!userId);
    void (async () => {
      try {
        const id = userId || await resolveIdentityUserIdV4(searchValue);
        if (seq !== searchSeq.current || getActiveEntityId() !== entityId) return;
        const user = { id, userName: loginId, displayName };
        setCriterion('userId');
        setValue(id);
        setResponse({ totalResults: 1, Resources: [user] });
        void showProfile(user);
      } catch (error) {
        if (seq === searchSeq.current) setSearchError(error instanceof Error ? error.message : String(error));
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    })();
  }, [entityId, visible]);

  const refreshSelectedProfile = async () => {
    if (!selectedUserId || profileRefreshing) return;
    const seq = ++profileSeq.current;
    setProfileRefreshing(true);
    setProfileError(null);
    setSpendError(null);
    setTravelError(null);
    try {
      const refreshed = await refreshUserProfile(selectedUserId);
      if (seq !== profileSeq.current) return;
      setLocalDetail(null);
      setProfile(refreshed.identity);
      setSpendProfile(refreshed.spend);
      setTravelProfile(refreshed.travel);
      setProfileError(refreshed.errors.identity ?? null);
      setSpendError(refreshed.errors.spend ?? null);
      setTravelError(refreshed.errors.travel ?? null);
    } catch (reason) {
      if (seq === profileSeq.current) setProfileError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (seq === profileSeq.current) setProfileRefreshing(false);
    }
  };

  const liveDetailPanel = localDetail
    ? <LocalSpendDetail detail={localDetail} loading={false} onRefresh={refreshSelectedProfile} refreshing={profileRefreshing} />
    : <ProfilePanel
        profile={profile}
        spendProfile={spendProfile}
        travelProfile={travelProfile}
        loading={profileLoading}
        spendLoading={spendLoading}
        travelLoading={travelLoading}
        error={profileError}
        spendError={spendError}
        travelError={travelError}
        onRefresh={refreshSelectedProfile}
        refreshing={profileRefreshing}
        selectedUserId={selectedUserId}
      />;

  return (
    <div className="flex min-h-0 flex-col xl:h-full">
      <div className="mb-4 flex w-fit rounded-lg border bg-muted/40 p-1" aria-label="User retrieval mode">
        <button type="button" onClick={() => setMode('find-one')} aria-pressed={mode === 'find-one'} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mode === 'find-one' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>Search Users</button>
        <button type="button" onClick={() => setMode('all-active')} aria-pressed={mode === 'all-active'} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mode === 'all-active' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>User Profiles</button>
        <button type="button" onClick={() => setMode('spend-profiles')} aria-pressed={mode === 'spend-profiles'} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mode === 'spend-profiles' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>Spend Profiles</button>
        <button type="button" onClick={() => setMode('travel-profiles')} aria-pressed={mode === 'travel-profiles'} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mode === 'travel-profiles' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>Travel Profiles</button>
        {/* What one login ID is configured with belongs beside the other
            user-scoped views, not inside the expense-group workspace. */}
        <button type="button" onClick={() => setMode('configuration')} aria-pressed={mode === 'configuration'} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mode === 'configuration' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>Configuration</button>
      </div>

      {mode === 'find-one' ? <>
      <form onSubmit={search} className="mb-3 flex max-w-3xl">
        <div className="flex w-full flex-wrap items-center rounded-md border border-input bg-card shadow-sm transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background sm:h-10 sm:flex-nowrap">
          <div className="relative h-10 w-full shrink-0 border-b border-input sm:h-full sm:w-48 sm:border-b-0 sm:border-r">
            <select
              aria-label="Search criterion"
              value={criterion}
              onChange={(event) => setCriterion(event.target.value as UserSearchCriterion)}
              className="h-full w-full appearance-none rounded-l-md bg-transparent pl-3 pr-8 text-sm text-foreground outline-none"
            >
              {criteria.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <svg className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <input
            ref={searchInputRef}
            aria-label="Search user value"
            value={value}
            onChange={(event) => updateSearchValue(event.target.value)}
            placeholder={activeCriterion.placeholder}
            className="h-10 min-w-0 flex-1 bg-transparent px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground sm:h-full"
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Clear search"
            title="Clear search"
            onClick={clearSearch}
            disabled={!canClearSearch}
            className="shrink-0 text-muted-foreground"
          >
            <XIcon size={16} aria-hidden="true" />
          </Button>
          <Button type="submit" size="sm" loading={searching} disabled={!trimmedValue} aria-label={searching ? 'Searching' : 'Search'} className="m-1 shrink-0">
            {!searching && (
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.8-3.8" strokeLinecap="round" />
              </svg>
            )}
            <span className="hidden sm:inline">{searching ? 'Searching…' : 'Search'}</span>
          </Button>
        </div>
      </form>

      {searchError && (
        <div className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">
          {searchError}
        </div>
      )}

      <ResizableDetailLayout list={
        <section aria-label="User search results" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
          {searching && response === null ? (
            <LocalSnapshotLoadingState profileName="User search" />
          ) : response === null ? (
            <EmptyPanel
              title="Search Concur users"
              message="Find Identity profiles by Login ID prefix, Employee ID, work email prefix, or UUID. Select a result to inspect local snapshots first."
            />
          ) : users.length === 0 ? (
            <EmptyPanel title="No users found" message="Try a different value or search criterion." />
          ) : (
            <>
              <div className="flex items-center gap-2 border-b bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
                {response.totalResults ?? users.length} result{(response.totalResults ?? users.length) === 1 ? '' : 's'}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
              <table className="table-fixed text-xs" style={{ width: Math.max(findColumns.totalWidth, 900) }} aria-label="User search results">
                <colgroup>{findColumns.widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
                <thead className="sticky top-0 z-20 bg-muted">
                  <tr className="border-b text-left text-muted-foreground">
                    {['Name', 'Login ID', 'Employee ID', 'Email', 'Status'].map((label, index) => <th key={label} scope="col" className="relative border-r px-3 py-2 font-medium">{label}<ColumnResizeHandle label={label} width={findColumns.widths[index]} onChange={(width) => findColumns.setWidth(index, width)} onReset={() => findColumns.resetWidth(index)} /></th>)}
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => {
                    const loadingThisProfile = profileLoading && selectedUserId === user.id;
                    const selected = selectedUserId === user.id;
                    return (
                      <tr
                        key={user.id}
                        className={`cursor-pointer border-b last:border-0 ${selected ? 'bg-primary/10' : 'hover:bg-accent/50'}`}
                        onClick={() => void showProfile(user)}
                      >
                        <td className="truncate border-r px-3 py-2 font-medium text-foreground">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(event) => { event.stopPropagation(); void showProfile(user); }}
                              disabled={loadingThisProfile}
                              aria-label={`View profile for ${displayName(user)}`}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
                            >
                              {loadingThisProfile ? (
                                <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                  <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
                                </svg>
                              ) : (
                                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" strokeLinejoin="round" />
                                  <circle cx="12" cy="12" r="3" />
                                </svg>
                              )}
                            </button>
                            <span className="truncate">{displayName(user)}</span>
                          </div>
                        </td>
                        <td className="truncate border-r px-3 py-2 text-muted-foreground">
                          {user.userName ? (
                            <button
                              type="button"
                              onClick={(event) => { event.stopPropagation(); void showProfile(user); }}
                              disabled={loadingThisProfile}
                              aria-label={`View profile for ${user.userName}`}
                              className="rounded-sm text-left font-medium text-action underline decoration-action/40 underline-offset-2 transition-colors hover:text-action/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
                            >
                              {user.userName}
                            </button>
                          ) : '—'}
                        </td>
                        <td className="truncate border-r px-3 py-2 text-muted-foreground">{employeeNumber(user)}</td>
                        <td className="truncate border-r px-3 py-2 text-muted-foreground">{primaryEmail(user.emails)}</td>
                        <td className="border-r px-3 py-2">
                          {user.active === undefined ? '—' : (
                            <Badge tone={user.active ? 'success' : 'muted'} dot>
                              {user.active ? 'Active' : 'Inactive'}
                            </Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </section>
      } detail={liveDetailPanel} label="Resize user search results and profile details" initialListPercent={60} />
      </> : mode === 'all-active' ? (
        <ActiveUsersWorkspace key={`active-users-${entityId}`} entityId={entityId} onShowProfile={showProfile} detailPanel={liveDetailPanel} selectedUserId={selectedUserId} />
      ) : mode === 'spend-profiles' ? <SpendProfilesWorkspace key={`spend-profiles-${entityId}`} entityId={entityId} /> : mode === 'configuration' ? <UserConfigurationPanel/> : <TravelProfilesWorkspace key={`travel-profiles-${entityId}`} entityId={entityId} />}
    </div>
  );
}

type ActiveSort = { key: ActiveUserSortKey; direction: 1 | -1 };
const ACTIVE_USER_COLUMNS: DisplayColumn[] = [
  { key: 'login', label: 'Login ID', group: 'identity', required: true },
  { key: 'employee', label: 'Employee ID', group: 'enterprise', required: true },
  { key: 'id', label: 'UUID', group: 'identity' },
  { key: 'name', label: 'Name', group: 'identity' },
  { key: 'firstName', label: 'First Name', group: 'identity' },
  { key: 'lastName', label: 'Last Name', group: 'identity' },
  { key: 'email', label: 'Email', group: 'identity' },
  { key: 'active', label: 'Active', group: 'identity', filterType: 'boolean' },
  { key: 'costCenter', label: 'Cost Center', group: 'enterprise' },
  { key: 'startDate', label: 'Start Date', group: 'enterprise', filterType: 'date' },
];
const ACTIVE_REQUIRED_COLUMNS = ['login', 'employee'];
const ACTIVE_STICKY_END_COLUMN = 'employee';
const ACTIVE_USER_PAGE_SIZE = 200;
const USER_ACTIVITY_OPTIONS = [{ id: 'active', label: 'Active users' }, { id: 'all', label: 'All users' }, { id: 'inactive', label: 'Inactive users' }] as const;
type UserActivityScope = typeof USER_ACTIVITY_OPTIONS[number]['id'];

interface ActiveUsersWorkspaceSession {
  summary: ActiveUsersSummary | null;
  users: IdentityUserSummary[];
  total: number;
  hasMore: boolean;
  filters: SpendFilterGroup;
  debouncedFilters: SpendFilterGroup;
  sort: ActiveSort;
  selectedSnapshotUser: IdentityUserSummary | null;
  scrollTop: number;
  source: 'latest' | 'complete';
  activityScope: UserActivityScope;
}

const activeUsersWorkspaceSessions = createEntitySessionCache<ActiveUsersWorkspaceSession>();

export function resetActiveUsersWorkspaceSessions(): void {
  activeUsersWorkspaceSessions.clear();
}

function ActiveUsersWorkspace({
  entityId, onShowProfile, detailPanel, selectedUserId,
}: {
  entityId: string;
  onShowProfile: (user: IdentityUserSummary) => Promise<void>;
  detailPanel: ReactNode;
  selectedUserId: string | null;
}) {
  const [cached] = useState(() => activeUsersWorkspaceSessions.get(entityId));
  const [summary, setSummary] = useState<ActiveUsersSummary | null>(cached?.summary ?? null);
  const [users, setUsers] = useState<IdentityUserSummary[]>(cached?.users ?? []);
  const [total, setTotal] = useState(cached?.total ?? 0);
  const [hasMore, setHasMore] = useState(cached?.hasMore ?? false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(!cached);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ActiveUsersProgress | null>(null);
  const [browseProgress, setBrowseProgress] = useState<ActiveUsersBrowseProgress | null>(null);
  const [provisional, setProvisional] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<SpendFilterGroup>(cached?.filters ?? emptyFilters());
  const [appliedFilters, setAppliedFilters] = useState<SpendFilterGroup>(cached?.debouncedFilters ?? emptyFilters());
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => ACTIVE_USER_COLUMNS.filter((column) => column.key !== 'id' && column.key !== 'costCenter' && column.key !== 'startDate').map((column) => column.key));
  const activeWidths = useKeyedColumnWidths();
  const [sort, setSort] = useState<ActiveSort>(cached?.sort ?? { key: 'name', direction: 1 });
  const [selectedSnapshotUser, setSelectedSnapshotUser] = useState<IdentityUserSummary | null>(cached?.selectedSnapshotUser ?? null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [source, setSource] = useState<'latest' | 'complete'>(cached?.source ?? 'latest');
  const [activityScope, setActivityScope] = useState<UserActivityScope>(cached?.activityScope ?? 'active');
  const querySequence = useRef(0);
  const viewableCountRef = useRef(0);
  const loadMorePending = useRef(false);
  const loadMoreRef = useRef<() => void>(() => undefined);
  const reuseCachedRows = useRef(Boolean(cached));
  const virtualRows = useVirtualTableRows({
    rowCount: users.length,
    headerHeight: 33,
    initialScrollTop: cached?.scrollTop ?? 0,
    onNearEnd: () => loadMoreRef.current(),
  });
  const effectiveFilters = useMemo<SpendFilterGroup>(() => {
    if (activityScope === 'all') return appliedFilters;
    const condition: SpendFilterGroup['items'][number] = { id: 'activity-status', kind: 'condition', field: 'active', operator: 'eq', value: activityScope === 'active' ? 'true' : 'false' };
    return appliedFilters.logic === 'and' ? { ...appliedFilters, items: [...appliedFilters.items, condition] } : { id: 'activity-scope', kind: 'group', logic: 'and', items: [appliedFilters, condition] };
  }, [activityScope, appliedFilters]);

  useEffect(() => {
    let current = true;
    void getActiveUsersSummary()
      .then((result) => {
        if (!current) return;
        setSummary(result);
        if (result?.generation && result.browseIndexState) setBrowseProgress({
          state: result.browseIndexState,
          sourceGeneration: result.generation,
          browseGeneration: result.browseGeneration,
          phase: result.browseIndexPhase as ActiveUsersBrowseProgress['phase'],
          percent: result.browseIndexPercent ?? 0,
          error: result.browseIndexError,
        });
      })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); })
    return () => { current = false; };
  }, []);


  useEffect(() => {
    let current = true;
    const sequence = ++querySequence.current;
    if (reuseCachedRows.current) {
      reuseCachedRows.current = false;
      setLoadingSnapshot(false);
      return () => { current = false; };
    }
    setUsers([]);
    setTotal(0);
    setLoadingSnapshot(true);
    setLoadingMore(false);
    loadMorePending.current = false;
    setError(null);
    void queryActiveUsersLocal({
      offset: 0,
      limit: ACTIVE_USER_PAGE_SIZE,
      filters: effectiveFilters,
      sortBy: sort.key,
      sortDir: sort.direction === 1 ? 'asc' : 'desc',
      source,
    }).then((result) => {
      if (!current || sequence !== querySequence.current) return;
      setUsers(result?.users ?? []);
      setTotal(result?.total ?? 0);
      setHasMore(result?.hasMore ?? false);
      setProvisional(result?.provisional === true);
      setSelectedSnapshotUser((currentUser) => result?.users.find((user) => user.id === currentUser?.id) ?? result?.users[0] ?? null);
      virtualRows.resetScroll();
    }).catch((reason: unknown) => {
      if (current && sequence === querySequence.current) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (current && sequence === querySequence.current) setLoadingSnapshot(false);
    });
    return () => { current = false; };
  }, [effectiveFilters, reloadVersion, sort, source]);

  useEffect(() => {
    if (!provisional && browseProgress?.state !== 'running') return;
    let current = true;
    const poll = async () => {
      try {
        const next = await getActiveUsersBrowseProgress();
        if (!current) return;
        setBrowseProgress(next);
        if (next.state === 'complete') {
          setProvisional(false);
          setReloadVersion((version) => version + 1);
        }
      } catch {
        /* The provisional rows stay usable while a status request is unavailable. */
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 1000);
    return () => { current = false; window.clearInterval(timer); };
  }, [browseProgress?.state, provisional]);

  useEffect(() => {
    activeUsersWorkspaceSessions.set(entityId, {
      summary, users, total, hasMore, filters, debouncedFilters: appliedFilters, sort, selectedSnapshotUser, scrollTop: virtualRows.scrollTop, source, activityScope,
    });
  }, [activityScope, appliedFilters, entityId, filters, hasMore, selectedSnapshotUser, sort, source, summary, total, users, virtualRows.scrollTop]);

  useEffect(() => {
    if (!cached?.scrollTop) return;
    const timer = window.setTimeout(() => {
      if (virtualRows.scrollRef.current) virtualRows.scrollRef.current.scrollTop = cached.scrollTop;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [cached, virtualRows.scrollRef]);

  useEffect(() => {
    let current = true;
    void getActiveUsersProgress()
      .then((result) => {
        if (!current) return;
        setProgress(result);
        viewableCountRef.current = result.viewableCount ?? 0;
        if ((result.viewableCount ?? 0) > 0 && result.state !== 'complete') setReloadVersion((version) => version + 1);
        if (result.state === 'running' || result.state === 'retrying' || result.state === 'finalizing') setRefreshing(true);
      })
      .catch(() => { /* Snapshot browsing remains available if progress status cannot be read. */ });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!refreshing) return;
    let current = true;
    const poll = async () => {
      try {
        const result = await getActiveUsersProgress();
        if (!current) return;
        setProgress(result);
        const viewableCount = result.viewableCount ?? 0;
        if (source === 'latest' && viewableCount > 0 && viewableCount !== viewableCountRef.current) setReloadVersion((version) => version + 1);
        viewableCountRef.current = viewableCount;
        if (result.state === 'complete') {
          const latest = await getActiveUsersSummary();
          if (!current) return;
          setSummary(latest);
          setReloadVersion((version) => version + 1);
          setRefreshing(false);
        } else if (result.state === 'paused' || result.state === 'restart-required') {
          setError(result.error ?? 'Active user retrieval failed.');
          setRefreshing(false);
        }
      } catch {
        // The refresh request still owns the final success/error result. A
        // transient progress polling failure must not cancel that request.
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 500);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [refreshing, source]);

  const retrieve = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setSource('latest');
    setError(null);
    try {
      const next = await refreshActiveUsersSnapshot();
      setProgress(next);
      if (next.state === 'complete') { setSummary(await getActiveUsersSummary()); setReloadVersion((version) => version + 1); setRefreshing(false); }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setRefreshing(false);
    }
  };

  const resume = async () => {
    setRefreshing(true); setSource('latest'); setError(null);
    try { const next = await resumeActiveUsersSnapshot(); setProgress(next); if (next.state === 'complete') { setSummary(await getActiveUsersSummary()); setReloadVersion((version) => version + 1); setRefreshing(false); } }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setRefreshing(false); }
  };

  const restart = async () => {
    setRefreshing(true); setSource('latest'); setError(null);
    try { const next = await restartActiveUsersSnapshot(); setProgress(next); if (next.state === 'complete') { setSummary(await getActiveUsersSummary()); setReloadVersion((version) => version + 1); setRefreshing(false); } }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setRefreshing(false); }
  };

  const changeSort = (key: ActiveUserSortKey) => setSort((current) => ({
    key,
    direction: current.key === key ? (current.direction === 1 ? -1 : 1) : 1,
  }));

  const resumeBrowseIndex = async () => {
    setError(null);
    try {
      const next = await resumeActiveUsersBrowseIndex();
      setBrowseProgress(next);
      setProvisional(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const loadMore = async () => {
    if (!hasMore || loadMorePending.current || loadingSnapshot) return;
    const sequence = querySequence.current;
    loadMorePending.current = true;
    setLoadingMore(true);
    try {
      const result = await queryActiveUsersLocal({
        offset: users.length,
        limit: ACTIVE_USER_PAGE_SIZE,
        filters: effectiveFilters,
        sortBy: sort.key,
        sortDir: sort.direction === 1 ? 'asc' : 'desc',
        source,
      });
      if (sequence !== querySequence.current || !result) return;
      setUsers((current) => [...current, ...result.users]);
      setTotal(result.total);
      setHasMore(result.hasMore);
    } catch (reason) {
      if (sequence === querySequence.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      loadMorePending.current = false;
      if (sequence === querySequence.current) setLoadingMore(false);
    }
  };

  loadMoreRef.current = () => { void loadMore(); };

  const exportCsv = async () => {
    if (!summary || exporting) return;
    setExporting(true);
    setError(null);
    try {
      await downloadActiveUsersCsv({ filters: effectiveFilters, sortBy: sort.key, sortDir: sort.direction === 1 ? 'asc' : 'desc', columns: visibleKeys, source });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setExporting(false);
    }
  };

  const activeColumns = ACTIVE_USER_COLUMNS.filter((column) => visibleKeys.includes(column.key));
  const widths = activeColumns.map((column) => activeWidths.widths[column.key] ?? activeUserColumnWidth(column.key));
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  const requiredLeft = ACTIVE_REQUIRED_COLUMNS.reduce<Record<string, number>>((positions, key, index) => {
    positions[key] = ACTIVE_REQUIRED_COLUMNS.slice(0, index).reduce((sum, preceding) => sum + (activeWidths.widths[preceding] ?? activeUserColumnWidth(preceding)), 0);
    return positions;
  }, {});
  const conditionCount = countConditions(cleanFilters(filters));
  const groupCount = countGroups(cleanFilters(filters));
  const hasIncompleteJob = Boolean(progress && progress.state !== 'idle' && progress.state !== 'complete');

  const visibleUsers = users.slice(virtualRows.range.start, virtualRows.range.end);
  const incomplete = source === 'latest' && Boolean(progress && progress.state !== 'idle' && progress.state !== 'complete' && (progress.viewableCount ?? 0) > 0);
  const browseIndexBuilding = provisional || browseProgress?.state === 'running' || browseProgress?.state === 'paused' || browseProgress?.state === 'failed';

  const list = (
    <section aria-label="User Profiles" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-3">
        <Button type="button" size="sm" loading={refreshing} disabled={hasIncompleteJob} onClick={() => void retrieve()}>{refreshing ? 'Retrieving…' : 'Retrieve All'}</Button>
        {progress?.state === 'paused' ? <Button type="button" size="sm" onClick={() => void resume()}>Resume</Button> : null}
        {progress?.state === 'paused' || progress?.state === 'restart-required' ? <Button type="button" size="sm" variant="outline" onClick={() => void restart()}>Restart retrieval</Button> : null}
        <Button type="button" size="sm" variant="outline" loading={exporting} disabled={!summary || total === 0 || incomplete || browseIndexBuilding} onClick={() => void exportCsv()}>{exporting ? 'Exporting…' : 'Export CSV'}</Button>
        {progress && progress.state !== 'complete' && (progress.viewableCount ?? 0) > 0 ? <div className="inline-flex rounded-md border bg-background p-0.5 text-[11px]">
          <button type="button" className={`rounded px-2 py-1 ${source === 'latest' ? 'bg-primary text-primary-foreground' : ''}`} onClick={() => setSource('latest')}>Incomplete retrieval</button>
          {summary ? <button type="button" className={`rounded px-2 py-1 ${source === 'complete' ? 'bg-primary text-primary-foreground' : ''}`} onClick={() => setSource('complete')}>Last complete snapshot</button> : null}
        </div> : null}
        {summary ? <>
          <span className="whitespace-nowrap text-[11px] text-muted-foreground">{summary.count.toLocaleString()} local user profiles · {formatSnapshotDate(summary.retrievedAt)}</span>
          <span role="status" className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-medium text-emerald-700"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Snapshot ready</span>
        </> : <span className="whitespace-nowrap text-[11px] text-muted-foreground">No local snapshot</span>}
        <div className="inline-flex rounded-md border bg-background p-0.5 text-[11px]" aria-label="User activity scope">
          {USER_ACTIVITY_OPTIONS.map((option) => <button key={option.id} type="button" className={`rounded px-2 py-1 ${activityScope === option.id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`} onClick={() => setActivityScope(option.id)}>{option.label}</button>)}
        </div>
        <div className="relative ml-auto flex gap-2">
          <Button size="sm" variant="outline" disabled={browseIndexBuilding} onClick={() => setFiltersOpen((open) => !open)}>{filtersOpen ? 'Collapse filters' : 'Edit filters'}</Button>
          <Button size="sm" variant="outline" onClick={() => setColumnsOpen((open) => !open)}>Manage columns</Button>
          {columnsOpen ? <ColumnChooser columns={ACTIVE_USER_COLUMNS} visibleKeys={visibleKeys} onChange={setVisibleKeys} onClose={() => setColumnsOpen(false)} label="Manage User Profile columns" /> : null}
        </div>
      </div>
      <div className="border-b bg-muted/10 px-3 py-2.5">
        {browseIndexBuilding ? <div className="flex min-h-7 items-center text-xs text-muted-foreground">Filtering becomes available when the fast local browse index is ready.</div> : filtersOpen ? <FilterGroupEditor root={filters} group={filters} fields={ACTIVE_USER_COLUMNS} depth={0} onChange={setFilters} onSearch={() => setAppliedFilters(cleanFilters(filters))} searchDisabled={browseIndexBuilding} /> : <div className="flex min-h-7 items-center gap-2 text-xs"><span className="font-medium text-muted-foreground">Filter</span><span className="rounded-md border bg-background px-2 py-1 font-mono text-[11px]">{filterExpression(appliedFilters) || 'No conditions'}</span></div>}
        <div className="mt-2 flex items-center gap-3 border-t pt-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate font-mono">{filterExpression(cleanFilters(filters)) || 'Add conditions to filter any available User Profile field.'}</span>
          <span>{conditionCount} condition{conditionCount === 1 ? '' : 's'} · {groupCount} group{groupCount === 1 ? '' : 's'} · {total.toLocaleString()} matches</span>
          {filters.items.length ? <button type="button" className="font-medium text-action hover:underline" onClick={() => { setFilters(emptyFilters()); setAppliedFilters(emptyFilters()); }}>Clear all</button> : null}
        </div>
      </div>
      {progress && progress.state !== 'idle' && progress.state !== 'complete' && <ActiveUsersProgressPanel progress={progress} />}
      {browseIndexBuilding && !incomplete ? <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs" role="status">
        <span className="font-medium">Preparing fast local browsing</span>
        <span className="text-blue-800">Showing an immediate unsorted preview. Correct ordering will appear automatically · {browseProgress?.percent ?? 0}%{browseProgress?.currentField ? ` · ${browseProgress.currentField}` : ''}</span>
        {browseProgress?.state === 'paused' || browseProgress?.state === 'failed' ? <Button type="button" size="sm" variant="outline" onClick={() => void resumeBrowseIndex()}>Resume local indexing</Button> : null}
        {browseProgress?.error ? <span className="w-full text-destructive">{browseProgress.error}</span> : null}
      </div> : null}
      {incomplete ? <div className="border-b border-warning/30 bg-warning/5 px-3 py-2 text-xs" role="status">Incomplete data — showing {(progress?.viewableCount ?? 0).toLocaleString()} searchable profiles from {(progress?.downloadedCount ?? progress?.retrievedCount ?? 0).toLocaleString()} downloaded so far. Filters and sorting apply only to these rows; export is disabled.</div> : null}
      {error && error !== progress?.error && <div className="m-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">{error}</div>}
      {loadingSnapshot ? (
        <LocalSnapshotLoadingState profileName="User Profiles" />
      ) : !summary && !incomplete ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
          <h2 className="text-sm font-semibold">Build the User Profiles snapshot</h2>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">Retrieve every active Identity profile. The complete User Profiles snapshot is saved in this entity’s data folder for filtered browsing and export.</p>
        </div>
      ) : (
        <>
        <div className="flex items-center gap-2 border-b bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
          {(['identity', 'enterprise'] as const).map((group) => {
            const groupColumns = ACTIVE_USER_COLUMNS.filter((column) => column.group === group);
            const allVisible = groupColumns.every((column) => visibleKeys.includes(column.key));
            return <button key={group} type="button" className={`rounded px-1.5 py-0.5 font-medium ${allVisible ? 'bg-action/10 text-action' : 'hover:bg-muted'}`} onClick={() => setVisibleKeys((current) => {
              const keys = new Set(groupColumns.map((column) => column.key));
              return allVisible ? current.filter((key) => !keys.has(key) || ACTIVE_REQUIRED_COLUMNS.includes(key)) : [...new Set([...current, ...keys])];
            })}>{group === 'identity' ? 'Identity' : 'Enterprise'} {activeColumns.filter((column) => column.group === group).length}</button>;
          })}
          <span>{activeColumns.length} of {ACTIVE_USER_COLUMNS.length} columns visible</span>
          <span className="ml-auto">Login ID and Employee ID stay visible</span>
        </div>
        <div
          ref={virtualRows.scrollRef}
          aria-label="User Profiles result list"
          className="min-h-0 flex-1 overflow-auto"
          onScroll={virtualRows.onScroll}
        >
          <table className="table-fixed text-xs" style={{ width: Math.max(totalWidth, 900) }} aria-label="User Profiles">
            <colgroup>{activeColumns.map((column, index) => <col key={column.key} style={{ width: widths[index] }} />)}</colgroup>
            <thead className="sticky top-0 z-30 bg-muted">
              <tr className="border-b text-left text-muted-foreground">
                {activeColumns.map((column, index) => (
                  <th key={column.key} scope="col" className={`relative border-r px-3 py-2 font-medium ${column.required ? 'sticky z-40 bg-muted' : ''} ${column.key === ACTIVE_STICKY_END_COLUMN ? 'sticky-column-boundary' : ''}`} style={column.required ? { left: requiredLeft[column.key] } : undefined}>
                    <button type="button" disabled={browseIndexBuilding} onClick={() => changeSort(column.key as ActiveUserSortKey)} className="inline-flex items-center gap-1 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60">{column.label}<SortMark active={sort.key === column.key} direction={sort.direction} /></button>
                    <ColumnResizeHandle label={column.label} width={widths[index]} onChange={(width) => activeWidths.setWidth(column.key, width)} onReset={() => activeWidths.resetWidth(column.key)} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {virtualRows.range.topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: virtualRows.range.topSpacerHeight }}><td colSpan={activeColumns.length} /></tr>}
              {visibleUsers.map((user) => {
                const enterprise = user[ENTERPRISE_USER_SCHEMA];
                const selected = (selectedUserId ?? selectedSnapshotUser?.id) === user.id;
                return (
                  <tr key={user.id} style={{ height: VIRTUAL_TABLE_ROW_HEIGHT }} className={`cursor-pointer border-b last:border-0 ${selected ? 'bg-accent' : 'hover:bg-accent/50'}`} onClick={() => { setSelectedSnapshotUser(user); void onShowProfile(user); }}>
                    {activeColumns.map((column) => <td key={column.key} className={`truncate border-r px-3 py-2.5 ${column.required ? `sticky z-10 ${selected ? 'bg-accent' : 'bg-card'} font-mono text-[11px] text-primary` : 'text-muted-foreground'} ${column.key === ACTIVE_STICKY_END_COLUMN ? 'sticky-column-boundary' : ''}`} style={column.required ? { left: requiredLeft[column.key] } : undefined}>{activeUserCell(user, column.key, enterprise)}</td>)}
                  </tr>
                );
              })}
              {virtualRows.range.bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: virtualRows.range.bottomSpacerHeight }}><td colSpan={activeColumns.length} /></tr>}
              {loadingMore && <tr><td colSpan={activeColumns.length} className="px-3 py-3 text-center text-xs text-muted-foreground">Loading more users…</td></tr>}
            </tbody>
          </table>
        </div>
        </>
      )}
    </section>
  );

  const detail = selectedUserId ? detailPanel : <SnapshotProfilePanel user={selectedSnapshotUser} />;
  return <ResizableDetailLayout list={list} detail={detail} label="Resize active user results and profile details" initialListPercent={60} />;
}

function activeUserColumnWidth(key: string): number {
  if (key === 'id') return 220;
  if (key === 'login' || key === 'email') return 230;
  if (key === 'employee') return 150;
  if (key === 'name') return 180;
  return 145;
}

function activeUserCell(user: IdentityUserSummary, key: string, enterprise: IdentityUserSummary[typeof ENTERPRISE_USER_SCHEMA]): string {
  switch (key) {
    case 'id': return user.id;
    case 'name': return displayName(user);
    case 'firstName': return user.name?.givenName ?? '—';
    case 'lastName': return user.name?.familyName ?? '—';
    case 'login': return user.userName ?? '—';
    case 'employee': return enterprise?.employeeNumber ?? '—';
    case 'email': return primaryEmail(user.emails);
    case 'active': return user.active === undefined ? '—' : user.active ? 'Active' : 'Inactive';
    case 'costCenter': return enterprise?.costCenter ?? '—';
    case 'startDate': return enterprise?.startDate ?? '—';
    default: return '—';
  }
}

function ActiveUsersProgressPanel({ progress }: { progress: ActiveUsersProgress }) {
  const complete = progress.state === 'complete';
  const failed = progress.state === 'paused' || progress.state === 'restart-required';
  const knownTotal = progress.totalResults !== null;
  const phaseLabel = progress.phase === 'validating' ? 'Validating saved pages' : progress.phase === 'indexing' ? 'Preparing local indexes' : progress.phase === 'browse-index' ? 'Preparing fast local browsing' : progress.phase === 'committing' ? 'Committing snapshot' : 'Downloading profiles';
  const status = failed ? (progress.state === 'restart-required' ? 'Restart required' : 'Retrieval paused') : complete ? 'Snapshot complete' : progress.state === 'retrying' ? 'Retrying retrieval' : phaseLabel;
  const count = knownTotal
    ? `${progress.retrievedCount.toLocaleString()} of ${progress.totalResults!.toLocaleString()} profiles`
    : `${progress.retrievedCount.toLocaleString()} profiles retrieved`;
  const details = [
    progress.pageCount ? `Page ${progress.pageCount}` : null,
    progress.startIndex !== null ? `Start index ${progress.startIndex.toLocaleString()}` : null,
    `${progress.itemsPerPage} per request`,
    progress.viewableCount !== undefined ? `${progress.viewableCount.toLocaleString()} searchable` : null,
    progress.retryAttempt ? `Retry ${progress.retryAttempt}` : null,
    progress.lastCheckpointAt ? `Last checkpoint ${formatSnapshotDate(progress.lastCheckpointAt)}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className={`border-b px-3 py-2.5 ${failed ? 'bg-destructive/5' : complete ? 'bg-success/5' : 'bg-muted/30'}`} role="status" aria-live="polite">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
        <div className="min-w-0">
          <span className={`font-semibold ${failed ? 'text-destructive' : complete ? 'text-success' : 'text-primary'}`}>{status}</span>
          <span className="ml-2 text-muted-foreground">{count}{details ? ` · ${details}` : ''}</span>
        </div>
        <span className={`shrink-0 font-semibold tabular-nums ${failed ? 'text-destructive' : complete ? 'text-success' : 'text-primary'}`}>{progress.state === 'finalizing' ? `${progress.phasePercent ?? 0}% prepared` : knownTotal || complete ? `${progress.percent}% downloaded` : 'In progress'}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-label="Active user retrieval progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={knownTotal || complete ? progress.percent : undefined} role="progressbar">
        <div
          className={`h-full rounded-full origin-left transition-transform duration-200 motion-reduce:transition-none ${failed ? 'bg-destructive' : complete ? 'bg-success' : 'bg-primary'}`}
          style={{ transform: `scaleX(${knownTotal || complete ? progress.percent / 100 : 0})` }}
        />
      </div>
      {progress.state === 'finalizing' ? <div className="mt-1.5"><div className="mb-1 text-[10px] text-muted-foreground">Download 100% · {phaseLabel} {progress.phasePercent ?? 0}%</div><div role="progressbar" aria-label="Active user snapshot preparation progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.phasePercent ?? 0} className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full origin-left bg-primary transition-transform motion-reduce:transition-none" style={{ transform: `scaleX(${(progress.phasePercent ?? 0) / 100})` }} /></div></div> : null}
      {failed && progress.error ? <p className="mt-1.5 text-[11px] text-destructive">{progress.error}</p> : null}
    </div>
  );
}

function SnapshotProfilePanel({ user }: { user: IdentityUserSummary | null }) {
  if (!user) {
    return <ProfilePanel profile={null} spendProfile={null} travelProfile={null} loading={false} spendLoading={false} travelLoading={false} error={null} spendError={null} travelError={null} onRefresh={async () => undefined} refreshing={false} selectedUserId={null} />;
  }
  const enterprise = user[ENTERPRISE_USER_SCHEMA];
  return (
    <aside aria-label="User profile details" className={profileDetailsPanelClass}>
      <ProfileDetailsHeader
        name={displayName(user)}
        recordId={user.id}
        identifiers={[{ label: 'Login ID', value: user.userName, mono: true }]}
        employeeId={enterprise?.employeeNumber}
        startDate={enterprise?.startDate}
        terminationDate={enterprise?.terminationDate}
        caption="Stored locally · select a row to inspect the matching profile snapshots"
        action={<UserReportsButton loginId={user.userName} />}
      />
      <div className="space-y-2.5 p-3">
        <ProfileDetailSection title="Identity snapshot">
          <ProfileDetailField label="Login ID" value={user.userName} mono />
          <ProfileDetailField label="Display name" value={user.displayName ?? user.name?.formatted} />
          <ProfileDetailField label="Email" value={primaryEmail(user.emails)} />
        </ProfileDetailSection>
        <ProfileDetailSection title="Enterprise snapshot">
          <ProfileDetailField label="Cost center" value={enterprise?.costCenter} />
        </ProfileDetailSection>
      </div>
    </aside>
  );
}

function SortMark({ active, direction }: { active: boolean; direction: 1 | -1 }) {
  return <span aria-hidden="true" className={active ? 'text-action' : 'text-muted-foreground/50'}>{active ? (direction === 1 ? '↑' : '↓') : '↕'}</span>;
}

function formatSnapshotDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function ProfilePanel({
  profile,
  spendProfile,
  travelProfile,
  loading,
  spendLoading,
  travelLoading,
  error,
  spendError,
  travelError,
  onRefresh,
  refreshing,
  selectedUserId,
}: {
  profile: IdentityUserProfile | null;
  spendProfile: SpendUserProfile | null;
  travelProfile: TravelUserProfile | null;
  loading: boolean;
  spendLoading: boolean;
  travelLoading: boolean;
  error: string | null;
  spendError: string | null;
  travelError: string | null;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
  selectedUserId: string | null;
}) {
  const showProfile = !loading && !error && profile?.id === selectedUserId;
  return (
    <aside aria-label="User profile details" aria-busy={loading} className={`${profileDetailsPanelClass} ${showProfile ? '' : 'flex items-center justify-center px-6 text-center'}`}>
      {loading ? <ProfileDetailsStateContent title="Loading profile…" description="Retrieving Identity and Spend Profile details." /> : null}
      {error ? <div className="w-full rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">{error}</div> : null}
      {!loading && !error && !showProfile ? <ProfileDetailsStateContent title="No profile selected" description={selectedUserId ? 'Select the user again to retry.' : 'Choose a user from the search results to inspect the full Identity profile.'} /> : null}
      {showProfile ? (
        <ProfileDetails
          profile={profile}
          spendProfile={spendProfile?.id === selectedUserId ? spendProfile : null}
          travelProfile={travelProfile?.id === selectedUserId ? travelProfile : null}
          spendLoading={spendLoading}
          spendError={spendError}
          travelLoading={travelLoading}
          travelError={travelError}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      ) : null}
    </aside>
  );
}

function ProfileDetails({
  profile,
  spendProfile,
  travelProfile,
  spendLoading,
  spendError,
  travelLoading,
  travelError,
  onRefresh,
  refreshing,
}: {
  profile: IdentityUserProfile;
  spendProfile: SpendUserProfile | null;
  travelProfile: TravelUserProfile | null;
  spendLoading: boolean;
  spendError: string | null;
  travelLoading: boolean;
  travelError: string | null;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}) {
  const enterprise = profile[ENTERPRISE_USER_SCHEMA];
  const profileRecord = profile as unknown as Record<string, unknown>;
  const identityFields = Object.fromEntries(Object.entries(profileRecord).filter(([key]) => key !== 'schemas' && key !== 'meta' && !key.startsWith('urn:')));
  const otherIdentitySchemas = Object.entries(profileRecord).filter(([key, value]) => key.startsWith('urn:') && key !== ENTERPRISE_USER_SCHEMA && value && typeof value === 'object' && !Array.isArray(value));
  return (
    <>
      <ProfileDetailsHeader
        name={displayName(profile)}
        recordId={profile.id}
        identifiers={[{ label: 'Login ID', value: profile.userName, mono: true }]}
        employeeId={enterprise?.employeeNumber}
        startDate={enterprise?.startDate}
        terminationDate={enterprise?.terminationDate}
        status="Profile loaded"
        caption="Identity and Spend information for the selected user"
        lastModified={profile.meta?.lastModified}
        action={<>
          <UserReportsButton loginId={profile.userName} />
          <Button type="button" size="sm" variant="outline" loading={refreshing} onClick={() => void onRefresh()} aria-label="Refresh profile data">{refreshing ? 'Refreshing…' : 'Refresh'}</Button>
        </>}
      />
      <div className="space-y-2.5 p-3">
        <ProfileDetailSection title="Identity">
          <ProfileSchemaTable label="Identity schema fields" value={identityFields} />
        </ProfileDetailSection>
        {enterprise ? <ProfileDetailSection title="Enterprise"><ProfileSchemaTable label="Enterprise schema fields" value={enterprise} excludedKeys={['employeeNumber', 'startDate']} /></ProfileDetailSection> : null}
        {otherIdentitySchemas.map(([schema, value]) => (
          <ProfileDetailSection key={schema} title={identitySchemaLabel(schema)}>
            <ProfileSchemaTable label={`${identitySchemaLabel(schema)} fields`} value={value} />
          </ProfileDetailSection>
        ))}
      <SpendProfileDetailSections profile={spendProfile} loading={spendLoading} error={spendError} />
        <TravelProfileDetailSections profile={travelProfile} loading={travelLoading} error={travelError} />
      </div>
    </>
  );
}

function identitySchemaLabel(schema: string): string {
  const parts = schema.split(':');
  const name = parts[parts.length - 1] || schema;
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (character) => character.toUpperCase());
}

function displayName(user: IdentityUserSummary): string {
  const name = user.displayName ?? user.name?.formatted ?? [user.name?.givenName, user.name?.familyName].filter(Boolean).join(' ');
  return name || user.userName || 'Unknown user';
}

function employeeNumber(user: IdentityUserSummary): string {
  return user[ENTERPRISE_USER_SCHEMA]?.employeeNumber ?? '—';
}

function primaryEmail(emails?: IdentityEmail[]): string {
  return emails?.find((email) => email.type === 'work')?.value ?? emails?.[0]?.value ?? '—';
}
