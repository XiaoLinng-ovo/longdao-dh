import { createContext, useContext, useMemo, useState, type PropsWithChildren } from 'react';
import type { Role } from './roles';

export interface RoleContextValue {
  role: Role;
  setRole: (role: Role) => void;
}

const RoleContext = createContext<RoleContextValue | null>(null);

export function RoleProvider({ children, initialRole = 'brand_operator' }: PropsWithChildren<{ initialRole?: Role }>) {
  const [role, setRole] = useState<Role>(initialRole);
  const value = useMemo(() => ({ role, setRole }), [role]);
  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>;
}

export function useRole(): RoleContextValue {
  const value = useContext(RoleContext);
  if (!value) throw new Error('useRole must be used within a RoleProvider');
  return value;
}
