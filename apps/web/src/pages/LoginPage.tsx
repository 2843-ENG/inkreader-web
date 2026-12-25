import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { api, postJson } from '../api';

export default function LoginPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    api<{ authenticated: boolean }>('/api/auth/status')
      .then((r) => {
        if (r.authenticated) navigate('/', { replace: true });
      })
      .catch(() => undefined);
  }, [navigate]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setLoading(true);
    setError('');
    try {
      await postJson('/api/auth/login', { password });
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err.message || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">墨阅</div>
        <p className="login-sub">私人云端书房 · 把想读的书放进来</p>
        <div className="login-input-wrap">
          <Lock size={16} />
          <input
            type="password"
            placeholder="访问密码"
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && <div className="login-error">{error}</div>}
        <button className="btn-primary-pill login-btn" type="submit" disabled={loading || !password}>
          {loading ? '正在验证…' : '进入书房'}
        </button>
      </form>
    </div>
  );
}
