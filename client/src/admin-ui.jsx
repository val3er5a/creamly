import { useRef, useState } from 'react';

export function useAdminAction() {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');
  async function run(action, success = '') {
    if (active.current) return false;
    active.current = true;
    setBusy(true);
    setError(null);
    setMessage('');
    try {
      await action();
      setMessage(success);
      return true;
    } catch (issue) {
      setError(issue);
      return false;
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { busy, error, message, run };
}

export function AdminFeedback({ action }) {
  return action.error ? <p className="form-error" role="alert">{action.error.message}</p>
    : action.message ? <p className="admin-success" role="status">{action.message}</p> : null;
}

export function AdminField({ label, children, error }) {
  return <label className="admin-field"><span>{label}</span>{children}
    {error && <small className="field-error">{error}</small>}
  </label>;
}
