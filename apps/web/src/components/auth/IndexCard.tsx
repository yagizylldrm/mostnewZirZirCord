import type { Ref } from 'react';
import { type AuthForm, methodName, submitName } from './useAuthForm';

/** The phone-book card that slides out when the handset is lifted (desktop). */
export function IndexCard({ form: f, onHangUp, firstField }: { form: AuthForm; onHangUp: () => void; firstField: Ref<HTMLInputElement> }) {
  const m = f.method;
  return (
    <form className="index-card" onSubmit={f.submit} aria-labelledby="index-card-title" noValidate>
      <h2 id="index-card-title" className="index-card__title">
        {methodName[m]}
      </h2>
      <div className="index-card__lines">
        {m !== 'login' && (
          <label className="card-field">
            <span>Display name</span>
            <input
              ref={firstField}
              value={f.name}
              onChange={(e) => f.setName(e.target.value)}
              maxLength={32}
              required
              autoComplete="nickname"
              spellCheck={false}
            />
            <small>At least 6 characters, no spaces.</small>
          </label>
        )}
        {m !== 'guest' && (
          <>
            <label className="card-field">
              <span>Email</span>
              <input
                ref={m === 'login' ? firstField : undefined}
                type="email"
                value={f.email}
                onChange={(e) => f.setEmail(e.target.value)}
                required
                autoComplete="email"
                spellCheck={false}
              />
              {m === 'register' && <small>Never shown to anyone. Only used to sign in.</small>}
            </label>
            <label className="card-field">
              <span>Password</span>
              <input
                type="password"
                value={f.password}
                onChange={(e) => f.setPassword(e.target.value)}
                minLength={m === 'register' ? 8 : 1}
                required
                autoComplete={m === 'register' ? 'new-password' : 'current-password'}
              />
            </label>
          </>
        )}
        {m === 'guest' && (
          <p className="index-card__note">Guests get a temporary ID on this device. Create an account later to keep it and to own set sessions.</p>
        )}
        {f.error && (
          <p className="index-card__error" role="alert">
            {f.error}
          </p>
        )}
      </div>
      <div className="index-card__actions">
        <button type="submit" className="card-submit" disabled={f.busy}>
          {f.connected ? 'Connected' : f.busy ? 'Calling…' : submitName[m]}
        </button>
        <button type="button" className="card-hangup" onClick={onHangUp}>
          Hang up
        </button>
      </div>
    </form>
  );
}
