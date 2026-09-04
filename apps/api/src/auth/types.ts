export type AuthUser = {
  id: string;
  organizationId: string;
  username: string;
  email: string | null;
  displayName: string;
  status: 'active' | 'disabled' | 'pending';
  organizationName: string;
  roles: string[];
};

export type AuthSession = {
  id: string;
  user: AuthUser;
  expiresAt: string;
};

export type LoginRequest = {
  username?: unknown;
  password?: unknown;
  organizationId?: unknown;
};

export type AuthErrorCode =
  | 'AUTH_INVALID_REQUEST'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_REQUIRED'
  | 'DATABASE_UNAVAILABLE';
