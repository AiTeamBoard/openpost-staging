import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Send } from "lucide-react";

interface LoginPageProps {
  error?: string | null;
  /** The page the visitor was sent here from; the form returns them to it. */
  next?: string | null;
}

// Login is a classic server-handled form: it POSTs to /auth/login, which sets
// the httpOnly auth cookie and redirects. On failure the controller re-renders
// this page with an `error` prop.
const Login = ({ error, next }: LoginPageProps) => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  const isDisabled = !email.trim() || !password.trim();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="w-full max-w-sm mx-auto px-6">
        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 mb-2">
            <Send className="h-7 w-7 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight text-foreground">OpenPost</h1>
          </div>
          <p className="text-sm text-muted-foreground">Войдите, чтобы управлять публикациями</p>
        </div>
        <form
          method="POST"
          action="/auth/login"
          className="space-y-5"
          onSubmit={() => setLoading(true)}
        >
          {next && <input type="hidden" name="next" value={next} />}
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              name="email"
              type="email"
              placeholder="admin@openpost.io"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Пароль</Label>
            <Input
              id="password"
              name="password"
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </div>
          <Button type="submit" className="w-full" disabled={isDisabled || loading}>
            {loading ? "Вход..." : "Войти"}
          </Button>
          {error && (
            <p className="text-sm text-destructive text-center animate-fade-in">{error}</p>
          )}
          <p className="text-xs text-muted-foreground text-center mt-4">
            Используйте email и пароль пользователя из вашей базы OpenPost
          </p>
        </form>
      </div>
    </div>
  );
};

export default Login;
