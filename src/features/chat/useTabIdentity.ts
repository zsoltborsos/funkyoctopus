import { useSyncExternalStore } from 'react';
import { useService } from '@core/container/useService.ts';
import { TAB_IDENTITY, type TabIdentity, type TabIdentityView } from './tab-identity.ts';

/** The shown tab's identity (engine, folder, a pick in flight) and its `pick`; re-renders when it changes. */
export function useTabIdentity(): TabIdentityView & { pick: TabIdentity['pick'] } {
  const tab = useService(TAB_IDENTITY);
  const view = useSyncExternalStore(tab.subscribe, tab.get);
  return { ...view, pick: tab.pick };
}
