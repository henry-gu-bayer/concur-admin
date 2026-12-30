import { CoinsIcon, DownloadSimpleIcon, FileMagnifyingGlassIcon, GlobeIcon, IdentificationCardIcon, ListChecksIcon, ListDashesIcon, MapPinIcon, ReceiptIcon, SlidersHorizontalIcon, StackIcon, UserIcon } from '../components/ui/icons';

const iconProps = { size: 20, 'aria-hidden': true } as const;

/** Each feature uses the same icon in the directory and sidebar. */
export const icons = {
  lists: <StackIcon {...iconProps} />,
  forms: <IdentificationCardIcon {...iconProps} />,
  'expense-config': <CoinsIcon {...iconProps} />,
  'configuration-export': <DownloadSimpleIcon {...iconProps} />,
  locations: <MapPinIcon {...iconProps} />,
  localities: <GlobeIcon {...iconProps} />,
  reports: <ReceiptIcon {...iconProps} />,
  'report-batch': <ListChecksIcon {...iconProps} />,
  users: <UserIcon {...iconProps} />,
  'sae-check': <FileMagnifyingGlassIcon {...iconProps} />,
  'api-logs': <ListDashesIcon {...iconProps} />,
  settings: <SlidersHorizontalIcon {...iconProps} />,
};
