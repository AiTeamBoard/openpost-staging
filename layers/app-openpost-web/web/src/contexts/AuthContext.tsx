import React, { createContext, useContext, useCallback, ReactNode } from "react";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  timezone: string;
  language: string;
}

interface AuthContextType {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
};

// The authenticated user is resolved server-side (from the httpOnly cookie) and
// passed in as a prop. Logout posts to the server endpoint which clears the
// cookie and redirects, so there is no client-side token handling anymore.
export const AuthProvider = ({
  user,
  children,
}: {
  user: AuthUser | null;
  children: ReactNode;
}) => {
  const logout = useCallback(() => {
    if (typeof document === "undefined") {
      return;
    }

    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/auth/logout";
    document.body.appendChild(form);
    form.submit();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user),
        isAuthLoading: false,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
