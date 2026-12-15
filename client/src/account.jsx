import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { authRequest } from './api.js';

function Field({ name, label, error, ...options }) {
  const errorId = name + '-error';
  return (
    <div className="account-field">
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined} required {...options} />
      {error && <span className="field-error" id={errorId}>{error}</span>}
    </div>
  );
}

export function AccountForm({ register = false, user, setUser }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const returnTo = typeof state?.returnTo === 'string' && /^\/(?![\\/])/.test(state.returnTo) ? state.returnTo : '/';
  if (user) return <Navigate to={returnTo} replace />;

  async function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    setError(null);
    if (register && form.password !== form.confirmPassword) {
      setError({ message: 'Проверьте поля формы.', fields: { confirmPassword: 'Пароли должны совпадать.' } });
      return;
    }

    setBusy(true);
    try {
      const result = await authRequest(register ? 'register' : 'login', form);
      if (register) {
        navigate('/login', { replace: true, state: { email: form.email.trim(), registered: true, returnTo } });
      } else {
        setUser(result.user);
        navigate(returnTo, { replace: true });
      }
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={'account-layout' + (register ? ' registration-layout' : '')}>
      <aside className="account-art">
        <div><img src="/creamly-cone.webp" alt="" /></div>
        <h2>{register ? 'Мороженое счастья' : 'Больше чем просто мороженое'}</h2>
        <p>{register ? 'Найдите свой любимый вкус' : 'Добро пожаловать в Creamly'}</p>
      </aside>
      <section className="account-card">
        <h1>{register ? 'Регистрация' : 'Вход в аккаунт'}</h1>
        <p>{register ? 'Создайте аккаунт Creamly.' : 'Войдите, чтобы оформить заказ.'}</p>
        {!register && state?.registered && <p className="form-success" role="status">Аккаунт создан. Теперь можно войти.</p>}
        <form onSubmit={submit}>
          {register && <Field name="name" label="Имя" placeholder="Ваше имя" autoComplete="name" maxLength={100} error={error?.fields?.name} />}
          <Field name="email" label="Электронная почта" type="email" placeholder="example@mail.ru"
            autoComplete="email" maxLength={254} defaultValue={state?.email ?? ''} error={error?.fields?.email} />
          <Field name="password" label="Пароль" type="password" placeholder={register ? 'Придумайте пароль' : 'Введите пароль'}
            autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 8 : undefined} error={error?.fields?.password} />
          {register && <Field name="confirmPassword" label="Повторите пароль" type="password" placeholder="Введите пароль ещё раз"
            autoComplete="new-password" error={error?.fields?.confirmPassword} />}
          {error && <p className="form-error" role="alert">{error.message || 'Не удалось отправить форму.'}</p>}
          <button type="submit" className="primary-button account-submit" disabled={busy}>
            {busy ? 'Подождите…' : register ? 'Зарегистрироваться' : 'Войти'}
          </button>
        </form>
        <p className="account-switch">
          {register ? 'Уже есть аккаунт? ' : 'Нет аккаунта? '}
          <Link className="text-link" to={register ? '/login' : '/register'} state={{ returnTo }}>{register ? 'Войти' : 'Зарегистрироваться'}</Link>
        </p>
      </section>
    </div>
  );
}
