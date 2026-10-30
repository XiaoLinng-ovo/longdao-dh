import { OperationProgress } from '../components/OperationProgress';
import { Suspense } from 'react';
import { RuntimeSettingsProvider } from './providers/runtime-settings';
import { PlatformStateProvider } from './usePlatformState';
import { PlatformDataProvider } from '../services/data/platform-data-provider';
import { WorkspaceSessionSync } from '../services/data/workspace-session-sync';
import { PlatformRouter } from './router';

export default function AuthenticatedApp() {
  return <RuntimeSettingsProvider><PlatformStateProvider><PlatformDataProvider><WorkspaceSessionSync /><Suspense fallback={<div className="state-page"><OperationProgress title="正在加载页面" /></div>}><PlatformRouter /></Suspense></PlatformDataProvider></PlatformStateProvider></RuntimeSettingsProvider>;
}
