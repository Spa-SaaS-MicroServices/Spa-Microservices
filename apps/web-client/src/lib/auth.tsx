import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { apiBaseUrl } from './config';
import { createSession } from './session';
export const portal = 'CUSTOMER' as 'ADMIN' | 'CUSTOMER';
export const session = createSession(apiBaseUrl, portal, fetch.bind(window), sessionStorage);
const AuthContext = createContext({ loading: true, error: '' });
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ loading: true, error: '' });
  useEffect(() => {
    let active = true;
    session
      .restore()
      .then(() => {
        if (active) setState({ loading: false, error: '' });
      })
      .catch((error) => {
        if (active) setState({ loading: false, error: error.status === 401 ? '' : error.message });
      });
    return () => {
      active = false;
    };
  }, []);
  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}
export function useAuth() {
  const user = useSyncExternalStore(session.subscribe, session.snapshot);
  return { user, ...useContext(AuthContext) };
}
export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
export { safeReturnTo } from './navigation';
